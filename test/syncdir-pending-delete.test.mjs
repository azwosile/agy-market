import assert from 'node:assert/strict';
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { bundleZeroDepEsm } from '../scripts/build.mjs';
import {
  isRetiredPluginRemnant,
  listAllRelFiles,
  recordLockedRemoval,
  recordRetiredBinaries,
  sweepRetiredBinaries,
  syncDirectoryLockSafe,
} from '../src/installer/sync-dir.mjs';
import { makeUiSandbox } from './helpers/ui-sandbox.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function makeTempEnv(prefix = 'agy-syncdir-pending-delete-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const stagingDir = join(root, 'staging');
  const pluginsDir = join(root, 'plugins');
  const targetDir = join(pluginsDir, 'demo-pet');
  const dataDir = join(root, 'data');
  mkdirSync(stagingDir, { recursive: true });
  mkdirSync(targetDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return {
    root,
    stagingDir,
    pluginsDir,
    targetDir,
    dataDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function writeTree(rootDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(rootDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

function snapshotTree(rootDir, prefix = '') {
  const out = {};
  if (!existsSync(rootDir)) return out;
  for (const name of readdirSync(rootDir).sort()) {
    const full = join(rootDir, name);
    const rel = prefix ? posix.join(prefix, name) : name;
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      out[rel] = '<symlink>';
    } else if (st.isDirectory()) {
      Object.assign(out, snapshotTree(full, rel));
    } else if (st.isFile()) {
      out[rel] = readFileSync(full, 'utf8');
    }
  }
  return out;
}

function makeCodeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function withPatchedFs(t, patches, fn) {
  for (const [method, factory] of Object.entries(patches)) {
    const original = fs[method];
    t.mock.method(fs, method, (...args) => factory(original, ...args));
  }
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
}

test('sync-dir LOCK_ERROR_CODES remains pure (does not swallow ENOTEMPTY)', (t) => {
  const env = makeTempEnv('agy-syncdir-lock-purity-');
  t.after(env.cleanup);

  const subDir = join(env.targetDir, 'sub');
  mkdirSync(subDir, { recursive: true });
  const absSub = resolve(subDir);

  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === absSub) {
          throw makeCodeError('ENOTEMPTY', `ENOTEMPTY: directory not empty, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
    },
    () => {
      assert.throws(
        () => listAllRelFiles(env.targetDir, { tolerateLockErrors: true, onWarning: () => {} }),
        (err) => err?.code === 'ENOTEMPTY',
        'listAllRelFiles must not treat ENOTEMPTY as a file-lock error',
      );
      assert.equal(
        isRetiredPluginRemnant(env.targetDir, env.dataDir),
        false,
        'isRetiredPluginRemnant must fail closed on ENOTEMPTY',
      );
    },
  );
});

test('syncDirectoryLockSafe fails closed with ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE before beforeWrite on unreadable core dirs', (t) => {
  const env = makeTempEnv('agy-syncdir-core-locked-');
  t.after(env.cleanup);

  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"1.0.0"}',
    'assets/sprite.png': 'PNG_DATA',
    'scripts/pet.mjs': 'console.log("pet");',
    'sidecars/pet_pane/main.mjs': 'console.log("sidecar");',
    'cache/index.json': '{"v":1}',
  });
  writeTree(env.targetDir, {
    'assets/old.png': 'OLD',
    'scripts/old.mjs': 'OLD',
    'sidecars/pet_pane/old.mjs': 'OLD',
    'cache/stale.json': '{"v":0}',
    'user-secrets/private.txt': 'DO_NOT_TOUCH',
  });

  const lockedDirs = new Set([
    resolve(join(env.targetDir, 'assets')),
    resolve(join(env.targetDir, 'scripts')),
    resolve(join(env.targetDir, 'sidecars')),
  ]);
  const unrelatedLocked = resolve(join(env.targetDir, 'user-secrets'));
  const before = snapshotTree(env.targetDir);
  let beforeWriteCalled = false;
  let writeCalled = false;
  const renameAttempts = [];

  let caught = null;
  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        const abs = resolve(String(p));
        if (lockedDirs.has(abs) || abs === unrelatedLocked) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
      renameSync(orig, oldPath, newPath) {
        const absOld = resolve(String(oldPath));
        renameAttempts.push(absOld);
        if (lockedDirs.has(absOld)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, rename '${oldPath}'`);
        }
        return orig(oldPath, newPath);
      },
    },
    () => {
      try {
        syncDirectoryLockSafe({
          stagingBundleDir: env.stagingDir,
          targetPluginDir: env.targetDir,
          dataDir: env.dataDir,
          nowMs: 1765000000000,
          skipUnreadableCacheDirs: true,
          onWarning: () => {},
          beforeWrite() {
            beforeWriteCalled = true;
          },
          writeOverride() {
            writeCalled = true;
          },
        });
      } catch (err) {
        caught = err;
      }
    },
  );

  assert.ok(caught, 'Expected syncDirectoryLockSafe to throw on DELETE_PENDING core directories');
  assert.equal(caught.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
  assert.equal(caught.restartRequired, true);
  assert.deepEqual(caught.lockedPaths, ['assets', 'scripts', 'sidecars']);
  assert.match(caught.message, /^ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE:/);
  assert.match(caught.message, /"assets", "scripts", "sidecars"/);
  assert.match(caught.message, /Quit and restart Antigravity completely/i);

  // Must not embed any other ERR_* code that could hijack UI localizeApiError
  const embeddedCodes = caught.message.match(/\b(?:ERR_[A-Z0-9_]+|INTEGRITY_SHA256_MISMATCH)\b/g) || [];
  assert.deepEqual(embeddedCodes, ['ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE']);

  assert.equal(beforeWriteCalled, false, 'beforeWrite must never be called when failing closed');
  assert.equal(writeCalled, false, 'Zero files may be written when failing closed');
  assert.equal(
    renameAttempts.includes(unrelatedLocked),
    false,
    'Unrelated unreadable directory must never be renamed',
  );
  assert.equal(
    existsSync(join(env.dataDir, 'retired-binaries.json')),
    false,
    'Failed rename attempts must not leave phantom entries in retired-binaries.json',
  );
  assert.deepEqual(snapshotTree(env.targetDir), before);
});

