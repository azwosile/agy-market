import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const { DIR_REMOVE_LOCK_CODES, LOCK_ERROR_CODES, withLockRetrySync } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'fs-lock.mjs')).href
);
const { removeMarketPluginFiles, toggleInstalledPlugin, uninstallPlugin } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'index.mjs')).href
);
const { recordLockedRemoval, recordRetiredBinaries, sweepRetiredBinaries } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'sync-dir.mjs')).href
);

function makeTempWorkspace(prefix = 'agy-win-lock-') {
  const baseTmp = process.env.AGY_MARKET_TEST_TMPDIR || tmpdir();
  mkdirSync(baseTmp, { recursive: true });
  const root = mkdtempSync(join(baseTmp, prefix));
  const configDir = join(root, 'config');
  const pluginsDir = join(configDir, 'plugins');
  const dataDir = join(root, 'sidecar_data');
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return {
    root,
    configDir,
    pluginsDir,
    dataDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function writePluginTree(parentDir, dirName, files) {
  const fullDir = join(parentDir, dirName);
  mkdirSync(fullDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(fullDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    if (Buffer.isBuffer(content)) {
      writeFileSync(abs, content);
    } else {
      writeFileSync(abs, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`, 'utf8');
    }
  }
  return fullDir;
}

function collectRelEntries(rootDir, prefix = '') {
  const out = [];
  if (!existsSync(rootDir)) return out;
  for (const name of readdirSync(rootDir)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const full = join(rootDir, name);
    out.push(rel);
    try {
      const sub = readdirSync(full);
      if (sub.length > 0) out.push(...collectRelEntries(full, rel));
    } catch {
      /* file or unreadable */
    }
  }
  return out;
}

function denyDirAccess(dirPath, { blockRename = false } = {}) {
  if (process.platform === 'win32') {
    const user = process.env.USERNAME;
    assert.ok(user, 'USERNAME environment variable required on win32');
    const rights = blockRename ? '(OI)(CI)(RX,D)' : '(OI)(CI)(RX)';
    execFileSync('icacls', [dirPath, '/deny', `${user}:${rights}`], { stdio: 'pipe' });
    return () => {
      try {
        execFileSync('icacls', [dirPath, '/remove:d', user], { stdio: 'pipe' });
      } catch {
        /* ignore cleanup errors */
      }
    };
  }
  // On POSIX, chmod 0o000 denies scandir/traversal inside dirPath (and blocks recursive rm on
  // non-empty dirs), whereas rename(2) within a writable parent is governed by the parent's write
  // bit. Callers needing rename-blocking on POSIX without making the parent read-only pair this
  // with a renameSync guard via withPatchedFs.
  chmodSync(dirPath, 0o000);
  return () => {
    try {
      chmodSync(dirPath, 0o755);
    } catch {
      /* ignore cleanup errors */
    }
  };
}

function canEnforceDirDeny() {
  if (process.platform === 'win32') return Boolean(process.env.USERNAME);
  return typeof process.getuid === 'function' ? process.getuid() !== 0 : true;
}

async function spawnLiveHolder({ cwd, openFiles = [], watchDirs = [] }) {
  const script = `
const fs = require('node:fs');
const payload = JSON.parse(process.argv[1]);
const fds = payload.openFiles.map((p) => fs.openSync(p, 'r'));
const watchers = payload.watchDirs.map((d) => fs.watch(d));
process.stdout.write('READY\\n');
process.stdin.resume();
process.stdin.once('data', () => {
  for (const w of watchers) { try { w.close(); } catch {} }
  for (const fd of fds) { try { fs.closeSync(fd); } catch {} }
  process.exit(0);
});
`;
  const child = spawn(process.execPath, ['-e', script, JSON.stringify({ openFiles, watchDirs })], {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  await Promise.race([
    new Promise((resolveReady, rejectReady) => {
      let buf = '';
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (buf.includes('READY')) resolveReady();
      });
      child.once('error', rejectReady);
    }),
    exited.then(([code]) => {
      throw new Error(`Holder child exited early (code=${code}): ${stderr}`);
    }),
  ]);
  return {
    child,
    async stop() {
      if (child.exitCode !== null || child.killed) return;
      try {
        child.stdin.end('bye\n');
      } catch {
        child.kill();
      }
      await exited;
    },
  };
}

test('fs-lock isolates ENOTEMPTY to DIR_REMOVE_LOCK_CODES without polluting LOCK_ERROR_CODES or withLockRetrySync', () => {
  assert.equal(LOCK_ERROR_CODES.has('EBUSY'), true);
  assert.equal(LOCK_ERROR_CODES.has('EPERM'), true);
  assert.equal(LOCK_ERROR_CODES.has('EACCES'), true);
  assert.equal(LOCK_ERROR_CODES.has('ENOTEMPTY'), false, 'ENOTEMPTY must NOT pollute generic LOCK_ERROR_CODES');

  assert.equal(DIR_REMOVE_LOCK_CODES.has('EBUSY'), true);
  assert.equal(DIR_REMOVE_LOCK_CODES.has('EPERM'), true);
  assert.equal(DIR_REMOVE_LOCK_CODES.has('EACCES'), true);
  assert.equal(DIR_REMOVE_LOCK_CODES.has('ENOTEMPTY'), true);

  let enotemptyAttempts = 0;
  assert.throws(() => {
    withLockRetrySync(
      () => {
        enotemptyAttempts++;
        throw Object.assign(new Error('directory not empty'), { code: 'ENOTEMPTY' });
      },
      [1, 1, 1],
    );
  }, { code: 'ENOTEMPTY' });
  assert.equal(enotemptyAttempts, 1, 'withLockRetrySync must NOT retry ENOTEMPTY');

  let busyAttempts = 0;
  const val = withLockRetrySync(
    () => {
      busyAttempts++;
      if (busyAttempts < 2) throw Object.assign(new Error('transient lock'), { code: 'EBUSY' });
      return 'ok';
    },
    [1, 1],
  );
  assert.equal(val, 'ok');
  assert.equal(busyAttempts, 2);
});

test('Disable lock fallback (EPERM/EBUSY) skips recursive rmSync completely and re-enables cleanly', () => {
  for (const lockCode of ['EPERM', 'EBUSY']) {
    const ws = makeTempWorkspace(`agy-disable-${lockCode.toLowerCase()}-`);
    try {
      const spriteBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      writePluginTree(ws.pluginsDir, 'agy-dsh-pet', {
        'plugin.json': { name: 'agy-dsh-pet', displayName: 'Pet', version: '1.2.0' },
        'assets/sprite.png': spriteBytes,
        'scripts/run.mjs': 'export const ok = true;\n',
        'sidecars/pet/sidecar.json': { command: 'node', args: ['server.mjs'] },
        'sidecars/pet/server.mjs': 'console.log("pet");\n',
      });

      let rmCalls = 0;
      const disableRes = toggleInstalledPlugin({
        dir: 'agy-dsh-pet',
        enabled: false,
        configDir: ws.configDir,
        dataDir: ws.dataDir,
        nowMs: 1765000000000,
        renameOverride() {
          throw Object.assign(new Error(`${lockCode}: active sidecar holds handle`), { code: lockCode });
        },
        rmOverride() {
          rmCalls++;
          throw Object.assign(new Error('ENOTEMPTY: must not be called on lock fallback'), { code: 'ENOTEMPTY' });
        },
      });

      assert.equal(rmCalls, 0, `Disable ${lockCode} fallback MUST skip recursive rmFn(activePath)`);
      assert.equal(disableRes.ok, true);
      assert.equal(disableRes.enabled, false);
      assert.equal(disableRes.parkedByMarket, true);
      assert.equal(disableRes.lockedOnDisable, true);
      assert.equal(disableRes.restartRequired, true);
      assert.equal(disableRes.activation.level, 'host-restart');

      const parkedDir = join(ws.dataDir, 'disabled-plugins', 'agy-dsh-pet');
      const activeDir = join(ws.pluginsDir, 'agy-dsh-pet');
      assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
      assert.deepEqual(readFileSync(join(parkedDir, 'assets', 'sprite.png')), spriteBytes);
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false);

      const enableRes = toggleInstalledPlugin({
        dir: 'agy-dsh-pet',
        enabled: true,
        configDir: ws.configDir,
        dataDir: ws.dataDir,
      });
      assert.equal(enableRes.ok, true);
      assert.equal(enableRes.enabled, true);
      assert.equal(enableRes.parkedByMarket, false);
      assert.equal(existsSync(parkedDir), false);
      assert.deepEqual(readFileSync(join(activeDir, 'assets', 'sprite.png')), spriteBytes);
    } finally {
      ws.cleanup();
    }
  }
});

test('Disable cross-volume (EXDEV) fallback catches ENOTEMPTY via DIR_REMOVE_LOCK_CODES without split-brain', () => {
  const ws = makeTempWorkspace('agy-disable-exdev-enotempty-');
  try {
    const payload = Buffer.from('CROSS_VOLUME_ASSETS_PAYLOAD');
    writePluginTree(ws.pluginsDir, 'cross-pet', {
      'plugin.json': { name: 'cross-pet', displayName: 'Cross Pet', version: '1.0.0' },
      'assets/data.bin': payload,
      'sidecars/pet/server.mjs': 'console.log("alive");\n',
    });

    let rmCalls = 0;
    const disableRes = toggleInstalledPlugin({
      dir: 'cross-pet',
      enabled: false,
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      nowMs: 1765000010000,
      renameOverride() {
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
      },
      rmOverride() {
        rmCalls++;
        throw Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' });
      },
    });

    assert.equal(rmCalls, 1, 'EXDEV cross-volume path should attempt rmFn once before catching ENOTEMPTY');
    assert.equal(disableRes.ok, true);
    assert.equal(disableRes.enabled, false);
    assert.equal(disableRes.parkedByMarket, true);
    assert.equal(disableRes.lockedOnDisable, true);
    assert.equal(disableRes.restartRequired, true);
    assert.equal(disableRes.activation.level, 'host-restart');

    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'cross-pet');
    const activeDir = join(ws.pluginsDir, 'cross-pet');
    assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
    assert.deepEqual(readFileSync(join(parkedDir, 'assets', 'data.bin')), payload);
    assert.equal(existsSync(join(activeDir, 'plugin.json')), false);

    const enableRes = toggleInstalledPlugin({
      dir: 'cross-pet',
      enabled: true,
      configDir: ws.configDir,
      dataDir: ws.dataDir,
    });
    assert.equal(enableRes.ok, true);
    assert.equal(enableRes.enabled, true);
    assert.deepEqual(readFileSync(join(activeDir, 'assets', 'data.bin')), payload);
  } finally {
    ws.cleanup();
  }
});

test('Uninstall symmetrical ENOTEMPTY and lock-rename fallbacks degrade cleanly to removed=true, locked=true, restartRequired=true', async () => {
  // Case A: rmOverride throws ENOTEMPTY directly
  {
    const ws = makeTempWorkspace('agy-uninstall-enotempty-a-');
    try {
      const activeDir = writePluginTree(ws.pluginsDir, 'pet-a', {
        'plugin.json': { name: 'pet-a', displayName: 'Pet A', version: '1.0.0' },
        'assets/icon.png': Buffer.from('PNG'),
        'sidecars/pet/server.mjs': 'export {};\n',
      });

      const res = removeMarketPluginFiles({
        dir: 'pet-a',
        configDir: ws.configDir,
        dataDir: ws.dataDir,
        nowMs: 1765000020000,
        rmOverride() {
          throw Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' });
        },
      });
      assert.equal(res.removed, true);
      assert.equal(res.locked, true);
      assert.equal(res.restartRequired, true);
      assert.equal(res.activation.level, 'host-restart');
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false);
    } finally {
      ws.cleanup();
    }
  }

  // Case B: EXDEV on same-volume staging rename -> rmOverride throws ENOTEMPTY
  {
    const ws = makeTempWorkspace('agy-uninstall-enotempty-b-');
    try {
      const activeDir = writePluginTree(ws.pluginsDir, 'pet-b', {
        'plugin.json': { name: 'pet-b', displayName: 'Pet B', version: '1.0.0' },
        'assets/model.bin': Buffer.from('BIN'),
      });

      const res = await uninstallPlugin({
        dir: 'pet-b',
        configDir: ws.configDir,
        dataDir: ws.dataDir,
        nowMs: 1765000030000,
        renameOverride(src, dst) {
          if (resolve(src) === resolve(activeDir)) {
            throw Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' });
          }
          renameSync(src, dst);
        },
        rmOverride() {
          throw Object.assign(new Error('ENOTEMPTY: directory not empty'), { code: 'ENOTEMPTY' });
        },
      });
      assert.equal(res.removed, true);
      assert.equal(res.locked, true);
      assert.equal(res.restartRequired, true);
      assert.equal(res.activation.level, 'host-restart');
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false);
    } finally {
      ws.cleanup();
    }
  }

  // Case C: same-volume staging rename fails with EBUSY -> skips recursive rmFn completely
  {
    const ws = makeTempWorkspace('agy-uninstall-ebusy-skip-rm-');
    try {
      const activeDir = writePluginTree(ws.pluginsDir, 'pet-c', {
        'plugin.json': { name: 'pet-c', displayName: 'Pet C', version: '1.0.0' },
        'sidecars/pet/server.mjs': 'export {};\n',
      });

      let rmCalls = 0;
      const res = removeMarketPluginFiles({
        dir: 'pet-c',
        configDir: ws.configDir,
        dataDir: ws.dataDir,
        nowMs: 1765000040000,
        renameOverride() {
          throw Object.assign(new Error('EBUSY: cwd held'), { code: 'EBUSY' });
        },
        rmOverride() {
          rmCalls++;
          throw Object.assign(new Error('ENOTEMPTY: must not invoke recursive rm'), { code: 'ENOTEMPTY' });
        },
      });
      assert.equal(rmCalls, 0, 'Uninstall lock fallback MUST skip recursive rmFn');
      assert.equal(res.removed, true);
      assert.equal(res.locked, true);
      assert.equal(res.restartRequired, true);
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false);
    } finally {
      ws.cleanup();
    }
  }
});

test(
  'Windows real Node subprocess holding plugin CWD + open file handles + fs.watch: disable -> immediate re-enable -> exit -> sweepRetiredBinaries',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async () => {
    const ws = makeTempWorkspace('agy-win-e2e-sidecar-');
    let holder = null;
    try {
      const spriteBytes = Buffer.from('REAL_WIN32_SPRITE_BINARY_BYTES_' + 'x'.repeat(4096));
      const serverCode = 'export const started = true;\n';
      const skillText = '---\nname: pet-skill\n---\nLive sidecar test\n';
      const activeDir = writePluginTree(ws.pluginsDir, 'agy-dsh-pet', {
        'plugin.json': { name: 'agy-dsh-pet', displayName: 'DSH Pet', version: '2.0.0' },
        'assets/sprite.bin': spriteBytes,
        'scripts/watch-me.txt': 'watched-file\n',
        'skills/pet-skill/SKILL.md': skillText,
        'sidecars/pet/sidecar.json': { command: 'node', args: ['server.mjs'] },
        'sidecars/pet/server.mjs': serverCode,
      });
      const parkedDir = join(ws.dataDir, 'disabled-plugins', 'agy-dsh-pet');
      const sidecarCwd = join(activeDir, 'sidecars', 'pet');
      const openSprite = join(activeDir, 'assets', 'sprite.bin');
      const openManifest = join(activeDir, 'plugin.json');
      const watchedDir = join(activeDir, 'scripts');

      holder = await spawnLiveHolder({
        cwd: sidecarCwd,
        openFiles: [openSprite, openManifest],
        watchDirs: [watchedDir],
      });

      // 1. Disable while subprocess actively holds CWD + open handles + fs.watch
      const disableRes = toggleInstalledPlugin({
        dir: 'agy-dsh-pet',
        enabled: false,
        configDir: ws.configDir,
        dataDir: ws.dataDir,
      });
      assert.equal(disableRes.ok, true);
      assert.equal(disableRes.enabled, false);
      assert.equal(disableRes.parkedByMarket, true);
      assert.equal(disableRes.lockedOnDisable, true);
      assert.equal(disableRes.restartRequired, true);
      assert.equal(disableRes.activation.level, 'host-restart');

      // Parked copy is byte-complete and active plugin.json is gone
      assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
      assert.deepEqual(readFileSync(join(parkedDir, 'assets', 'sprite.bin')), spriteBytes);
      assert.equal(readFileSync(join(parkedDir, 'sidecars', 'pet', 'server.mjs'), 'utf8'), serverCode);
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false);

      // Held CWD directory shell must remain healthy and readable (zero DELETE_PENDING EPERM scandir!)
      assert.doesNotThrow(() => readdirSync(sidecarCwd), 'Held CWD directory must remain readable without EPERM');

      // 2. Immediately re-enable while subprocess is STILL running
      const enableRes = toggleInstalledPlugin({
        dir: 'agy-dsh-pet',
        enabled: true,
        configDir: ws.configDir,
        dataDir: ws.dataDir,
      });
      assert.equal(enableRes.ok, true);
      assert.equal(enableRes.enabled, true);
      assert.equal(enableRes.parkedByMarket, false);
      assert.equal(existsSync(parkedDir), false);

      // All plugin files restored with byte-for-byte integrity
      assert.equal(existsSync(join(activeDir, 'plugin.json')), true);
      assert.deepEqual(readFileSync(join(activeDir, 'assets', 'sprite.bin')), spriteBytes);
      assert.equal(readFileSync(join(activeDir, 'sidecars', 'pet', 'server.mjs'), 'utf8'), serverCode);
      assert.equal(readFileSync(join(activeDir, 'skills', 'pet-skill', 'SKILL.md'), 'utf8'), skillText);
      assert.equal(readFileSync(join(activeDir, 'scripts', 'watch-me.txt'), 'utf8'), 'watched-file\n');

      // 3. Stop subprocess and sweep retired binaries: zero remaining & zero orphan .old.<ts> artifacts
      await holder.stop();
      holder = null;

      const gc = sweepRetiredBinaries(ws.dataDir, { pluginsDir: ws.pluginsDir });
      assert.equal(gc.remaining, 0);
      const allEntries = collectRelEntries(activeDir);
      const orphanRetired = allEntries.filter((rel) => /\.old\.\d{10,}$/.test(rel));
      assert.deepEqual(orphanRetired, [], `No orphan .old.<ts> entries should remain, found: ${orphanRetired.join(', ')}`);
    } finally {
      if (holder) await holder.stop();
      ws.cleanup();
    }
  },
);

test(
  'Windows real Node subprocess holding plugin CWD + open handle: uninstall degrades cleanly without ENOTEMPTY and sweeps shell after exit',
  { skip: process.platform !== 'win32', timeout: 30000 },
  async () => {
    const ws = makeTempWorkspace('agy-win-e2e-uninstall-');
    let holder = null;
    try {
      const activeDir = writePluginTree(ws.pluginsDir, 'live-uninstall-pet', {
        'plugin.json': { name: 'live-uninstall-pet', displayName: 'Live Pet', version: '1.0.0' },
        'assets/data.bin': Buffer.from('LIVE_DATA'),
        'sidecars/pet/server.mjs': 'export {};\n',
      });
      const sidecarCwd = join(activeDir, 'sidecars', 'pet');
      holder = await spawnLiveHolder({
        cwd: sidecarCwd,
        openFiles: [join(activeDir, 'assets', 'data.bin')],
      });

      const res = removeMarketPluginFiles({
        dir: 'live-uninstall-pet',
        configDir: ws.configDir,
        dataDir: ws.dataDir,
      });
      assert.equal(res.removed, true);
      assert.equal(res.locked, true);
      assert.equal(res.restartRequired, true);
      assert.equal(res.activation.level, 'host-restart');
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false);
      assert.doesNotThrow(() => readdirSync(sidecarCwd), 'Held CWD shell must not be poisoned into EPERM');

      await holder.stop();
      holder = null;

      const gc = sweepRetiredBinaries(ws.dataDir, { pluginsDir: ws.pluginsDir });
      assert.equal(gc.remaining, 0);
      assert.equal(existsSync(activeDir), false, 'Empty uninstalled shell must be pruned after handle release');
    } finally {
      if (holder) await holder.stop();
      ws.cleanup();
    }
  },
);

test('Data preservation: isOnlyPluginRemnantFiles fails closed on unknown unreadable dir, unmanaged user files, unregistered .old.<ts>, and user-edited files', () => {
  const ws = makeTempWorkspace('agy-data-preserve-remnant-');
  let restoreAcl = null;
  try {
    const activeDir = writePluginTree(ws.pluginsDir, 'safe-plug', {
      'plugin.json': { name: 'safe-plug', displayName: 'Safe Plug', version: '1.0.0' },
      'config.json': JSON.stringify({ theme: 'default' }),
      'assets/logo.txt': 'logo-v1',
    });
    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'safe-plug');

    // Park cleanly first
    assert.equal(
      toggleInstalledPlugin({ dir: 'safe-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
      true,
    );
    assert.equal(existsSync(activeDir), false);
    assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);

    // 1. Unmanaged user file in activeDir -> MUST fail closed and preserve file
    mkdirSync(activeDir, { recursive: true });
    const userNote = join(activeDir, 'user-notes.txt');
    writeFileSync(userNote, 'important user notes', 'utf8');
    assert.throws(
      () => toggleInstalledPlugin({ dir: 'safe-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
      /ERR_TARGET_DIR_EXISTS/,
    );
    assert.equal(readFileSync(userNote, 'utf8'), 'important user notes');
    assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
    unlinkSync(userNote);

    // 2. Unregistered file matching .old.<ts> regex -> MUST fail closed and preserve file
    const fakeRetired = join(activeDir, 'backup.old.1730000000000');
    writeFileSync(fakeRetired, 'user manual backup', 'utf8');
    assert.throws(
      () => toggleInstalledPlugin({ dir: 'safe-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
      /ERR_TARGET_DIR_EXISTS/,
    );
    assert.equal(readFileSync(fakeRetired, 'utf8'), 'user manual backup');
    assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
    unlinkSync(fakeRetired);

    // 3. Same filename as parked config.json but user-edited contents -> MUST fail closed and preserve edit
    const editedCfg = join(activeDir, 'config.json');
    writeFileSync(editedCfg, JSON.stringify({ theme: 'user-custom-dark' }), 'utf8');
    assert.throws(
      () => toggleInstalledPlugin({ dir: 'safe-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
      /ERR_TARGET_DIR_EXISTS/,
    );
    assert.equal(readFileSync(editedCfg, 'utf8'), JSON.stringify({ theme: 'user-custom-dark' }));
    assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
    unlinkSync(editedCfg);

    // 4. Unknown unreadable directory `user-secrets/` (not in parkedPath) -> MUST fail closed and preserve directory
    if (canEnforceDirDeny()) {
      const secretDir = join(activeDir, 'user-secrets');
      mkdirSync(secretDir, { recursive: true });
      writeFileSync(join(secretDir, 'api-key.txt'), 'super-secret-token', 'utf8');
      restoreAcl = denyDirAccess(secretDir);

      assert.throws(
        () => toggleInstalledPlugin({ dir: 'safe-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
        /ERR_TARGET_DIR_EXISTS/,
      );
      restoreAcl();
      restoreAcl = null;

      assert.equal(readFileSync(join(secretDir, 'api-key.txt'), 'utf8'), 'super-secret-token');
      assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
      rmSync(secretDir, { recursive: true, force: true });
    }

    // 5. After removing user data, re-enable succeeds cleanly
    const enableRes = toggleInstalledPlugin({
      dir: 'safe-plug',
      enabled: true,
      configDir: ws.configDir,
      dataDir: ws.dataDir,
    });
    assert.equal(enableRes.enabled, true);
    assert.equal(existsSync(parkedDir), false);
    assert.equal(readFileSync(join(activeDir, 'config.json'), 'utf8'), JSON.stringify({ theme: 'default' }));
  } finally {
    if (restoreAcl) restoreAcl();
    ws.cleanup();
  }
});

test('Data preservation: copyToVault fails closed on unreadable subdir/file, cleans staging, preserves activePath/plugin.json, and keeps unregistered .old.<ts> files', async () => {
  const ws = makeTempWorkspace('agy-copy-to-vault-rollback-');
  let restoreAcl = null;
  let psLockChild = null;
  let psExited = null;
  try {
    const activeDir = writePluginTree(ws.pluginsDir, 'vault-guard', {
      'plugin.json': { name: 'vault-guard', displayName: 'Vault Guard', version: '1.0.0' },
      'user-backup.old.1730000000000': 'user-data-matching-old-regex',
      'private/secret.txt': 'do-not-drop-me',
    });
    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'vault-guard');
    const privateDir = join(activeDir, 'private');

    // A. Unreadable subdirectory -> copyToVault MUST throw, clean staging, not create parkedPath, keep plugin.json
    if (canEnforceDirDeny()) {
      restoreAcl = denyDirAccess(privateDir);
      assert.throws(() => {
        toggleInstalledPlugin({
          dir: 'vault-guard',
          enabled: false,
          configDir: ws.configDir,
          dataDir: ws.dataDir,
          renameOverride() {
            throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' });
          },
        });
      });
      restoreAcl();
      restoreAcl = null;

      assert.equal(existsSync(parkedDir), false, 'Failed copyToVault must NOT create parkedPath');
      assert.equal(existsSync(join(activeDir, 'plugin.json')), true, 'Failed copyToVault must NOT delete activePath/plugin.json');
      assert.equal(readFileSync(join(privateDir, 'secret.txt'), 'utf8'), 'do-not-drop-me');
      assert.deepEqual(readdirSync(join(ws.dataDir, 'staging')), [], 'Temp staging dir must be cleaned on failure');
    }

    // B. On Windows, exclusively locked regular file (FileShare.None) -> copyToVault MUST throw & roll back cleanly
    if (process.platform === 'win32') {
      const secretFile = join(privateDir, 'secret.txt');
      psLockChild = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          "$f=[IO.File]::Open($env:AGY_EXCL_LOCK, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None); try { [Console]::WriteLine('LOCKED'); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }",
        ],
        {
          env: { ...process.env, AGY_EXCL_LOCK: secretFile },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      psExited = once(psLockChild, 'exit');
      await Promise.race([
        once(psLockChild.stdout, 'data'),
        psExited.then(() => {
          throw new Error('Exclusive lock helper exited early');
        }),
      ]);

      assert.throws(() => {
        toggleInstalledPlugin({
          dir: 'vault-guard',
          enabled: false,
          configDir: ws.configDir,
          dataDir: ws.dataDir,
          renameOverride() {
            throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' });
          },
        });
      });

      assert.equal(existsSync(parkedDir), false, 'Exclusive file lock failure must NOT create parkedPath');
      assert.equal(existsSync(join(activeDir, 'plugin.json')), true, 'Exclusive file lock failure must preserve plugin.json');
      assert.deepEqual(readdirSync(join(ws.dataDir, 'staging')), [], 'Temp staging dir must be cleaned on exclusive lock failure');

      psLockChild.stdin.end('\n');
      await psExited;
      psLockChild = null;
      psExited = null;
    }

    // C. Once readable again, fallback disable preserves unregistered user-backup.old.<ts> inside parkedPath!
    const disableRes = toggleInstalledPlugin({
      dir: 'vault-guard',
      enabled: false,
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      renameOverride() {
        throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' });
      },
    });
    assert.equal(disableRes.parkedByMarket, true);
    assert.equal(readFileSync(join(parkedDir, 'user-backup.old.1730000000000'), 'utf8'), 'user-data-matching-old-regex');
    assert.equal(readFileSync(join(parkedDir, 'private', 'secret.txt'), 'utf8'), 'do-not-drop-me');
  } finally {
    if (restoreAcl) restoreAcl();
    if (psLockChild) {
      try {
        psLockChild.stdin.end('\n');
      } catch {
        psLockChild.kill();
      }
      if (psExited) await psExited;
    }
    ws.cleanup();
  }
});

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

test(
  'Enable failure on pre-existing unreadable plugin core subdir preserves parkedPath intact and leaves no half-active plugin.json',
  { skip: !canEnforceDirDeny(), timeout: 30000 },
  async (t) => {
    const ws = makeTempWorkspace('agy-enable-locked-core-');
    let restoreAcl = null;
    let holder = null;
    try {
      const spriteBytes = Buffer.from('PARKED_ASSET_BYTES_INTACT');
      const activeDir = writePluginTree(ws.pluginsDir, 'locked-core-pet', {
        'plugin.json': { name: 'locked-core-pet', displayName: 'Locked Core Pet', version: '1.0.0' },
        'assets/sprite.bin': spriteBytes,
        'scripts/helper.mjs': 'export const helper = 1;\n',
      });
      const parkedDir = join(ws.dataDir, 'disabled-plugins', 'locked-core-pet');

      // Park plugin cleanly first
      assert.equal(
        toggleInstalledPlugin({ dir: 'locked-core-pet', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir })
          .parkedByMarket,
        true,
      );

      // Simulate a pre-existing DELETE_PENDING core directory (`activeDir/assets`) + held activeDir root.
      // Windows uses a real CWD holder + icacls (OI)(CI)(RX,D).
      // POSIX pairs chmod 0o000 on a non-empty subdir (real EACCES on scandir/rm) with a scoped
      // renameSync guard for activeDir & activeDir/assets so activeDir stays writable (ensuring
      // the no-half-active plugin.json check is never masked by a read-only parent dir).
      const lockedAssetsDir = join(activeDir, 'assets');
      mkdirSync(lockedAssetsDir, { recursive: true });
      if (process.platform === 'win32') {
        holder = await spawnLiveHolder({ cwd: activeDir });
      } else {
        writeFileSync(join(lockedAssetsDir, 'stale.bin'), Buffer.from('LOCKED_REMNANT'));
      }
      restoreAcl = denyDirAccess(lockedAssetsDir, { blockRename: true });

      const absActiveDir = resolve(activeDir);
      const absLockedAssetsDir = resolve(lockedAssetsDir);
      const runEnable = () => {
        const invoke = () =>
          toggleInstalledPlugin({
            dir: 'locked-core-pet',
            enabled: true,
            configDir: ws.configDir,
            dataDir: ws.dataDir,
          });
        if (process.platform === 'win32') return invoke();
        return withPatchedFs(
          t,
          {
            renameSync(orig, oldPath, newPath) {
              const absOld = resolve(String(oldPath));
              if (absOld === absActiveDir || absOld === absLockedAssetsDir) {
                throw makeCodeError('EPERM', `EPERM: operation not permitted, rename '${oldPath}'`);
              }
              return orig(oldPath, newPath);
            },
          },
          invoke,
        );
      };

      assert.throws(
        runEnable,
        (err) => {
          assert.equal(err?.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
          assert.equal(err?.restartRequired, true);
          assert.ok(Array.isArray(err?.lockedPaths) && err.lockedPaths.includes('assets'));
          assert.match(String(err?.message || ''), /ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE/);
          return true;
        },
      );

      // Critical invariant: parkedPath 100% intact and activePath/plugin.json NOT created!
      assert.equal(existsSync(join(parkedDir, 'plugin.json')), true, 'parkedPath/plugin.json MUST remain intact');
      assert.deepEqual(readFileSync(join(parkedDir, 'assets', 'sprite.bin')), spriteBytes);
      assert.equal(readFileSync(join(parkedDir, 'scripts', 'helper.mjs'), 'utf8'), 'export const helper = 1;\n');
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false, 'Failed enable MUST NOT leave half-active plugin.json');
      assert.equal(
        existsSync(join(ws.dataDir, 'retired-binaries.json')),
        false,
        'Failed rename must not leave phantom ledger entries',
      );
    } finally {
      if (restoreAcl) restoreAcl();
      if (holder) await holder.stop();
      ws.cleanup();
    }
  },
);

test('P0 top-level symlink/NTFS Junction guard: enable & cleanupLockedPluginDir refuse to traverse external target and preserve 100% of external files', () => {
  const ws = makeTempWorkspace('agy-p0-top-junction-');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    // 1. Enable path: activePath is a top-level NTFS Junction/symlink to an external directory
    // containing a matching file and an empty subdirectory (no plugin.json).
    const activeDir = writePluginTree(ws.pluginsDir, 'junc-plug', {
      'plugin.json': { name: 'junc-plug', displayName: 'Junc Plug', version: '1.0.0' },
      'config.json': JSON.stringify({ theme: 'default' }),
    });
    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'junc-plug');
    assert.equal(
      toggleInstalledPlugin({ dir: 'junc-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
      true,
    );
    assert.equal(existsSync(activeDir), false);

    const externalDir = join(ws.root, 'external-user-target');
    mkdirSync(join(externalDir, 'empty-sub'), { recursive: true });
    const externalConfig = join(externalDir, 'config.json');
    writeFileSync(externalConfig, JSON.stringify({ theme: 'default' }), 'utf8');
    symlinkSync(externalDir, activeDir, linkType);

    assert.throws(
      () => toggleInstalledPlugin({ dir: 'junc-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
      /ERR_TARGET_DIR_EXISTS/,
      'Enable MUST fail closed when plugins/<dir> is a top-level symlink/NTFS Junction',
    );
    assert.equal(lstatSync(activeDir).isSymbolicLink(), true, 'Top-level junction itself MUST remain untouched');
    assert.equal(readFileSync(externalConfig, 'utf8'), JSON.stringify({ theme: 'default' }), 'External file MUST remain 100% intact');
    assert.equal(existsSync(join(externalDir, 'empty-sub')), true, 'External empty subdir MUST NOT be moved/destroyed');
    assert.equal(existsSync(join(parkedDir, 'plugin.json')), true, 'Parked plugin MUST remain intact');

    // Clean up live junction and test dangling junction at plugins/<dir>
    if (process.platform === 'win32') rmSync(activeDir, { recursive: true, force: true });
    else unlinkSync(activeDir);
    const missingExternal = join(ws.root, 'does-not-exist-target');
    mkdirSync(missingExternal, { recursive: true });
    symlinkSync(missingExternal, activeDir, linkType);
    rmSync(missingExternal, { recursive: true, force: true });

    assert.throws(
      () => toggleInstalledPlugin({ dir: 'junc-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
      /ERR_TARGET_DIR_EXISTS/,
      'Enable MUST fail closed on dangling top-level junction/symlink',
    );
    assert.equal(lstatSync(activeDir).isSymbolicLink(), true);
    assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);

    // 2. Direct cleanupLockedPluginDir defense-in-depth: even if a caller reaches fallback cleanup on
    // a top-level junction (simulated via linkInfoOverride returning isSymlink:false), cleanupLockedPluginDir
    // MUST check lstatSync(targetDir) and refuse to traverse or delete external files.
    const externalKeepDir = join(ws.root, 'external-keep-target');
    mkdirSync(join(externalKeepDir, 'sub-folder'), { recursive: true });
    writeFileSync(join(externalKeepDir, 'plugin.json'), JSON.stringify({ name: 'keep-plug', version: '1.0.0' }), 'utf8');
    writeFileSync(join(externalKeepDir, 'precious.txt'), 'DO_NOT_TOUCH_EXTERNAL', 'utf8');
    const keepLinkPath = join(ws.pluginsDir, 'keep-plug');
    symlinkSync(externalKeepDir, keepLinkPath, linkType);

    const res = removeMarketPluginFiles({
      dir: 'keep-plug',
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      linkInfoOverride: () => ({ isSymlink: false, realPath: keepLinkPath, lstat: lstatSync(keepLinkPath) }),
      renameOverride: () => {
        throw makeCodeError('EBUSY', 'EBUSY: force cleanupLockedPluginDir fallback');
      },
      rmOverride: () => {
        throw makeCodeError('EBUSY', 'EBUSY: must not rm');
      },
    });
    assert.equal(res.removed, false, 'cleanupLockedPluginDir MUST refuse to traverse top-level junction');
    assert.equal(readFileSync(join(externalKeepDir, 'precious.txt'), 'utf8'), 'DO_NOT_TOUCH_EXTERNAL');
    assert.equal(existsSync(join(externalKeepDir, 'plugin.json')), true);
    assert.equal(existsSync(join(externalKeepDir, 'sub-folder')), true);
    assert.equal(lstatSync(keepLinkPath).isSymbolicLink(), true);
  } finally {
    ws.cleanup();
  }
});

test('P1 isOnlyPluginRemnantFiles fails closed when user-modified file is exclusively locked (EBUSY/FileShare.None)', async (t) => {
  const ws = makeTempWorkspace('agy-p1-locked-user-edit-');
  let psLockChild = null;
  let psExited = null;
  try {
    const activeDir = writePluginTree(ws.pluginsDir, 'edit-lock-plug', {
      'plugin.json': { name: 'edit-lock-plug', displayName: 'Edit Lock Plug', version: '1.0.0' },
      'config.json': JSON.stringify({ theme: 'default' }),
    });
    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'edit-lock-plug');
    assert.equal(
      toggleInstalledPlugin({ dir: 'edit-lock-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
      true,
    );

    mkdirSync(activeDir, { recursive: true });
    const editedCfg = join(activeDir, 'config.json');
    const userModified = JSON.stringify({ theme: 'custom-user-secret' });
    writeFileSync(editedCfg, userModified, 'utf8');

    // A. Cross-platform deterministic EBUSY/EPERM on openSync during filesHaveSameContent
    for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
      withPatchedFs(
        t,
        {
          openSync(orig, p, ...rest) {
            if (resolve(String(p)) === resolve(editedCfg)) {
              throw makeCodeError(code, `${code}: resource busy or locked, open '${p}'`);
            }
            return orig(p, ...rest);
          },
        },
        () => {
          assert.throws(
            () => toggleInstalledPlugin({ dir: 'edit-lock-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
            /ERR_TARGET_DIR_EXISTS/,
            `filesHaveSameContent throwing ${code} MUST fail closed`,
          );
        },
      );
      assert.equal(readFileSync(editedCfg, 'utf8'), userModified);
      assert.deepEqual(
        readdirSync(activeDir).filter((n) => /\.old\.\d{10,}$/.test(n)),
        [],
        'User-modified locked file MUST NOT be retired to .old.<ts>',
      );
      assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
    }

    // B. Real Windows FileShare.None exclusive file lock via PowerShell
    if (process.platform === 'win32') {
      psLockChild = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          "$f=[IO.File]::Open($env:AGY_EXCL_LOCK, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None); try { [Console]::WriteLine('LOCKED'); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }",
        ],
        {
          env: { ...process.env, AGY_EXCL_LOCK: editedCfg },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      psExited = once(psLockChild, 'exit');
      await Promise.race([
        once(psLockChild.stdout, 'data'),
        psExited.then(() => {
          throw new Error('Exclusive lock helper exited early');
        }),
      ]);

      assert.throws(
        () => toggleInstalledPlugin({ dir: 'edit-lock-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
        /ERR_TARGET_DIR_EXISTS/,
        'Real Windows FileShare.None locked user-modified file MUST fail closed',
      );

      psLockChild.stdin.end('\n');
      await psExited;
      psLockChild = null;
      psExited = null;

      assert.equal(readFileSync(editedCfg, 'utf8'), userModified, 'User edit MUST survive intact after exclusive lock release');
      assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
      assert.equal(existsSync(join(ws.dataDir, 'retired-binaries.json')), false);
    }
  } finally {
    if (psLockChild) {
      try {
        psLockChild.stdin.end('\n');
      } catch {
        psLockChild.kill();
      }
      if (psExited) await psExited;
    }
    ws.cleanup();
  }
});

test('P1 isOnlyPluginRemnantFiles allows registered retired <dir>.old.<ts>/ during re-enable while rejecting unregistered <dir>.old.<ts>/', async (t) => {
  const ws = makeTempWorkspace('agy-p1-retired-dir-');
  let holder = null;
  try {
    const activeDir = writePluginTree(ws.pluginsDir, 'retired-dir-plug', {
      'plugin.json': { name: 'retired-dir-plug', displayName: 'Retired Dir Plug', version: '1.0.0' },
      'assets/sprite.bin': Buffer.from('SPRITE_DATA'),
    });
    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'retired-dir-plug');
    assert.equal(
      toggleInstalledPlugin({ dir: 'retired-dir-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
      true,
    );

    // 1. Unregistered <dir>.old.<ts>/ containing a child file MUST fail closed
    const retiredSub = join(activeDir, 'cache.old.1765000000000');
    const orphanChild = join(retiredSub, 'orphan-child.dat');
    mkdirSync(retiredSub, { recursive: true });
    writeFileSync(orphanChild, 'stale-cache-payload', 'utf8');

    assert.throws(
      () => toggleInstalledPlugin({ dir: 'retired-dir-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
      /ERR_TARGET_DIR_EXISTS/,
      'Unregistered <dir>.old.<ts>/ MUST still fail closed',
    );
    assert.equal(readFileSync(orphanChild, 'utf8'), 'stale-cache-payload');

    // 2. Register the retired directory in retired-binaries.json (matching sync-dir.mjs contract)
    recordRetiredBinaries(ws.dataDir, [retiredSub]);

    // Hold CWD inside retiredSub (win32) AND keep orphanChild locked against sweep/rename so
    // non-empty retiredSub genuinely reaches isOnlyPluginRemnantFiles + cleanupLockedPluginDir + copyIntoRemnant!
    if (process.platform === 'win32') {
      holder = await spawnLiveHolder({ cwd: retiredSub });
    }
    const absRetiredSub = resolve(retiredSub);
    const absOrphanChild = resolve(orphanChild);
    const absActiveDir = resolve(activeDir);

    const enableRes = withPatchedFs(
      t,
      {
        unlinkSync(orig, p) {
          if (resolve(String(p)) === absOrphanChild) {
            throw makeCodeError('EBUSY', `EBUSY: child inside retired dir locked '${p}'`);
          }
          return orig(p);
        },
        renameSync(orig, oldPath, newPath) {
          const absOld = resolve(String(oldPath));
          if (absOld === absRetiredSub || absOld === absActiveDir) {
            throw makeCodeError('EBUSY', `EBUSY: retired dir still held '${oldPath}'`);
          }
          return orig(oldPath, newPath);
        },
      },
      () =>
        toggleInstalledPlugin({
          dir: 'retired-dir-plug',
          enabled: true,
          configDir: ws.configDir,
          dataDir: ws.dataDir,
        }),
    );

    assert.equal(enableRes.ok, true);
    assert.equal(enableRes.enabled, true);
    assert.equal(existsSync(parkedDir), false);
    assert.equal(existsSync(join(activeDir, 'plugin.json')), true);
    assert.deepEqual(readFileSync(join(activeDir, 'assets', 'sprite.bin')), Buffer.from('SPRITE_DATA'));

    // Child inside locked registered retired dir stayed untouched (not double-retired during walkAndSweep)
    assert.equal(readFileSync(orphanChild, 'utf8'), 'stale-cache-payload');
    assert.deepEqual(
      readdirSync(retiredSub),
      ['orphan-child.dat'],
      'Registered retired directory children MUST NOT be double-retired during walkAndSweep',
    );

    if (holder) {
      await holder.stop();
      holder = null;
    }

    // Sweep after lock release cleanly removes the retired directory and its child
    const gc = sweepRetiredBinaries(ws.dataDir, { pluginsDir: ws.pluginsDir });
    assert.equal(gc.remaining, 0);
    assert.equal(existsSync(retiredSub), false);
  } finally {
    if (holder) await holder.stop();
    ws.cleanup();
  }
});

test('P1 entryExistsOrLocked skips DELETE_PENDING stamps and unrecordRetiredBinaries preserves pre-existing & lock-errored ledger entries', (t) => {
  const ws = makeTempWorkspace('agy-p1-ledger-unrecord-');
  try {
    const fixedNow = 1765000050000;
    const activeDir = writePluginTree(ws.pluginsDir, 'ledger-guard', {
      'plugin.json': { name: 'ledger-guard', displayName: 'Ledger Guard', version: '1.0.0' },
      'bin/worker.exe': Buffer.from('MZ_WORKER'),
    });
    const manifestPath = join(activeDir, 'plugin.json');
    const workerPath = join(activeDir, 'bin', 'worker.exe');
    const existingManifestOld = `${manifestPath}.old.${fixedNow}`;
    const existingWorkerOld = `${workerPath}.old.${fixedNow}`;
    const nextWorkerOld = `${workerPath}.old.${fixedNow + 1}`;
    const deletePendingNewWorkerOld = `${workerPath}.old.${fixedNow + 2}`;

    // Pre-seed retired-binaries.json with legitimate prior entries that simulate STATUS_DELETE_PENDING
    // (existsSync -> false, lstatSync -> EPERM)
    recordRetiredBinaries(ws.dataDir, [existingManifestOld, existingWorkerOld]);

    const absExistingManifestOld = resolve(existingManifestOld);
    const absExistingWorkerOld = resolve(existingWorkerOld);
    const absWorkerPath = resolve(workerPath);
    const absWorkerDir = resolve(join(activeDir, 'bin'));
    const absNextWorkerOld = resolve(nextWorkerOld);
    const renameTargets = [];

    withPatchedFs(
      t,
      {
        lstatSync(orig, p, ...rest) {
          const abs = resolve(String(p));
          if (abs === absExistingManifestOld || abs === absExistingWorkerOld) {
            throw makeCodeError('EPERM', `EPERM: STATUS_DELETE_PENDING, lstat '${p}'`);
          }
          return orig(p, ...rest);
        },
        renameSync(orig, oldPath, newPath) {
          const absOld = resolve(String(oldPath));
          const absNew = resolve(String(newPath));
          renameTargets.push({ absOld, absNew });
          // Prevent moving bin/ dir out so retireOrRemoveFile runs on worker.exe
          if (absOld === absWorkerDir) {
            throw makeCodeError('EBUSY', `EBUSY: locked dir '${oldPath}'`);
          }
          if (absOld === absWorkerPath) {
            throw makeCodeError('EBUSY', `EBUSY: cannot rename locked worker '${oldPath}'`);
          }
          return orig(oldPath, newPath);
        },
      },
      () => {
        const res = toggleInstalledPlugin({
          dir: 'ledger-guard',
          enabled: false,
          configDir: ws.configDir,
          dataDir: ws.dataDir,
          nowMs: fixedNow,
          renameOverride() {
            throw makeCodeError('EBUSY', 'EBUSY: activePath locked');
          },
        });
        assert.equal(res.ok, true);
        assert.equal(res.parkedByMarket, true);
        assert.equal(res.lockedOnDisable, true);
      },
    );

    // Must have skipped fixedNow (both ledger-registered AND lstat EPERM) and allocated fixedNow + 1
    assert.ok(
      renameTargets.some((r) => r.absOld === absWorkerPath && r.absNew === absNextWorkerOld),
      'allocateRetiredPath MUST skip DELETE_PENDING & ledger-registered stamp and try nowMs + 1',
    );
    assert.equal(
      renameTargets.some((r) => r.absNew === absExistingWorkerOld || r.absNew === absExistingManifestOld),
      false,
      'Must NEVER collide with pre-existing DELETE_PENDING .old.<nowMs> path',
    );

    // Pre-existing ledger entries MUST remain intact; failed newly-allocated ENOENT entry MUST be cleaned
    const ledgerAfter = JSON.parse(readFileSync(join(ws.dataDir, 'retired-binaries.json'), 'utf8'));
    assert.ok(ledgerAfter.includes(existingManifestOld), 'Pre-existing manifest retired entry MUST NOT be unrecorded');
    assert.ok(ledgerAfter.includes(existingWorkerOld), 'Pre-existing worker retired entry MUST NOT be unrecorded');
    assert.equal(ledgerAfter.includes(nextWorkerOld), false, 'Failed newly-registered ENOENT entry should be unrecorded');

    // Second check: if a newly allocated path itself reports EPERM on lstatSync (DELETE_PENDING) after
    // rename failure, unrecordRetiredBinaries MUST retain it rather than drop it.
    const activeDir2 = writePluginTree(ws.pluginsDir, 'ledger-guard-2', {
      'plugin.json': { name: 'ledger-guard-2', displayName: 'Ledger Guard 2', version: '1.0.0' },
      'bin/worker.exe': Buffer.from('MZ_WORKER_2'),
    });
    const worker2 = join(activeDir2, 'bin', 'worker.exe');
    const worker2Old = `${worker2}.old.${fixedNow}`;
    const absWorker2 = resolve(worker2);
    const absWorker2Dir = resolve(join(activeDir2, 'bin'));
    const absWorker2Old = resolve(worker2Old);
    let worker2RenameAttempted = false;

    withPatchedFs(
      t,
      {
        lstatSync(orig, p, ...rest) {
          if (worker2RenameAttempted && resolve(String(p)) === absWorker2Old) {
            throw makeCodeError('EPERM', `EPERM: DELETE_PENDING after rename '${p}'`);
          }
          return orig(p, ...rest);
        },
        renameSync(orig, oldPath, newPath) {
          const absOld = resolve(String(oldPath));
          if (absOld === absWorker2Dir) throw makeCodeError('EBUSY', 'EBUSY: dir');
          if (absOld === absWorker2) {
            worker2RenameAttempted = true;
            throw makeCodeError('EBUSY', 'EBUSY: ambiguous rename');
          }
          return orig(oldPath, newPath);
        },
      },
      () => {
        const res = toggleInstalledPlugin({
          dir: 'ledger-guard-2',
          enabled: false,
          configDir: ws.configDir,
          dataDir: ws.dataDir,
          nowMs: fixedNow,
          renameOverride() {
            throw makeCodeError('EBUSY', 'EBUSY: root locked');
          },
        });
        assert.equal(res.ok, true);
      },
    );

    const ledgerAfter2 = JSON.parse(readFileSync(join(ws.dataDir, 'retired-binaries.json'), 'utf8'));
    assert.ok(
      ledgerAfter2.includes(worker2Old),
      'unrecordRetiredBinaries MUST NOT drop an entry whose lstatSync reports EPERM (not confirmed ENOENT)',
    );
    assert.equal(ledgerAfter2.includes(deletePendingNewWorkerOld), false);
  } finally {
    ws.cleanup();
  }
});

test('P1 & #56 P2-1 lstatSync EPERM guard on hooks.json priority unload, priority symlink direct unlink, and activePath root EPERM -> structured error', (t) => {
  const ws = makeTempWorkspace('agy-p1-lstat-eperm-');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    // 1. hooks.json throws EPERM on lstatSync during post-commit cleanupLockedPluginDir -> must NOT penetrate Disable
    const activeDir = writePluginTree(ws.pluginsDir, 'hooks-eperm-plug', {
      'plugin.json': { name: 'hooks-eperm-plug', displayName: 'Hooks EPERM', version: '1.0.0' },
      'hooks.json': JSON.stringify({ hooks: {} }),
      'mcp_config.json': JSON.stringify({ mcpServers: {} }),
      'assets/a.txt': 'hello',
    });
    const absHooks = resolve(join(activeDir, 'hooks.json'));
    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'hooks-eperm-plug');

    withPatchedFs(
      t,
      {
        lstatSync(orig, p, ...rest) {
          // Simulate hooks.json entering STATUS_DELETE_PENDING after copyToVault finishes (parkedDir exists)
          if (resolve(String(p)) === absHooks && existsSync(join(parkedDir, 'plugin.json'))) {
            throw makeCodeError('EPERM', `EPERM: STATUS_DELETE_PENDING, lstat '${p}'`);
          }
          return orig(p, ...rest);
        },
      },
      () => {
        const disableRes = toggleInstalledPlugin({
          dir: 'hooks-eperm-plug',
          enabled: false,
          configDir: ws.configDir,
          dataDir: ws.dataDir,
          renameOverride() {
            throw makeCodeError('EBUSY', 'EBUSY: active dir locked');
          },
        });
        assert.equal(disableRes.ok, true);
        assert.equal(disableRes.parkedByMarket, true);
        assert.equal(disableRes.lockedOnDisable, true);
        assert.equal(existsSync(join(activeDir, 'plugin.json')), false);
        assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
      },
    );

    // 2. #56 P2-1: priority entry `hooks.json` as symlink/junction is unlinked directly via removeSymlinkOrJunctionOnly,
    // NEVER renamed to `hooks.json.old.<ts>`, and external target remains 100% intact.
    const extHooksTarget = join(ws.root, 'ext-hooks-target');
    mkdirSync(extHooksTarget, { recursive: true });
    writeFileSync(join(extHooksTarget, 'precious.txt'), 'KEEP_HOOKS_TARGET', 'utf8');
    const symHooksDir = writePluginTree(ws.pluginsDir, 'hooks-sym-plug', {
      'plugin.json': { name: 'hooks-sym-plug', displayName: 'Hooks Sym', version: '1.0.0' },
    });
    const hooksLinkPath = join(symHooksDir, 'hooks.json');
    symlinkSync(extHooksTarget, hooksLinkPath, linkType);
    const absHooksLink = resolve(hooksLinkPath);
    let hooksRenamedToOld = false;

    const uninstallRes = removeMarketPluginFiles({
      dir: 'hooks-sym-plug',
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      renameOverride(src, dst) {
        if (resolve(String(src)) === resolve(symHooksDir)) {
          throw makeCodeError('EBUSY', 'EBUSY: force cleanupLockedPluginDir');
        }
        if (resolve(String(src)) === absHooksLink) {
          hooksRenamedToOld = true;
        }
        return renameSync(src, dst);
      },
    });
    assert.equal(uninstallRes.removed, true);
    assert.equal(hooksRenamedToOld, false, 'Priority symlink/junction hooks.json MUST NOT be renamed to .old.<ts>');
    assert.equal(existsSync(hooksLinkPath), false, 'Priority junction entry itself should be unlinked');
    assert.equal(readFileSync(join(extHooksTarget, 'precious.txt'), 'utf8'), 'KEEP_HOOKS_TARGET');

    // 3. checkRestoreTarget: lstatSync(activePath) throws EPERM -> structured ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE,
    // NEVER raw EPERM, and parkedPath remains 100% intact.
    const activeDir3 = writePluginTree(ws.pluginsDir, 'root-eperm-plug', {
      'plugin.json': { name: 'root-eperm-plug', displayName: 'Root EPERM', version: '1.0.0' },
      'assets/data.txt': 'v1',
    });
    const parkedDir3 = join(ws.dataDir, 'disabled-plugins', 'root-eperm-plug');
    assert.equal(
      toggleInstalledPlugin({ dir: 'root-eperm-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
      true,
    );

    const absActive3 = resolve(activeDir3);
    withPatchedFs(
      t,
      {
        lstatSync(orig, p, ...rest) {
          if (resolve(String(p)) === absActive3) {
            throw makeCodeError('EPERM', `EPERM: STATUS_DELETE_PENDING, lstat '${p}'`);
          }
          return orig(p, ...rest);
        },
      },
      () => {
        assert.throws(
          () => toggleInstalledPlugin({ dir: 'root-eperm-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
          (err) => {
            assert.equal(err?.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
            assert.equal(err?.restartRequired, true);
            assert.deepEqual(err?.lockedPaths, ['.']);
            assert.match(String(err?.message || ''), /^ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE:/);
            return true;
          },
          'lstatSync(activePath) throwing EPERM MUST degrade to structured ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE',
        );
      },
    );
    assert.equal(existsSync(join(parkedDir3, 'plugin.json')), true, 'parkedPath MUST remain intact');
  } finally {
    ws.cleanup();
  }
});

test('P1 copyIntoRemnant closed-loop with locked-removals.json: reuses identical file & unrecords it, throws ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE on diff or unreadable without raw EEXIST', (t) => {
  // Case A: Identical file in locked-removals.json -> safely reused, unrecorded so future sweep never deletes active file
  {
    const ws = makeTempWorkspace('agy-p1-locked-rem-reuse-');
    try {
      const payload = Buffer.from('IDENTICAL_LOCKED_BINARY_V1');
      const activeDir = writePluginTree(ws.pluginsDir, 'reuse-plug', {
        'plugin.json': { name: 'reuse-plug', displayName: 'Reuse Plug', version: '1.0.0' },
        'assets/model.bin': payload,
        'scripts/main.mjs': 'export const ok = 1;\n',
      });
      const parkedDir = join(ws.dataDir, 'disabled-plugins', 'reuse-plug');

      assert.equal(
        toggleInstalledPlugin({ dir: 'reuse-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
        true,
      );

      // Recreate original-name locked remnant in activeDir and register in locked-removals.json
      const lockedFile = join(activeDir, 'assets', 'model.bin');
      mkdirSync(dirname(lockedFile), { recursive: true });
      writeFileSync(lockedFile, payload);
      recordLockedRemoval(ws.dataDir, activeDir, lockedFile);

      const absActive = resolve(activeDir);
      const absAssets = resolve(join(activeDir, 'assets'));
      const absLocked = resolve(lockedFile);

      withPatchedFs(
        t,
        {
          renameSync(orig, oldPath, newPath) {
            const absOld = resolve(String(oldPath));
            if (absOld === absActive || absOld === absAssets || absOld === absLocked) {
              throw makeCodeError('EBUSY', `EBUSY: locked '${oldPath}'`);
            }
            return orig(oldPath, newPath);
          },
          unlinkSync(orig, p) {
            if (resolve(String(p)) === absLocked) {
              throw makeCodeError('EBUSY', `EBUSY: locked '${p}'`);
            }
            return orig(p);
          },
        },
        () => {
          const enableRes = toggleInstalledPlugin({
            dir: 'reuse-plug',
            enabled: true,
            configDir: ws.configDir,
            dataDir: ws.dataDir,
          });
          assert.equal(enableRes.ok, true);
          assert.equal(enableRes.enabled, true);
          assert.equal(existsSync(parkedDir), false);
          assert.equal(existsSync(join(activeDir, 'plugin.json')), true);
          assert.deepEqual(readFileSync(lockedFile), payload);
          assert.equal(readFileSync(join(activeDir, 'scripts', 'main.mjs'), 'utf8'), 'export const ok = 1;\n');
        },
      );

      // Reused file MUST be removed from locked-removals.json so subsequent sweepRetiredBinaries NEVER deletes it!
      assert.equal(existsSync(join(ws.dataDir, 'locked-removals.json')), false);
      const gc = sweepRetiredBinaries(ws.dataDir, { pluginsDir: ws.pluginsDir });
      assert.equal(gc.remaining, 0);
      assert.deepEqual(readFileSync(lockedFile), payload, 'Subsequent sweep MUST NOT delete reused active file');
    } finally {
      ws.cleanup();
    }
  }

  // Case B: Different content in locked-removals.json (e.g. parked updated to v2 while active holds locked v1)
  // -> throws ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE BEFORE writing any files (zero half-active plugin.json, never raw EEXIST)
  {
    const ws = makeTempWorkspace('agy-p1-locked-rem-diff-');
    try {
      const v1Payload = Buffer.from('LOCKED_BINARY_V1_OLD');
      const v2Payload = Buffer.from('UPDATED_BINARY_V2_NEW');
      const activeDir = writePluginTree(ws.pluginsDir, 'diff-plug', {
        'plugin.json': { name: 'diff-plug', displayName: 'Diff Plug', version: '1.0.0' },
        'assets/model.bin': v1Payload,
        'scripts/main.mjs': 'export const ok = 1;\n',
      });
      const parkedDir = join(ws.dataDir, 'disabled-plugins', 'diff-plug');

      assert.equal(
        toggleInstalledPlugin({ dir: 'diff-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
        true,
      );
      // Simulate parked plugin updated to v2 while active still holds locked v1 file
      writeFileSync(join(parkedDir, 'assets', 'model.bin'), v2Payload);
      const lockedFile = join(activeDir, 'assets', 'model.bin');
      mkdirSync(dirname(lockedFile), { recursive: true });
      writeFileSync(lockedFile, v1Payload);
      recordLockedRemoval(ws.dataDir, activeDir, lockedFile);

      const absActive = resolve(activeDir);
      const absAssets = resolve(join(activeDir, 'assets'));
      const absLocked = resolve(lockedFile);

      withPatchedFs(
        t,
        {
          renameSync(orig, oldPath, newPath) {
            const absOld = resolve(String(oldPath));
            if (absOld === absActive || absOld === absAssets || absOld === absLocked) {
              throw makeCodeError('EBUSY', `EBUSY: locked '${oldPath}'`);
            }
            return orig(oldPath, newPath);
          },
          unlinkSync(orig, p) {
            if (resolve(String(p)) === absLocked) {
              throw makeCodeError('EBUSY', `EBUSY: locked '${p}'`);
            }
            return orig(p);
          },
        },
        () => {
          assert.throws(
            () => toggleInstalledPlugin({ dir: 'diff-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
            (err) => {
              assert.equal(err?.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
              assert.equal(err?.restartRequired, true);
              assert.ok(Array.isArray(err?.lockedPaths) && err.lockedPaths.includes('assets/model.bin'));
              assert.notEqual(err?.code, 'EEXIST');
              return true;
            },
            'Different content in locked-removals.json MUST throw ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE, never raw EEXIST',
          );
        },
      );

      assert.equal(existsSync(join(activeDir, 'plugin.json')), false, 'Zero files may be written on pre-write abort');
      assert.equal(existsSync(join(activeDir, 'scripts', 'main.mjs')), false, 'Zero sibling files may be left behind');
      assert.deepEqual(readFileSync(join(parkedDir, 'assets', 'model.bin')), v2Payload, 'parkedPath MUST remain 100% intact');
      assert.equal(existsSync(join(ws.dataDir, 'locked-removals.json')), true, 'locked-removals.json MUST remain tracked for GC');
    } finally {
      ws.cleanup();
    }
  }

  // Case C: File in locked-removals.json cannot be opened for comparison (exclusive lock EBUSY)
  // -> throws ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE BEFORE writing any files
  {
    const ws = makeTempWorkspace('agy-p1-locked-rem-unreadable-');
    try {
      const payload = Buffer.from('LOCKED_EXCLUSIVE_PAYLOAD');
      const activeDir = writePluginTree(ws.pluginsDir, 'excl-rem-plug', {
        'plugin.json': { name: 'excl-rem-plug', displayName: 'Excl Rem Plug', version: '1.0.0' },
        'assets/model.bin': payload,
      });
      const parkedDir = join(ws.dataDir, 'disabled-plugins', 'excl-rem-plug');
      assert.equal(
        toggleInstalledPlugin({ dir: 'excl-rem-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
        true,
      );
      const lockedFile = join(activeDir, 'assets', 'model.bin');
      mkdirSync(dirname(lockedFile), { recursive: true });
      writeFileSync(lockedFile, payload);
      recordLockedRemoval(ws.dataDir, activeDir, lockedFile);

      const absActive = resolve(activeDir);
      const absAssets = resolve(join(activeDir, 'assets'));
      const absLocked = resolve(lockedFile);

      withPatchedFs(
        t,
        {
          renameSync(orig, oldPath, newPath) {
            const absOld = resolve(String(oldPath));
            if (absOld === absActive || absOld === absAssets || absOld === absLocked) {
              throw makeCodeError('EBUSY', `EBUSY: locked '${oldPath}'`);
            }
            return orig(oldPath, newPath);
          },
          unlinkSync(orig, p) {
            if (resolve(String(p)) === absLocked) {
              throw makeCodeError('EBUSY', `EBUSY: locked '${p}'`);
            }
            return orig(p);
          },
          openSync(orig, p, ...rest) {
            if (resolve(String(p)) === absLocked) {
              throw makeCodeError('EBUSY', `EBUSY: exclusive lock '${p}'`);
            }
            return orig(p, ...rest);
          },
        },
        () => {
          assert.throws(
            () => toggleInstalledPlugin({ dir: 'excl-rem-plug', enabled: true, configDir: ws.configDir, dataDir: ws.dataDir }),
            (err) => {
              assert.equal(err?.code, 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE');
              assert.equal(err?.restartRequired, true);
              assert.ok(Array.isArray(err?.lockedPaths) && err.lockedPaths.includes('assets/model.bin'));
              return true;
            },
          );
        },
      );
      assert.equal(existsSync(join(activeDir, 'plugin.json')), false);
      assert.equal(existsSync(join(parkedDir, 'plugin.json')), true);
    } finally {
      ws.cleanup();
    }
  }
});

test('P2 restoreCopy retries transient lock on parkedPath removal via staging trash to prevent dual plugin.json split-brain', (t) => {
  const ws = makeTempWorkspace('agy-p2-restore-parked-retry-');
  try {
    const activeDir = writePluginTree(ws.pluginsDir, 'retry-unpark-plug', {
      'plugin.json': { name: 'retry-unpark-plug', displayName: 'Retry Unpark', version: '1.0.0' },
      'notes.txt': 'ok',
    });
    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'retry-unpark-plug');
    assert.equal(
      toggleInstalledPlugin({ dir: 'retry-unpark-plug', enabled: false, configDir: ws.configDir, dataDir: ws.dataDir }).parkedByMarket,
      true,
    );

    // Leave empty activeDir whose rename is locked so enable takes restoreCopy(true) -> copyIntoRemnant -> tail parkedPath removal
    mkdirSync(activeDir, { recursive: true });
    const absActive = resolve(activeDir);
    const absParked = resolve(parkedDir);
    let parkedRenameAttempts = 0;

    withPatchedFs(
      t,
      {
        renameSync(orig, oldPath, newPath) {
          const absOld = resolve(String(oldPath));
          if (absOld === absActive) {
            throw makeCodeError('EBUSY', 'EBUSY: active CWD held');
          }
          if (absOld === absParked) {
            parkedRenameAttempts++;
            if (parkedRenameAttempts === 1) {
              throw makeCodeError('EBUSY', 'EBUSY: transient AV scan lock on parkedPath');
            }
          }
          return orig(oldPath, newPath);
        },
      },
      () => {
        const res = toggleInstalledPlugin({
          dir: 'retry-unpark-plug',
          enabled: true,
          configDir: ws.configDir,
          dataDir: ws.dataDir,
        });
        assert.equal(res.ok, true);
        assert.equal(res.enabled, true);
      },
    );

    assert.equal(parkedRenameAttempts, 2, 'Tail removal of parkedPath MUST retry transient EBUSY via withLockRetrySync + staging trash');
    assert.equal(existsSync(join(activeDir, 'plugin.json')), true);
    assert.equal(existsSync(parkedDir), false, 'parkedPath MUST be removed cleanly with zero dual plugin.json split-brain');
  } finally {
    ws.cleanup();
  }
});

test('P2 copyToVault uses activePath in non-symlink branch so ancestor path aliases still match retired-binaries.json', (t) => {
  const ws = makeTempWorkspace('agy-p2-copytovault-alias-');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const realConfigDir = join(ws.root, 'real-config');
    const realPluginsDir = join(realConfigDir, 'plugins');
    mkdirSync(realPluginsDir, { recursive: true });
    const aliasConfigDir = join(ws.root, 'alias-config');
    symlinkSync(realConfigDir, aliasConfigDir, linkType);

    const aliasActiveDir = writePluginTree(join(aliasConfigDir, 'plugins'), 'alias-plug', {
      'plugin.json': { name: 'alias-plug', displayName: 'Alias Plug', version: '1.0.0' },
      'bin/worker.exe.old.1765000000000': Buffer.from('RETIRED_OLD_BIN'),
      'assets/keep.txt': 'keep-me',
    });
    const retiredBinPath = join(aliasActiveDir, 'bin', 'worker.exe.old.1765000000000');
    const absRetiredBin = resolve(retiredBinPath);
    recordRetiredBinaries(ws.dataDir, [retiredBinPath]);

    withPatchedFs(
      t,
      {
        unlinkSync(orig, p) {
          if (resolve(String(p)) === absRetiredBin) {
            throw makeCodeError('EBUSY', `EBUSY: retired binary still locked '${p}'`);
          }
          return orig(p);
        },
      },
      () => {
        const res = toggleInstalledPlugin({
          dir: 'alias-plug',
          enabled: false,
          configDir: aliasConfigDir,
          dataDir: ws.dataDir,
          renameOverride() {
            throw makeCodeError('EBUSY', 'EBUSY: force copyToVault fallback');
          },
        });
        assert.equal(res.ok, true);
        assert.equal(res.parkedByMarket, true);
      },
    );

    const parkedDir = join(ws.dataDir, 'disabled-plugins', 'alias-plug');
    assert.equal(readFileSync(join(parkedDir, 'assets', 'keep.txt'), 'utf8'), 'keep-me');
    assert.equal(
      existsSync(join(parkedDir, 'bin', 'worker.exe.old.1765000000000')),
      false,
      'copyToVault MUST skip registered retired binary under ancestor alias',
    );
  } finally {
    ws.cleanup();
  }
});
