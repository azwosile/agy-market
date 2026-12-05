import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { installOrUpdateCatalogPlugin } from '../src/installer/index.mjs';
import { syncDirectoryLockSafe } from '../src/installer/sync-dir.mjs';
import { createDeterministicTarGz } from '../src/installer/tar-extract.mjs';

function makeTempEnv(prefix = 'agy-layout-conflict-diag-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const stagingDir = join(root, 'staging');
  const targetDir = join(root, 'target');
  const dataDir = join(root, 'data');
  mkdirSync(stagingDir, { recursive: true });
  mkdirSync(targetDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return {
    root,
    stagingDir,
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
    const st = statSync(full);
    if (st.isDirectory()) {
      Object.assign(out, snapshotTree(full, rel));
    } else if (st.isFile()) {
      out[rel] = readFileSync(full, 'utf8');
    }
  }
  return out;
}

test('single unmanaged local file conflict preserves compatible prefix, error code, structured fields and zero side effects', (t) => {
  const env = makeTempEnv();
  t.after(env.cleanup);

  writeTree(env.targetDir, {
    'plugin.json': '{"name":"demo","version":"1.0.0"}',
    'stale-managed.txt': 'should stay on abort',
    'user-prefs.json': '{"theme":"custom"}',
    'notes.md': 'local user draft',
  });
  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"demo","version":"2.0.0"}',
    'user-prefs.json': '{"theme":"default"}',
    'notes.md': 'incoming package notes',
    'brand-new.txt': 'new release file',
  });

  const before = snapshotTree(env.targetDir);
  let beforeWriteCalled = false;
  let writeCalled = false;

  let caught = null;
  try {
    syncDirectoryLockSafe({
      stagingBundleDir: env.stagingDir,
      targetPluginDir: env.targetDir,
      dataDir: env.dataDir,
      previousManagedFiles: ['plugin.json', 'stale-managed.txt', 'user-prefs.json'],
      preservePaths: ['user-prefs.json'],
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

  assert.ok(caught, 'Expected syncDirectoryLockSafe to throw on unmanaged local file conflict');
  assert.equal(caught.code, 'ERR_PLUGIN_LAYOUT_CONFLICT');
  assert.ok(
    caught.message.startsWith('ERR_PLUGIN_LAYOUT_CONFLICT: Cannot overwrite local file "notes.md"'),
    `Unexpected prefix: ${caught.message}`,
  );
  assert.match(caught.message, /ERR_PLUGIN_LAYOUT_CONFLICT.*notes\.md/);
  assert.deepEqual(caught.conflictingFiles, ['notes.md']);
  assert.equal(caught.conflictCount, 1);
  assert.doesNotMatch(caught.message, /unmanaged local files conflict:/);
  assert.doesNotMatch(caught.message, /\+\d+ more/);
  assert.match(caught.message, /\.agy-market-receipt\.json/);
  assert.match(caught.message, /review, back up, or remove/i);
  assert.match(caught.message, /retry or reinstall/i);
  assert.doesNotMatch(caught.message, /Release asset|Source Archive/i);
  assert.equal(beforeWriteCalled, false);
  assert.equal(writeCalled, false);
  assert.deepEqual(snapshotTree(env.targetDir), before);
});

test('multiple unmanaged repository conflicts are sorted, collected completely with Source Archive guidance and leave target untouched', (t) => {
  const env = makeTempEnv();
  t.after(env.cleanup);

  writeTree(env.targetDir, {
    'plugin.json': '{"name":"agy-market","version":"2.0.2"}',
    'src/index.mjs': 'managed v1',
    'retired-v1.mjs': 'stale managed file',
    'config/prefs.json': '{"custom":true}',
    'local-unrelated.txt': 'unrelated local file',
    'test/foo.test.mjs': 'local test file',
    'AGENTS.md': 'local agents doc',
    '.github/workflows/release.yml': 'local workflow v1',
  });
  writeTree(env.stagingDir, {
    'plugin.json': '{"name":"agy-market","version":"2.2.1"}',
    'src/index.mjs': 'managed v2',
    'config/prefs.json': '{"custom":false}',
    'test/foo.test.mjs': 'archive test file',
    'AGENTS.md': 'archive agents doc',
    '.github/workflows/release.yml': 'archive workflow v2',
    'src/new-feature.mjs': 'new runtime file',
  });

  const before = snapshotTree(env.targetDir);
  let beforeWriteCalled = false;
  let writeCalled = false;

  let caught = null;
  try {
    syncDirectoryLockSafe({
      stagingBundleDir: env.stagingDir,
      targetPluginDir: env.targetDir,
      dataDir: env.dataDir,
      previousManagedFiles: ['plugin.json', 'src/index.mjs', 'retired-v1.mjs', 'config/prefs.json'],
      preservePaths: ['config/prefs.json'],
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

  assert.ok(caught, 'Expected syncDirectoryLockSafe to throw');
  assert.equal(caught.code, 'ERR_PLUGIN_LAYOUT_CONFLICT');
  assert.deepEqual(caught.conflictingFiles, [
    '.github/workflows/release.yml',
    'AGENTS.md',
    'test/foo.test.mjs',
  ]);
  assert.equal(caught.conflictCount, 3);
  assert.ok(
    caught.message.startsWith('ERR_PLUGIN_LAYOUT_CONFLICT: Cannot overwrite local file ".github/workflows/release.yml"'),
    `Unexpected prefix: ${caught.message}`,
  );
  assert.match(
    caught.message,
    /3 unmanaged local files conflict: "\.github\/workflows\/release\.yml", "AGENTS\.md", "test\/foo\.test\.mjs"/,
  );
  assert.doesNotMatch(caught.message, /\+\d+ more/);
  assert.match(caught.message, /Source Archive/i);
  assert.match(caught.message, /Release asset/i);
  assert.match(caught.message, /mirror|proxy/i);
  assert.match(caught.message, /\.agy-market-receipt\.json/);
  // Ensure no foreign ERR_* code appears in message (would hijack UI localizeApiError)
  const embeddedCodes = caught.message.match(/\b(?:ERR_[A-Z0-9_]+|INTEGRITY_SHA256_MISMATCH)\b/g) || [];
  assert.deepEqual(embeddedCodes, ['ERR_PLUGIN_LAYOUT_CONFLICT']);

  assert.equal(beforeWriteCalled, false);
  assert.equal(writeCalled, false);
  assert.deepEqual(snapshotTree(env.targetDir), before);
});

test('more than 10 unmanaged conflicts inline first 10 paths with +N more while exposing full list on err.conflictingFiles', (t) => {
  const env = makeTempEnv();
  t.after(env.cleanup);

  const conflictPaths = [
    '.github/workflows/release.yml',
    '.gitignore',
    'AGENTS.md',
    'docs/01-intro.md',
    'docs/02-guide.md',
    'docs/03-faq.md',
    'site/01-index.html',
    'site/02-style.css',
    'test/01-a.test.mjs',
    'test/02-b.test.mjs',
    'test/03-c.test.mjs',
    'test/04-d.test.mjs',
    'test/05-e.test.mjs',
    'test/06-f.test.mjs',
  ];
  const expectedSorted = [...conflictPaths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const targetFiles = { 'plugin.json': '{"name":"demo","version":"1.0.0"}' };
  const stagingFiles = { 'plugin.json': '{"name":"demo","version":"2.0.0"}' };
  for (const rel of [...conflictPaths].reverse()) {
    targetFiles[rel] = `local:${rel}`;
    stagingFiles[rel] = `incoming:${rel}`;
  }

  writeTree(env.targetDir, targetFiles);
  writeTree(env.stagingDir, stagingFiles);

  const before = snapshotTree(env.targetDir);
  let beforeWriteCalled = false;

  let caught = null;
  try {
    syncDirectoryLockSafe({
      stagingBundleDir: env.stagingDir,
      targetPluginDir: env.targetDir,
      dataDir: env.dataDir,
      previousManagedFiles: ['plugin.json'],
      beforeWrite() {
        beforeWriteCalled = true;
      },
    });
  } catch (err) {
    caught = err;
  }

  assert.ok(caught, 'Expected syncDirectoryLockSafe to throw');
  assert.equal(caught.code, 'ERR_PLUGIN_LAYOUT_CONFLICT');
  assert.equal(caught.conflictCount, 14);
  assert.deepEqual(caught.conflictingFiles, expectedSorted);
  assert.ok(
    caught.message.startsWith(`ERR_PLUGIN_LAYOUT_CONFLICT: Cannot overwrite local file "${expectedSorted[0]}"`),
    `Unexpected prefix: ${caught.message}`,
  );
  assert.match(caught.message, /14 unmanaged local files conflict:/);
  assert.match(caught.message, /\+4 more\)/);
  for (const shown of expectedSorted.slice(0, 10)) {
    assert.ok(caught.message.includes(`"${shown}"`), `Expected "${shown}" in message`);
  }
  for (const omitted of expectedSorted.slice(10)) {
    assert.ok(!caught.message.includes(`"${omitted}"`), `Did not expect truncated path "${omitted}" in message`);
  }
  assert.match(caught.message, /Source Archive/i);
  assert.equal(beforeWriteCalled, false);
  assert.deepEqual(snapshotTree(env.targetDir), before);
});

test('boundary check: exactly 10 unmanaged conflicts omit +N more while 11 conflicts report +1 more', (t) => {
  for (const total of [10, 11]) {
    const env = makeTempEnv(`agy-layout-conflict-n${total}-`);
    t.after(env.cleanup);

    const targetFiles = { 'plugin.json': '{"name":"demo","version":"1.0.0"}' };
    const stagingFiles = { 'plugin.json': '{"name":"demo","version":"2.0.0"}' };
    for (let i = 1; i <= total; i++) {
      const name = `extra-${String(i).padStart(2, '0')}.txt`;
      targetFiles[name] = `local-${i}`;
      stagingFiles[name] = `incoming-${i}`;
    }
    writeTree(env.targetDir, targetFiles);
    writeTree(env.stagingDir, stagingFiles);

    let caught = null;
    try {
      syncDirectoryLockSafe({
        stagingBundleDir: env.stagingDir,
        targetPluginDir: env.targetDir,
        dataDir: env.dataDir,
        previousManagedFiles: ['plugin.json'],
      });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught);
    assert.equal(caught.code, 'ERR_PLUGIN_LAYOUT_CONFLICT');
    assert.equal(caught.conflictCount, total);
    assert.equal(caught.conflictingFiles.length, total);
    if (total === 10) {
      assert.doesNotMatch(caught.message, /\+\d+ more/);
      assert.ok(caught.message.includes('"extra-10.txt"'));
    } else {
      assert.match(caught.message, /\+1 more\)/);
      assert.ok(caught.message.includes('"extra-10.txt"'));
      assert.ok(!caught.message.includes('"extra-11.txt"'));
    }
  }
});

test('other ERR_PLUGIN_LAYOUT_CONFLICT branches (directory/file type and preserved directory conflicts) remain intact', (t) => {
  // 1. Incoming regular file colliding with a directory containing an unmanaged local file
  {
    const env = makeTempEnv('agy-layout-dir-conflict-');
    t.after(env.cleanup);
    writeTree(env.targetDir, {
      'plugin.json': '{"name":"demo","version":"1.0.0"}',
      'entry/unmanaged.txt': 'keep me',
    });
    writeTree(env.stagingDir, {
      'plugin.json': '{"name":"demo","version":"2.0.0"}',
      entry: 'now a regular file',
    });
    const before = snapshotTree(env.targetDir);
    let beforeWriteCalled = false;

    assert.throws(
      () =>
        syncDirectoryLockSafe({
          stagingBundleDir: env.stagingDir,
          targetPluginDir: env.targetDir,
          dataDir: env.dataDir,
          previousManagedFiles: ['plugin.json'],
          beforeWrite() {
            beforeWriteCalled = true;
          },
        }),
      (err) => {
        assert.equal(err.code, 'ERR_PLUGIN_LAYOUT_CONFLICT');
        assert.match(err.message, /ERR_PLUGIN_LAYOUT_CONFLICT: Cannot replace local path "entry\/unmanaged\.txt"/);
        return true;
      },
    );
    assert.equal(beforeWriteCalled, false);
    assert.deepEqual(snapshotTree(env.targetDir), before);
  }

  // 2. Incoming regular file colliding with a preserved directory
  {
    const env = makeTempEnv('agy-layout-preserved-dir-');
    t.after(env.cleanup);
    writeTree(env.targetDir, {
      'plugin.json': '{"name":"demo","version":"1.0.0"}',
      'user-data/prefs.json': '{"a":1}',
    });
    writeTree(env.stagingDir, {
      'plugin.json': '{"name":"demo","version":"2.0.0"}',
      'user-data': 'file replacing dir',
    });
    const before = snapshotTree(env.targetDir);
    let beforeWriteCalled = false;

    assert.throws(
      () =>
        syncDirectoryLockSafe({
          stagingBundleDir: env.stagingDir,
          targetPluginDir: env.targetDir,
          dataDir: env.dataDir,
          previousManagedFiles: ['plugin.json', 'user-data/prefs.json'],
          preservePaths: ['user-data'],
          beforeWrite() {
            beforeWriteCalled = true;
          },
        }),
      (err) => {
        assert.equal(err.code, 'ERR_PLUGIN_LAYOUT_CONFLICT');
        assert.match(err.message, /ERR_PLUGIN_LAYOUT_CONFLICT: Preserved directory "user-data"/);
        return true;
      },
    );
    assert.equal(beforeWriteCalled, false);
    assert.deepEqual(snapshotTree(env.targetDir), before);
  }
});

test('end-to-end installOrUpdateCatalogPlugin preserves structured ERR_PLUGIN_LAYOUT_CONFLICT fields and leaves installation untouched', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-layout-conflict-e2e-'));
  const configDir = join(root, 'config');
  const pluginsDir = join(configDir, 'plugins');
  const dataDir = join(root, 'sidecar_data');
  const artifactsDir = join(root, 'artifacts');
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const makeRelease = (version, files) => {
    const url = 'https://github.com/example/demo-plugin';
    const archive = createDeterministicTarGz({
      'plugin.json': JSON.stringify({ name: 'demo-plugin', version, repository: url }),
      ...files,
    });
    const tarPath = join(artifactsDir, `demo-plugin-${version}.tgz`);
    writeFileSync(tarPath, archive);
    return {
      id: 'example__demo-plugin',
      canonicalName: 'demo-plugin',
      version,
      repository: { url, pluginRoot: '.' },
      distribution: {
        tarballUrl: pathToFileURL(tarPath).href,
        sha256: createHash('sha256').update(archive).digest('hex'),
      },
    };
  };

  await installOrUpdateCatalogPlugin({
    configDir,
    dataDir,
    plugin: makeRelease('1.0.0', { 'src/main.mjs': 'v1 runtime' }),
  });

  const installedDir = join(pluginsDir, 'demo-plugin');
  writeTree(installedDir, {
    '.github/workflows/release.yml': 'old local workflow',
    'AGENTS.md': 'old local agents',
    'test/foo.test.mjs': 'old local test',
  });
  const before = snapshotTree(installedDir);

  let caught = null;
  try {
    await installOrUpdateCatalogPlugin({
      configDir,
      dataDir,
      plugin: makeRelease('2.0.0', {
        'src/main.mjs': 'v2 runtime',
        '.github/workflows/release.yml': 'archive workflow',
        'AGENTS.md': 'archive agents',
        'test/foo.test.mjs': 'archive test',
      }),
    });
  } catch (err) {
    caught = err;
  }

  assert.ok(caught, 'Expected catalog update to reject on unmanaged local file conflicts');
  assert.equal(caught.code, 'ERR_PLUGIN_LAYOUT_CONFLICT');
  assert.deepEqual(caught.conflictingFiles, [
    '.github/workflows/release.yml',
    'AGENTS.md',
    'test/foo.test.mjs',
  ]);
  assert.equal(caught.conflictCount, 3);
  assert.ok(
    caught.message.startsWith('ERR_PLUGIN_LAYOUT_CONFLICT: Cannot overwrite local file ".github/workflows/release.yml"'),
    `Unexpected prefix: ${caught.message}`,
  );
  assert.match(caught.message, /3 unmanaged local files conflict:/);
  assert.match(caught.message, /Source Archive/i);
  assert.equal(existsSync(join(dataDir, 'pending-journal.json')), false);
  assert.deepEqual(snapshotTree(installedDir), before);
});