test('syncDirectoryLockSafe rolls back partial critical dir renames when a later critical dir fails', (t) => {
  const env = makeTempEnv('agy-syncdir-partial-rollback-');
  t.after(env.cleanup);

  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"1.0.0"}',
    'assets/a.txt': 'NEW_A',
    'sidecars/s.txt': 'NEW_S',
  });
  writeTree(env.targetDir, {
    'assets/old-a.txt': 'OLD_A',
    'sidecars/old-s.txt': 'OLD_S',
  });

  const absAssets = resolve(join(env.targetDir, 'assets'));
  const absSidecars = resolve(join(env.targetDir, 'sidecars'));
  const before = snapshotTree(env.targetDir);
  let beforeWriteCalled = false;

  let caught = null;
  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        const abs = resolve(String(p));
        if (abs === absAssets || abs === absSidecars) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
      renameSync(orig, oldPath, newPath) {
        if (resolve(String(oldPath)) === absSidecars) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, rename '${oldPath}'`);
        }
        return orig(oldPath, newPath);
      },
    },
    () => {
      try {
        syncDirectoryLockSafe({
          stagingBundleDir: env.stagingDir,
          targetPluginDir: env.targetDir,
          dataDir: env.dataDir,
          nowMs: 1765000001000,
          skipUnreadableCacheDirs: true,
          onWarning: () => {},
          beforeWrite() {
            beforeWriteCalled = true;
          },
        });
      } catch (err) {
        caught = err;
      }
    },
  );

  assert.ok(caught);
  assert.equal(caught.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
  assert.deepEqual(caught.lockedPaths, ['sidecars']);
  assert.equal(caught.restartRequired, true);
  assert.equal(beforeWriteCalled, false);
  assert.equal(existsSync(join(env.targetDir, 'assets.old.1765000001000')), false);
  assert.equal(existsSync(join(env.dataDir, 'retired-binaries.json')), false);
  assert.deepEqual(snapshotTree(env.targetDir), before);
});

test('unreadable .old.<ts> retired ghost entries are safely ignored and do not block sync', (t) => {
  const env = makeTempEnv('agy-syncdir-retired-ghost-');
  t.after(env.cleanup);

  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"1.0.0"}',
    'assets/sprite.png': 'SPRITE_V2',
    'bin/worker.exe': 'WORKER_V2',
  });
  writeTree(env.targetDir, {
    'assets.old.1764000000000/stale.png': 'GHOST_DIR_FILE',
    'bin/worker.exe.old.1764000000000': 'GHOST_BIN',
  });

  const ghostDir = resolve(join(env.targetDir, 'assets.old.1764000000000'));
  const ghostBin = resolve(join(env.targetDir, 'bin', 'worker.exe.old.1764000000000'));
  const renameCalls = [];

  const result = withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === ghostDir) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
      lstatSync(orig, p, ...rest) {
        if (resolve(String(p)) === ghostBin) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, lstat '${p}'`);
        }
        return orig(p, ...rest);
      },
      renameSync(orig, oldPath, newPath) {
        renameCalls.push(resolve(String(oldPath)));
        return orig(oldPath, newPath);
      },
    },
    () =>
      syncDirectoryLockSafe({
        stagingBundleDir: env.stagingDir,
        targetPluginDir: env.targetDir,
        dataDir: env.dataDir,
        nowMs: 1765000002000,
        skipUnreadableCacheDirs: true,
        onWarning: () => {},
      }),
  );

  assert.equal(result.syncedFiles, 3);
  assert.deepEqual(result.managedFiles, ['assets/sprite.png', 'bin/worker.exe', 'plugin.json']);
  assert.equal(readFileSync(join(env.targetDir, 'assets', 'sprite.png'), 'utf8'), 'SPRITE_V2');
  assert.equal(readFileSync(join(env.targetDir, 'bin', 'worker.exe'), 'utf8'), 'WORKER_V2');
  assert.equal(renameCalls.includes(ghostDir), false, 'Ghost .old.<ts> dir must not be double-retired');
  assert.equal(renameCalls.includes(ghostBin), false, 'Ghost .old.<ts> file must not be double-retired');
});

test('skipped non-critical locked directory files are excluded from returned managedFiles and syncedFiles', (t) => {
  const env = makeTempEnv('agy-syncdir-noncrit-skip-');
  t.after(env.cleanup);

  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"1.0.0"}',
    'assets/main.js': 'MAIN_V2',
    'cache/index.bin': 'CACHE_V2',
    'logs/startup.log': 'LOG_V2',
  });
  writeTree(env.targetDir, {
    'cache/old.bin': 'CACHE_OLD',
    'logs/old.log': 'LOG_OLD',
  });

  const absCache = resolve(join(env.targetDir, 'cache'));
  const absLogs = resolve(join(env.targetDir, 'logs'));
  const writtenFiles = [];

  const result = withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        const abs = resolve(String(p));
        if (abs === absCache || abs === absLogs) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
      renameSync(orig, oldPath, newPath) {
        const abs = resolve(String(oldPath));
        if (abs === absCache || abs === absLogs) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, rename '${oldPath}'`);
        }
        return orig(oldPath, newPath);
      },
    },
    () =>
      syncDirectoryLockSafe({
        stagingBundleDir: env.stagingDir,
        targetPluginDir: env.targetDir,
        dataDir: env.dataDir,
        nowMs: 1765000003000,
        skipUnreadableCacheDirs: true,
        onWarning: () => {},
        onFileWritten(rel) {
          writtenFiles.push(rel);
        },
      }),
  );

  assert.deepEqual(writtenFiles.sort(), ['assets/main.js', 'plugin.json']);
  assert.deepEqual(
    result.managedFiles,
    ['assets/main.js', 'plugin.json'],
    'Files skipped under locked non-critical dirs must NOT be falsely reported in managedFiles',
  );
  assert.equal(result.syncedFiles, 2);
  assert.equal(existsSync(join(env.targetDir, 'cache', 'index.bin')), false);
  assert.equal(existsSync(join(env.targetDir, 'logs', 'startup.log')), false);
  assert.equal(readFileSync(join(env.targetDir, 'assets', 'main.js'), 'utf8'), 'MAIN_V2');
});

test('renamed retired directory is recorded ledger-first and cleaned up cleanly by sweepRetiredBinaries', (t) => {
  const env = makeTempEnv('agy-syncdir-retired-dir-gc-');
  t.after(env.cleanup);

  const externalTarget = join(env.root, 'external-untouched');
  writeTree(externalTarget, { 'keep.txt': 'EXTERNAL_SAFE' });

  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"2.0.0"}',
    'cache/index.bin': 'FRESH_CACHE',
  });
  writeTree(env.targetDir, {
    'cache/nested/stale.bin': 'STALE_CACHE',
  });
  // Place a symlink/junction inside the cache dir to ensure retired dir GC never traverses outside
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    symlinkSync(externalTarget, join(env.targetDir, 'cache', 'ext-link'), linkType);
  } catch (err) {
    if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
  }

  const absCache = resolve(join(env.targetDir, 'cache'));
  const fixedNow = 1765000004000;
  const expectedRetiredDir = `${absCache}.old.${fixedNow}`;
  let ledgerSnapshotDuringRename = null;

  const syncRes = withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === absCache) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
      renameSync(orig, oldPath, newPath) {
        if (resolve(String(oldPath)) === absCache) {
          // Verify ledger-first invariant: retired-binaries.json MUST already contain the retired path before rename
          const ledgerPath = join(env.dataDir, 'retired-binaries.json');
          assert.equal(existsSync(ledgerPath), true, 'retired-binaries.json must be written BEFORE renameSync');
          ledgerSnapshotDuringRename = JSON.parse(readFileSync(ledgerPath, 'utf8'));
        }
        return orig(oldPath, newPath);
      },
    },
    () =>
      syncDirectoryLockSafe({
        stagingBundleDir: env.stagingDir,
        targetPluginDir: env.targetDir,
        dataDir: env.dataDir,
        nowMs: fixedNow,
        skipUnreadableCacheDirs: true,
        onWarning: () => {},
      }),
  );

  assert.ok(Array.isArray(ledgerSnapshotDuringRename), 'retired-binaries.json must remain a string array');
  assert.ok(ledgerSnapshotDuringRename.includes(expectedRetiredDir));
  assert.deepEqual(syncRes.retiredBinaries, [expectedRetiredDir]);
  assert.deepEqual(syncRes.managedFiles, ['cache/index.bin', 'plugin.json']);
  assert.equal(readFileSync(join(env.targetDir, 'cache', 'index.bin'), 'utf8'), 'FRESH_CACHE');
  assert.equal(statSync(expectedRetiredDir).isDirectory(), true);

  // While the retired directory is still locked, sweepRetiredBinaries keeps it queued without throwing
  const lockedSweep = withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === resolve(expectedRetiredDir)) {
          throw makeCodeError('EBUSY', `EBUSY: resource busy, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
    },
    () => sweepRetiredBinaries(env.dataDir, { pluginsDir: env.pluginsDir }),
  );
  assert.equal(lockedSweep.removed, 0);
  assert.equal(lockedSweep.remaining, 1);
  assert.equal(existsSync(expectedRetiredDir), true);

  // Once handle releases, sweepRetiredBinaries removes the retired directory tree cleanly while keeping active plugin intact
  const cleanSweep = sweepRetiredBinaries(env.dataDir, { pluginsDir: env.pluginsDir });
  assert.equal(cleanSweep.removed, 1);
  assert.equal(cleanSweep.remaining, 0);
  assert.ok(cleanSweep.removedDirs >= 2, `Expected retired dir and nested dir removed, got ${cleanSweep.removedDirs}`);
  assert.equal(existsSync(expectedRetiredDir), false);
  assert.equal(readFileSync(join(env.targetDir, 'plugin.json'), 'utf8'), '{"name":"demo-pet","version":"2.0.0"}');
  assert.equal(readFileSync(join(env.targetDir, 'cache', 'index.bin'), 'utf8'), 'FRESH_CACHE');
  assert.equal(readFileSync(join(externalTarget, 'keep.txt'), 'utf8'), 'EXTERNAL_SAFE');
  assert.deepEqual(JSON.parse(readFileSync(join(env.dataDir, 'retired-binaries.json'), 'utf8')), []);
});

test('isRetiredPluginRemnant fails closed on unknown EPERM directories while accepting ledger and parked-plugin remnants', (t) => {
  const env = makeTempEnv('agy-syncdir-remnant-guard-');
  t.after(env.cleanup);

  // 1. Empty dir tree is a remnant
  mkdirSync(join(env.targetDir, 'empty-sub'), { recursive: true });
  assert.equal(isRetiredPluginRemnant(env.targetDir, env.dataDir), true);

  // 2. Arbitrary unknown EPERM dir without ledger or parked plugin MUST fail closed (false)
  const secretsDir = join(env.targetDir, 'user-secrets');
  mkdirSync(secretsDir, { recursive: true });
  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === resolve(secretsDir)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
    },
    () => {
      assert.equal(
        isRetiredPluginRemnant(env.targetDir, env.dataDir),
        false,
        'Unknown EPERM directory must NEVER be treated as a safe plugin remnant',
      );
    },
  );

  // 3. Even when a parked plugin exists in disabled-plugins/<dir>, an unknown EPERM dir still fails closed
  const parkedDir = join(env.dataDir, 'disabled-plugins', 'demo-pet');
  writeTree(parkedDir, {
    'plugin.json': '{"name":"demo-pet","version":"1.0.0"}',
    'assets/pet.png': 'PNG',
  });
  const assetsDir = join(env.targetDir, 'assets');
  mkdirSync(assetsDir, { recursive: true });

  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        const abs = resolve(String(p));
        if (abs === resolve(secretsDir) || abs === resolve(assetsDir)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
    },
    () => {
      assert.equal(
        isRetiredPluginRemnant(env.targetDir, env.dataDir),
        false,
        'Must fail closed when unknown EPERM dir coexists with parked plugin',
      );
    },
  );

  // Removing unknown user-secrets leaves only `assets` (matches parked plugin) -> allowed as known remnant
  rmSync(secretsDir, { recursive: true, force: true });
  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === resolve(assetsDir)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
    },
    () => {
      assert.equal(
        isRetiredPluginRemnant(env.targetDir, env.dataDir),
        true,
        'Locked subdir matching known parked plugin structure is recognized as remnant so sync-dir can emit structured error',
      );
    },
  );

  // 4. Unregistered .old.<ts> directory fails closed; registered retired directory succeeds
  rmSync(assetsDir, { recursive: true, force: true });
  const retiredDir = join(env.targetDir, 'cache.old.1765000005000');
  writeTree(retiredDir, { 'old.dat': 'OLD' });
  assert.equal(isRetiredPluginRemnant(env.targetDir, env.dataDir), false);
  recordRetiredBinaries(env.dataDir, [retiredDir]);
  assert.equal(isRetiredPluginRemnant(env.targetDir, env.dataDir), true);

  // 5. Registered locked-removals.json file succeeds only when stamp matches; modified user file fails closed
  rmSync(retiredDir, { recursive: true, force: true });
  const lockedFile = join(env.targetDir, 'runtime.txt');
  writeFileSync(lockedFile, 'original-plugin-file', 'utf8');
  assert.equal(isRetiredPluginRemnant(env.targetDir, env.dataDir), false);
  recordLockedRemoval(env.dataDir, env.targetDir, lockedFile);
  assert.equal(isRetiredPluginRemnant(env.targetDir, env.dataDir), true);
  writeFileSync(lockedFile, 'user-modified-content-longer', 'utf8');
  assert.equal(
    isRetiredPluginRemnant(env.targetDir, env.dataDir),
    false,
    'User-modified file at locked-removal path must fail closed',
  );
});

test('UI localizeApiError and triggerTogglePlugin localize ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE and reconcile state on failure', async () => {
  const builtHtmlPath = join(REPO_ROOT, 'sidecars', 'market_pane', 'index.html');
  const builtBuf = readFileSync(builtHtmlPath);
  assert.equal(
    builtBuf[0] === 0xef && builtBuf[1] === 0xbb && builtBuf[2] === 0xbf,
    false,
    'sidecars/market_pane/index.html must have 0 UTF-8 BOM',
  );
  assert.equal(builtBuf.includes(0x0d), false, 'sidecars/market_pane/index.html must be pure LF (0 CR)');
  assert.match(
    builtBuf.toString('utf8'),
    /ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE/,
    'Built sidecars/market_pane/index.html must contain ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE localization',
  );
  assert.match(
    builtBuf.toString('utf8'),
    /ERR_PLUGIN_DISABLE_FAILED/,
    'Built sidecars/market_pane/index.html must contain ERR_PLUGIN_DISABLE_FAILED localization',
  );

  const bundled = bundleZeroDepEsm(join(REPO_ROOT, 'src', 'ui', 'app.mjs'));
  const bootMarker = 'void openMarketPanel();';
  assert.ok(bundled.includes(bootMarker));
  const instrumented = bundled.replace(
    bootMarker,
    'globalThis.__SYNCDIR_UI__ = { localizeApiError, triggerTogglePlugin, state, applyServerState };',
  );

  const jsonResp = (payload, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const fetchCalls = [];
  let mockFetchHandler = async () => jsonResp({ ok: true });
  const mockFetchFn = async (url, opts = {}) => {
    fetchCalls.push({ url: String(url), method: String(opts.method || 'GET') });
    return mockFetchHandler(String(url), opts);
  };

  const storageMap = new Map();
  const mockWindow = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
    addEventListener: () => {},
    location: { reload: () => {}, origin: 'http://127.0.0.1:43210', search: '' },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    __SIDECAR_BOOT__: { token: 'test-token-syncdir' },
    sidecar: null,
    fetch: mockFetchFn,
  };
  const sandbox = makeUiSandbox(mockWindow, mockFetchFn);
  vm.runInNewContext(instrumented, sandbox, { filename: 'agy-market-syncdir-ui-test.js' });
  const ui = sandbox.__SYNCDIR_UI__;

  const makeState = (locale, petEnabled) => ({
    prefs: { locale, favorites: [] },
    installed: [{ dir: 'agy-dsh-pet', name: 'agy-dsh-pet', enabled: petEnabled, parkedByMarket: !petEnabled, scope: 'global' }],
    catalog: { plugins: [] },
    updatesAvailable: [],
  });

  // 1. zh & en localization of ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE
  ui.applyServerState(makeState('zh', false));
  const zhRes = {
    ok: false,
    error: 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE: Plugin directory locked or pending deletion ("assets"). Quit and restart Antigravity completely to release background process handles, then retry.',
  };
  ui.localizeApiError(zhRes);
  assert.equal(zhRes.errorCode, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
  assert.match(zhRes.error, /后台进程占用|待删除/);
  assert.match(zhRes.error, /完全退出并重启 Antigravity/);
  assert.match(zhRes.error, /停放副本未受损/);

  ui.applyServerState(makeState('en', false));
  const enRes = {
    ok: false,
    error: 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE: Plugin directory locked or pending deletion ("assets"). Quit and restart Antigravity completely to release background process handles, then retry.',
  };
  ui.localizeApiError(enRes);
  assert.equal(enRes.errorCode, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
  assert.match(enRes.error, /locked|pending deletion/i);
  assert.match(enRes.error, /Quit and restart Antigravity/i);
  assert.match(enRes.error, /parked copy is intact/i);

  // 2. triggerTogglePlugin failure refreshes /api/state to prevent UI/disk split-brain while keeping danger toast
  ui.applyServerState(makeState('zh', true));
  fetchCalls.length = 0;
  mockFetchHandler = async (url) => {
    if (url === '/api/toggle-plugin') {
      return jsonResp(
        {
          ok: false,
          error: 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE: Plugin directory locked or pending deletion ("assets"). Quit and restart Antigravity completely to release background process handles, then retry.',
        },
        400,
      );
    }
    if (url.startsWith('/api/state')) {
      return jsonResp(makeState('zh', false), 200);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  await ui.triggerTogglePlugin('agy-dsh-pet', false);
  assert.equal(ui.state.togglingDir, '');
  assert.equal(ui.state.toast?.tone, 'danger');
  assert.match(ui.state.toast?.message || '', /完全退出并重启 Antigravity/);
  assert.match(ui.state.toast?.message || '', /停放副本未受损/);
  assert.ok(
    fetchCalls.some((c) => c.url.startsWith('/api/state')),
    'Toggle failure must trigger /api/state refresh to reconcile UI with disk truth',
  );
  assert.equal(
    ui.state.serverState.installed[0].enabled,
    false,
    'UI serverState must be reconciled to disk state after toggle failure',
  );

  // 3. Even if /api/state also fails after toggle failure, original toggle danger toast must NOT be clobbered
  fetchCalls.length = 0;
  mockFetchHandler = async (url) => {
    if (url === '/api/toggle-plugin') {
      return jsonResp(
        {
          ok: false,
          error: 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE: Plugin directory locked or pending deletion ("assets").',
        },
        400,
      );
    }
    if (url.startsWith('/api/state')) {
      return jsonResp({ ok: false, error: 'SIDECAR_UNAVAILABLE' }, 503);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  await ui.triggerTogglePlugin('agy-dsh-pet', true);
  assert.equal(ui.state.toast?.tone, 'danger');
  assert.match(ui.state.toast?.message || '', /停放副本未受损/);

  // 4. zh & en localization of ERR_PLUGIN_DISABLE_FAILED
  ui.applyServerState(makeState('zh', true));
  const zhDisableErr = {
    ok: false,
    error: 'ERR_PLUGIN_DISABLE_FAILED: Cannot unload "agy-dsh-pet". Close the process holding plugin.json and retry.',
  };
  ui.localizeApiError(zhDisableErr);
  assert.equal(zhDisableErr.errorCode, 'ERR_PLUGIN_DISABLE_FAILED');
  assert.match(zhDisableErr.error, /无法停用/);
  assert.match(zhDisableErr.error, /Antigravity/);

  ui.applyServerState(makeState('en', true));
  const enDisableErr = {
    ok: false,
    error: 'ERR_PLUGIN_DISABLE_FAILED: Cannot unload "agy-dsh-pet". Close the process holding plugin.json and retry.',
  };
  ui.localizeApiError(enDisableErr);
  assert.equal(enDisableErr.errorCode, 'ERR_PLUGIN_DISABLE_FAILED');
  assert.match(enDisableErr.error, /Could not disable/i);
  assert.match(enDisableErr.error, /restart Antigravity/i);
});

test('syncDirectoryLockSafe catches LOCK_ERROR_CODES on root targetDir lstatSync and fails closed before beforeWrite', (t) => {
  const env = makeTempEnv('agy-syncdir-root-eperm-');
  t.after(env.cleanup);

  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"2.0.0"}',
    'assets/sprite.png': 'PNG_V2',
  });
  writeTree(env.targetDir, {
    'keep.txt': 'ORIGINAL',
  });

  const absTarget = resolve(env.targetDir);
  const before = snapshotTree(env.targetDir);
  let beforeWriteCalled = false;
  let onRootCreatedCalled = false;
  let writeCalled = false;
  const warnings = [];
  let caught = null;

  withPatchedFs(
    t,
    {
      lstatSync(orig, p, ...rest) {
        if (resolve(String(p)) === absTarget) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, lstat '${p}'`);
        }
        return orig(p, ...rest);
      },
    },
    () => {
      try {
        syncDirectoryLockSafe({
          stagingBundleDir: env.stagingDir,
          targetPluginDir: env.targetDir,
          dataDir: env.dataDir,
          nowMs: 1765000010000,
          skipUnreadableCacheDirs: true,
          onWarning(msg) {
            warnings.push(msg);
          },
          beforeWrite() {
            beforeWriteCalled = true;
          },
          onRootCreated() {
            onRootCreatedCalled = true;
          },
          writeOverride() {
            writeCalled = true;
          },
        });
      } catch (err) {
        caught = err;
      }
    },
  );

  assert.ok(caught, 'Expected syncDirectoryLockSafe to throw structured error when root targetDir lstatSync hits EPERM');
  assert.equal(caught.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
  assert.equal(caught.restartRequired, true);
  assert.deepEqual(caught.lockedPaths, ['.']);
  assert.equal(caught.cause?.code, 'EPERM');
  assert.equal(beforeWriteCalled, false, 'beforeWrite must not run when root targetDir is locked');
  assert.equal(onRootCreatedCalled, false, 'onRootCreated must not run when root targetDir is locked');
  assert.equal(writeCalled, false, 'Zero files may be written when root targetDir is locked');
  assert.ok(warnings.some((w) => w.includes('EPERM')));
  assert.equal(existsSync(join(env.dataDir, 'retired-binaries.json')), false);
  assert.deepEqual(snapshotTree(env.targetDir), before);
});

test('retired .old.<stamp> allocation skips DELETE_PENDING EPERM and ledger entries, and rollback never removes pre-existing ledger entries', (t) => {
  const env = makeTempEnv('agy-syncdir-retired-alloc-');
  t.after(env.cleanup);

  const fixedNow = 1765000020000;
  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"2.0.0"}',
    'bin/worker.exe': 'WORKER_V2',
  });
  writeTree(env.targetDir, {
    'plugin.json': '{"name":"demo-pet","version":"1.0.0"}',
    'bin/worker.exe': 'WORKER_V1',
  });

  const absWorker = resolve(join(env.targetDir, 'bin', 'worker.exe'));
  const preExistingLedgerPath = `${absWorker}.old.${fixedNow}`;
  const deletePendingGhostPath = `${absWorker}.old.${fixedNow + 1}`;
  const expectedAllocatedPath = `${absWorker}.old.${fixedNow + 2}`;
  recordRetiredBinaries(env.dataDir, [preExistingLedgerPath]);

  const result = withPatchedFs(
    t,
    {
      lstatSync(orig, p, ...rest) {
        if (resolve(String(p)) === resolve(deletePendingGhostPath)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, lstat '${p}'`);
        }
        return orig(p, ...rest);
      },
    },
    () =>
      syncDirectoryLockSafe({
        stagingBundleDir: env.stagingDir,
        targetPluginDir: env.targetDir,
        dataDir: env.dataDir,
        nowMs: fixedNow,
        onWarning: () => {},
        writeOverride(src, dst, rel) {
          if (rel === 'bin/worker.exe') {
            throw makeCodeError('EBUSY', `EBUSY: resource busy or locked, open '${dst}'`);
          }
          fs.copyFileSync(src, dst);
        },
      }),
  );

  assert.deepEqual(result.retiredBinaries, [expectedAllocatedPath]);
  const ledgerAfterFileRetire = JSON.parse(readFileSync(join(env.dataDir, 'retired-binaries.json'), 'utf8'));
  assert.ok(ledgerAfterFileRetire.includes(preExistingLedgerPath), 'Pre-existing ledger entry must be preserved');
  assert.ok(ledgerAfterFileRetire.includes(expectedAllocatedPath), 'Newly allocated retired path must be recorded');
  assert.equal(ledgerAfterFileRetire.includes(deletePendingGhostPath), false);
  assert.equal(readFileSync(expectedAllocatedPath, 'utf8'), 'WORKER_V1');
  assert.equal(readFileSync(absWorker, 'utf8'), 'WORKER_V2');

  // Now verify tryRetireLockedPathAside skips existing ledger entry + EPERM ghost, and failed rename rollback preserves pre-existing ledger entries
  const env2 = makeTempEnv('agy-syncdir-aside-alloc-');
  t.after(env2.cleanup);
  writeTree(env2.stagingDir, {
    'plugin.json': '{"name":"demo-pet","version":"2.0.0"}',
    'assets/a.txt': 'A_V2',
  });
  writeTree(env2.targetDir, {
    'assets/a.txt': 'A_V1',
  });
  const absAssets = resolve(join(env2.targetDir, 'assets'));
  const preExistingDirEntry = `${absAssets}.old.${fixedNow}`;
  const ghostDirEntry = `${absAssets}.old.${fixedNow + 1}`;
  const attemptedDirEntry = `${absAssets}.old.${fixedNow + 2}`;
  recordRetiredBinaries(env2.dataDir, [preExistingDirEntry]);

  const renameTargets = [];
  let caughtAside = null;
  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === absAssets) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
      lstatSync(orig, p, ...rest) {
        if (resolve(String(p)) === resolve(ghostDirEntry)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, lstat '${p}'`);
        }
        return orig(p, ...rest);
      },
      renameSync(orig, oldPath, newPath) {
        if (resolve(String(oldPath)) === absAssets) {
          renameTargets.push(resolve(String(newPath)));
          throw makeCodeError('EPERM', `EPERM: operation not permitted, rename '${oldPath}'`);
        }
        return orig(oldPath, newPath);
      },
    },
    () => {
      try {
        syncDirectoryLockSafe({
          stagingBundleDir: env2.stagingDir,
          targetPluginDir: env2.targetDir,
          dataDir: env2.dataDir,
          nowMs: fixedNow,
          skipUnreadableCacheDirs: true,
          onWarning: () => {},
        });
      } catch (err) {
        caughtAside = err;
      }
    },
  );

  assert.equal(caughtAside?.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
  assert.deepEqual(renameTargets, [resolve(attemptedDirEntry)]);
  const ledgerAfterRollback = JSON.parse(readFileSync(join(env2.dataDir, 'retired-binaries.json'), 'utf8'));
  assert.deepEqual(
    ledgerAfterRollback,
    [preExistingDirEntry],
    'Rollback must drop only the newly added ENOENT entry and preserve pre-existing ledger entries',
  );

  // If the attempted retired target reports EPERM (non-ENOENT) during rollback, it MUST stay tracked for GC
  let renameFailed = false;
  let caughtKeep = null;
  withPatchedFs(
    t,
    {
      readdirSync(orig, p, ...rest) {
        if (resolve(String(p)) === absAssets) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, scandir '${p}'`);
        }
        return orig(p, ...rest);
      },
      lstatSync(orig, p, ...rest) {
        const abs = resolve(String(p));
        if (abs === resolve(ghostDirEntry)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, lstat '${p}'`);
        }
        if (renameFailed && abs === resolve(attemptedDirEntry)) {
          throw makeCodeError('EPERM', `EPERM: operation not permitted, lstat '${p}'`);
        }
        return orig(p, ...rest);
      },
      renameSync(orig, oldPath, newPath) {
        if (resolve(String(oldPath)) === absAssets) {
          renameFailed = true;
          throw makeCodeError('EPERM', `EPERM: operation not permitted, rename '${oldPath}'`);
        }
        return orig(oldPath, newPath);
      },
    },
    () => {
      try {
        syncDirectoryLockSafe({
          stagingBundleDir: env2.stagingDir,
          targetPluginDir: env2.targetDir,
          dataDir: env2.dataDir,
          nowMs: fixedNow,
          skipUnreadableCacheDirs: true,
          onWarning: () => {},
        });
      } catch (err) {
        caughtKeep = err;
      }
    },
  );
  assert.equal(caughtKeep?.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
  const ledgerWhenNonEnoent = JSON.parse(readFileSync(join(env2.dataDir, 'retired-binaries.json'), 'utf8'));
  assert.deepEqual(
    ledgerWhenNonEnoent,
    [preExistingDirEntry, attemptedDirEntry],
    'Rollback must keep newly added entry in ledger when disk lstat fails with EPERM (not confirmed ENOENT)',
  );
});

test('corrupted locked-removals.json does not crash sweepRetiredBinaries, recordLockedRemoval, or isRetiredPluginRemnant', (t) => {
  const env = makeTempEnv('agy-syncdir-corrupt-ledger-');
  t.after(env.cleanup);

  const ledgerPath = join(env.dataDir, 'locked-removals.json');
  writeFileSync(ledgerPath, '{corrupted-json[', 'utf8');

  assert.equal(
    isRetiredPluginRemnant(env.targetDir, env.dataDir),
    true,
    'isRetiredPluginRemnant must tolerate corrupted locked-removals.json',
  );

  const swept = sweepRetiredBinaries(env.dataDir, { pluginsDir: env.pluginsDir });
  assert.equal(swept.removed, 0);
  assert.equal(swept.remaining, 0);
  assert.equal(existsSync(ledgerPath), false, 'Corrupted empty locked-removals.json should be cleaned up on sweep');

  // Non-JSON corruption before recordLockedRemoval
  writeFileSync(ledgerPath, 'NOT_JSON_AT_ALL', 'utf8');
  mkdirSync(env.targetDir, { recursive: true });
  const lockedFile = join(env.targetDir, 'locked.dll');
  writeFileSync(lockedFile, 'DLL_BYTES', 'utf8');
  assert.doesNotThrow(() => recordLockedRemoval(env.dataDir, env.targetDir, lockedFile));
  const repaired = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  assert.equal(Array.isArray(repaired), true);
  assert.equal(repaired.length, 1);
  assert.equal(repaired[0].path, lockedFile);

  // Non-array JSON payload before sweepRetiredBinaries
  writeFileSync(ledgerPath, '{"unexpected":"object"}', 'utf8');
  assert.doesNotThrow(() => sweepRetiredBinaries(env.dataDir, { pluginsDir: env.pluginsDir }));
  assert.equal(existsSync(ledgerPath), false);
});

test('UI loadState clears state.loading after concurrent silent refresh and sets refreshAfterPrefs when prefsInFlight > 0', async () => {
  const bundled = bundleZeroDepEsm(join(REPO_ROOT, 'src', 'ui', 'app.mjs'));
  const bootMarker = 'void openMarketPanel();';
  assert.ok(bundled.includes(bootMarker));
  const instrumented = bundled.replace(
    bootMarker,
    [
      'globalThis.__SYNCDIR_RACE_UI__ = {',
      '  loadState,',
      '  updatePrefs,',
      '  triggerTogglePlugin,',
      '  applyServerState,',
      '  state,',
      '  getRefreshAfterPrefs: () => refreshAfterPrefs,',
      '  getPrefsInFlight: () => prefsInFlight,',
      '};',
    ].join('\n'),
  );

  const jsonResp = (payload, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const makeState = (locale, petEnabled) => ({
    prefs: { locale, favorites: [] },
    installed: [{ dir: 'agy-dsh-pet', name: 'agy-dsh-pet', enabled: petEnabled, parkedByMarket: !petEnabled, scope: 'global' }],
    catalog: { plugins: [] },
    updatesAvailable: [],
  });

  const fetchCalls = [];
  let mockFetchHandler = async () => jsonResp(makeState('zh', true));
  const mockFetchFn = async (url, opts = {}) => {
    fetchCalls.push({ url: String(url), method: String(opts.method || 'GET') });
    return mockFetchHandler(String(url), opts);
  };

  const storageMap = new Map();
  const mockWindow = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
    addEventListener: () => {},
    location: { reload: () => {}, origin: 'http://127.0.0.1:43210', search: '' },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    __SIDECAR_BOOT__: { token: 'test-token-race' },
    sidecar: null,
    fetch: mockFetchFn,
  };
  const sandbox = makeUiSandbox(mockWindow, mockFetchFn);
  vm.runInNewContext(instrumented, sandbox, { filename: 'agy-market-syncdir-ui-race-test.js' });
  const ui = sandbox.__SYNCDIR_RACE_UI__;
  ui.applyServerState(makeState('zh', true));

  // Case 1: Non-silent loadState(true) in flight, superseded by loadState(false, { silent: true })
  // Even when the older non-silent request finishes first or last, state.loading MUST return to false.
  const slowRefresh = Promise.withResolvers();
  const silentState = Promise.withResolvers();
  mockFetchHandler = async (url) => {
    if (url === '/api/catalog/refresh') {
      await slowRefresh.promise;
      return jsonResp(makeState('zh', true));
    }
    if (url.startsWith('/api/state')) {
      await silentState.promise;
      return jsonResp(makeState('zh', false));
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const pNonSilent = ui.loadState(true);
  assert.equal(ui.state.loading, true, 'Non-silent loadState(true) should set state.loading = true');

  const pSilent = ui.loadState(false, { silent: true });
  // Resolve non-silent first (stale seq=1) — must not clear latest seq=2 yet or apply stale state
  slowRefresh.resolve();
  await pNonSilent;
  assert.equal(ui.state.loading, true);

  // Now resolve latest silent request (seq=2) — MUST unconditionally clear state.loading to false
  silentState.resolve();
  await pSilent;
  assert.equal(ui.state.loading, false, 'Latest silent loadState must clear state.loading to prevent permanent UI lockup');
  assert.equal(ui.state.serverState.installed[0].enabled, false);

  // Case 2: Non-silent loadState(true) superseded by silent loadState that fails (503) — state.loading STILL clears to false
  const slowRefresh2 = Promise.withResolvers();
  mockFetchHandler = async (url) => {
    if (url === '/api/catalog/refresh') {
      await slowRefresh2.promise;
      return jsonResp(makeState('zh', true));
    }
    if (url.startsWith('/api/state')) {
      return jsonResp({ ok: false, error: 'SIDECAR_UNAVAILABLE' }, 503);
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const pNonSilent2 = ui.loadState(true);
  assert.equal(ui.state.loading, true);
  await ui.loadState(false, { silent: true });
  assert.equal(ui.state.loading, false, 'Failed latest silent loadState must still clear state.loading');
  slowRefresh2.resolve();
  await pNonSilent2;
  assert.equal(ui.state.loading, false);

  // Case 3: When prefsInFlight > 0, deferred silent loadState MUST set refreshAfterPrefs = true so reconciliation runs after prefs settles
  fetchCalls.length = 0;
  const prefsDeferred = Promise.withResolvers();
  const postPrefsRefresh = Promise.withResolvers();
  mockFetchHandler = async (url) => {
    if (url === '/api/prefs') {
      await prefsDeferred.promise;
      // Pretend /api/prefs started before toggle failed and returned stale enabled=true
      return jsonResp(makeState('en', true));
    }
    if (url.startsWith('/api/state')) {
      return jsonResp(makeState('zh', false));
    }
    if (url === '/api/catalog/refresh') {
      const resp = jsonResp(makeState('en', false));
      postPrefsRefresh.resolve();
      return resp;
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const pPrefs = ui.updatePrefs({ locale: 'en' });
  assert.equal(ui.getPrefsInFlight(), 1);
  await ui.loadState(false, { silent: true });
  assert.equal(
    ui.getRefreshAfterPrefs(),
    true,
    'Silent loadState deferred by prefsInFlight > 0 must set refreshAfterPrefs = true',
  );
  assert.equal(ui.state.loading, false);

  prefsDeferred.resolve();
  await pPrefs;
  await postPrefsRefresh.promise;
  // Drain microtasks so follow-up void loadState(true) completes
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(ui.getPrefsInFlight(), 0);
  assert.equal(ui.getRefreshAfterPrefs(), false);
  assert.equal(ui.state.loading, false);
  assert.ok(
    fetchCalls.some((c) => c.url === '/api/catalog/refresh'),
    'Deferred refreshAfterPrefs must trigger state reconciliation after updatePrefs finishes',
  );
  assert.equal(
    ui.state.serverState.installed[0].enabled,
    false,
    'Post-prefs reconciliation must restore disk truth (enabled=false)',
  );
});
