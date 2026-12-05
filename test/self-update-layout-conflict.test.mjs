import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  inspectGithubPluginUrl,
  parseGithubPluginUrl,
  resolveAndStageGithubUpdate,
  resolveGithubArchiveCandidates,
  resolveSourceArchiveStripEntries,
  sanitizeReleaseAssetName,
} from '../src/installer/github-url.mjs';
import { stripStagedTopLevelEntries } from '../src/installer/index.mjs';
import { createDeterministicTarGz, encodePaxRecord } from '../src/installer/tar-extract.mjs';
import { createMarketSidecarServer } from '../src/sidecar/server.mjs';
import { getGithubCacheDir, writeRateLimitState } from '../src/updates/index.mjs';

const SHA_1 = '1111111111111111111111111111111111111111';
const SHA_2 = '2222222222222222222222222222222222222222';

function makeTempWorkspace(prefix = 'agy-self-upd-layout-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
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

function writeTarOctal(buf, strVal, offset, length) {
  const oct = strVal.padStart(length - 1, '0');
  buf.write(oct, offset, length - 1, 'ascii');
  buf[offset + length - 1] = 0;
}

function makeUstarHeader(name, size, typeFlagChar = '0') {
  const h = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(name, 'utf8');
  if (nameBuf.length > 100) {
    const slash = name.lastIndexOf('/');
    const prefix = slash > 0 ? name.slice(0, slash) : '';
    const base = slash > 0 ? name.slice(slash + 1) : name;
    Buffer.from(base, 'utf8').copy(h, 0, 0, Math.min(100, Buffer.byteLength(base, 'utf8')));
    Buffer.from(prefix, 'utf8').copy(h, 345, 0, Math.min(155, Buffer.byteLength(prefix, 'utf8')));
  } else {
    nameBuf.copy(h, 0);
  }
  writeTarOctal(h, (0o644).toString(8), 100, 8);
  writeTarOctal(h, '0', 108, 8);
  writeTarOctal(h, '0', 116, 8);
  writeTarOctal(h, size.toString(8), 124, 12);
  writeTarOctal(h, (1700000000).toString(8), 136, 12);
  h.fill(0x20, 148, 156);
  h[156] = typeFlagChar.charCodeAt(0);
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  h[154] = 0;
  h[155] = 0x20;
  return h;
}

function padTarBlock(buf) {
  const rem = buf.length % 512;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(512 - rem, 0)]);
}

function buildArchiveTarGz(filesObj, { topDir = '', commitSha = '' } = {}) {
  const chunks = [];
  if (commitSha) {
    const paxPayload = encodePaxRecord('comment', commitSha);
    chunks.push(makeUstarHeader('pax_global_header', paxPayload.length, 'g'));
    chunks.push(padTarBlock(paxPayload));
  }
  const prefix = topDir ? `${topDir.replace(/\/+$/, '')}/` : '';
  for (const [rel, val] of Object.entries(filesObj)) {
    const entryName = `${prefix}${rel}`;
    const payload = Buffer.isBuffer(val) ? val : Buffer.from(String(val), 'utf8');
    if (Buffer.byteLength(entryName, 'utf8') > 95 || /[^\x20-\x7e]/.test(entryName)) {
      const pax = encodePaxRecord('path', entryName);
      chunks.push(makeUstarHeader('PaxHeaders.0/entry', pax.length, 'x'));
      chunks.push(padTarBlock(pax));
    }
    chunks.push(makeUstarHeader(entryName, payload.length, '0'));
    chunks.push(padTarBlock(payload));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks), { level: 6, mtime: 0 });
}

function binaryResponse(buf, status = 200) {
  return new Response(buf, {
    status,
    headers: { 'content-type': 'application/gzip' },
  });
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function writeFilesTree(baseDir, filesObj) {
  for (const [rel, content] of Object.entries(filesObj)) {
    const full = join(baseDir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
}

// ============================================================================
// (a) Zero-API direct releaseAsset construction during GitHub API cooldown
// ============================================================================
test('(a) API cooldown still constructs and prioritizes zero-API releases/download/<tag>/<releaseAsset> (direct & mirrored)', async (t) => {
  const ws = makeTempWorkspace('agy-cooldown-asset-');
  t.after(ws.cleanup);

  const nowMs = Date.now();
  writeRateLimitState(getGithubCacheDir(ws.dataDir), {
    resetAtMs: nowMs + 10 * 60 * 1000,
    authenticated: false,
    nowMs,
  });

  const apiCalls = [];
  const failOnApiFetch = async (url, init = {}) => {
    const s = String(url);
    if (s.startsWith('https://api.github.com/')) {
      apiCalls.push(s);
      throw new Error(`Unexpected GitHub API call during cooldown: ${s}`);
    }
    if (s === 'https://github.com/azwosile/agy-market/releases/latest' && init?.method === 'HEAD') {
      return new Response('', {
        status: 302,
        headers: { location: 'https://github.com/azwosile/agy-market/releases/tag/v2.2.1' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  // 1. Direct release-tag URL during cooldown -> zero API calls, releaseAsset FIRST
  const parsedTag = parseGithubPluginUrl('https://github.com/azwosile/agy-market/releases/tag/v2.2.1');
  const resTag = await resolveGithubArchiveCandidates(parsedTag, {
    dataDir: ws.dataDir,
    fetchImpl: failOnApiFetch,
    nowMs,
    releaseAsset: 'agy-market.tar.gz',
  });
  assert.equal(apiCalls.length, 0);
  assert.equal(resTag.meta.rateLimitedFallback, true);
  const tagCandidates = resTag.attempts[0].candidates;
  assert.equal(
    tagCandidates[0].url,
    'https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz',
  );
  assert.equal(tagCandidates[0].channel, 'release-asset');
  assert.match(tagCandidates[1].url, /\/archive\/refs\/tags\/v2\.2\.1\.tar\.gz$/);

  // 2. With mirror prefix configured -> mirrored releaseAsset FIRST (sendAuth=false), direct release-asset SECOND
  const resMirrored = await resolveGithubArchiveCandidates(parsedTag, {
    dataDir: ws.dataDir,
    prefs: { githubReleaseMirrorPrefix: 'https://mirror.example', githubToken: '' },
    fetchImpl: failOnApiFetch,
    nowMs,
    releaseAsset: 'agy-market.tar.gz',
  });
  assert.equal(apiCalls.length, 0);
  const mirCandidates = resMirrored.attempts[0].candidates;
  assert.equal(
    mirCandidates[0].url,
    'https://mirror.example/https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz',
  );
  assert.equal(mirCandidates[0].channel, 'github-mirror');
  assert.equal(mirCandidates[0].sendAuth, false);
  assert.equal(
    mirCandidates[0].canonicalUrl,
    'https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz',
  );
  assert.equal(
    mirCandidates[1].url,
    'https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz',
  );
  assert.equal(mirCandidates[1].channel, 'release-asset');

  // 3. Repo root URL during cooldown (HEAD /releases/latest redirect) -> zero API calls, releaseAsset FIRST
  const parsedRepo = parseGithubPluginUrl('https://github.com/azwosile/agy-market');
  const resRepo = await resolveGithubArchiveCandidates(parsedRepo, {
    dataDir: ws.dataDir,
    fetchImpl: failOnApiFetch,
    nowMs,
    releaseAsset: 'agy-market.tar.gz',
  });
  assert.equal(apiCalls.length, 0);
  assert.equal(resRepo.meta.gitTag, 'v2.2.1');
  assert.equal(
    resRepo.attempts[0].candidates[0].url,
    'https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz',
  );
  assert.equal(resRepo.attempts[0].candidates[0].channel, 'release-asset');
});

test('(a2) resolveAndStageGithubUpdate respects releaseAsset priority (caller > installed agy-market.json > isSelf fallback) during API cooldown', async (t) => {
  const ws = makeTempWorkspace('agy-asset-priority-');
  t.after(ws.cleanup);

  const nowMs = Date.now();
  writeRateLimitState(getGithubCacheDir(ws.dataDir), {
    resetAtMs: nowMs + 10 * 60 * 1000,
    authenticated: false,
    nowMs,
  });

  // 1. Installed agy-market.json declares `widget-slim.tar.gz`
  const widgetDir = join(ws.pluginsDir, 'widget');
  writeFilesTree(widgetDir, {
    'plugin.json': JSON.stringify({
      name: 'widget',
      version: '1.0.0',
      repository: 'https://github.com/acme/widget',
    }),
    'agy-market.json': JSON.stringify({
      schemaVersion: 1,
      releaseAsset: 'widget-slim.tar.gz',
    }),
    '.agy-market-receipt.json': JSON.stringify({
      schemaVersion: 1,
      id: 'acme__widget',
      track: 'github-url',
      repositoryUrl: 'https://github.com/acme/widget',
      pluginRoot: '.',
      installedVersion: '1.0.0',
      gitTag: 'v1.0.0',
      managedFiles: ['agy-market.json', 'plugin.json'],
    }),
  });

  const widgetV2Tar = createDeterministicTarGz({
    'plugin.json': JSON.stringify({ name: 'widget', version: '2.0.0', repository: 'https://github.com/acme/widget' }),
    'agy-market.json': JSON.stringify({ schemaVersion: 1, releaseAsset: 'widget-slim.tar.gz' }),
  });
  const widgetV3Tar = createDeterministicTarGz({
    'plugin.json': JSON.stringify({ name: 'widget', version: '3.0.0', repository: 'https://github.com/acme/widget' }),
    'agy-market.json': JSON.stringify({ schemaVersion: 1, releaseAsset: 'widget-slim.tar.gz' }),
  });
  const selfV221Tar = createDeterministicTarGz({
    'plugin.json': JSON.stringify({
      name: 'agy-market',
      version: '2.2.1',
      repository: 'https://github.com/azwosile/agy-market',
    }),
  });

  const requestedUrls = [];
  const mockFetch = async (url) => {
    const s = String(url);
    requestedUrls.push(s);
    if (s.startsWith('https://api.github.com/')) {
      throw new Error(`GitHub API must NOT be called during cooldown: ${s}`);
    }
    if (s === 'https://github.com/acme/widget/releases/download/v2.0.0/widget-slim.tar.gz') {
      return binaryResponse(widgetV2Tar);
    }
    if (s === 'https://github.com/acme/widget/releases/download/v3.0.0/widget-override.tar.gz') {
      return binaryResponse(widgetV3Tar);
    }
    if (s === 'https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz') {
      return binaryResponse(selfV221Tar);
    }
    return new Response('Not Found', { status: 404 });
  };

  // Installed agy-market.json wins when caller omits releaseAsset
  const resFromCompanion = await resolveAndStageGithubUpdate({
    loc: {
      dir: 'widget',
      name: 'widget',
      path: widgetDir,
      scope: 'global',
      version: '1.0.0',
      repositoryUrl: 'https://github.com/acme/widget',
      receipt: JSON.parse(readFileSync(join(widgetDir, '.agy-market-receipt.json'), 'utf8')),
    },
    updateHint: { targetRef: 'v2.0.0', updateKind: 'semver' },
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    fetchImpl: mockFetch,
    nowMs,
  });
  assert.equal(resFromCompanion.ok, true);
  assert.equal(resFromCompanion.version, '2.0.0');
  assert.equal(
    requestedUrls.includes('https://github.com/acme/widget/releases/download/v2.0.0/widget-slim.tar.gz'),
    true,
  );
  assert.equal(
    requestedUrls.some((u) => u.includes('/archive/')),
    false,
    'Should hit zero-API direct releaseAsset without falling back to Source Archive',
  );

  // Explicit caller releaseAsset takes precedence over installed agy-market.json
  requestedUrls.length = 0;
  const resExplicit = await resolveAndStageGithubUpdate({
    loc: {
      dir: 'widget',
      name: 'widget',
      path: widgetDir,
      scope: 'global',
      version: '2.0.0',
      repositoryUrl: 'https://github.com/acme/widget',
      receipt: JSON.parse(readFileSync(join(widgetDir, '.agy-market-receipt.json'), 'utf8')),
    },
    updateHint: { targetRef: 'v3.0.0', updateKind: 'semver' },
    releaseAsset: 'widget-override.tar.gz',
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    fetchImpl: mockFetch,
    nowMs,
  });
  assert.equal(resExplicit.ok, true);
  assert.equal(resExplicit.version, '3.0.0');
  assert.equal(
    requestedUrls.includes('https://github.com/acme/widget/releases/download/v3.0.0/widget-override.tar.gz'),
    true,
  );

  // Legacy isSelf installation without agy-market.json falls back to 'agy-market.tar.gz'
  const selfDir = join(ws.pluginsDir, 'agy-market');
  writeFilesTree(selfDir, {
    'plugin.json': JSON.stringify({
      name: 'agy-market',
      version: '2.0.2',
      repository: 'https://github.com/azwosile/agy-market',
    }),
    '.agy-market-receipt.json': JSON.stringify({
      schemaVersion: 1,
      id: 'azwosile__agy-market',
      track: 'verified',
      repositoryUrl: 'https://github.com/azwosile/agy-market',
      pluginRoot: '.',
      installedVersion: '2.0.2',
      gitTag: 'v2.0.2',
      managedFiles: ['plugin.json'],
    }),
  });
  requestedUrls.length = 0;
  const resSelf = await resolveAndStageGithubUpdate({
    loc: {
      dir: 'agy-market',
      name: 'agy-market',
      path: selfDir,
      scope: 'global',
      version: '2.0.2',
      repositoryUrl: 'https://github.com/azwosile/agy-market',
      receipt: JSON.parse(readFileSync(join(selfDir, '.agy-market-receipt.json'), 'utf8')),
    },
    updateHint: { targetRef: 'v2.2.1', updateKind: 'semver' },
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    fetchImpl: mockFetch,
    nowMs,
  });
  assert.equal(resSelf.ok, true);
  assert.equal(resSelf.version, '2.2.1');
  assert.equal(
    requestedUrls.includes('https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz'),
    true,
  );
  assert.equal(requestedUrls.some((u) => u.startsWith('https://api.github.com/')), false);
});

// ============================================================================
// (b) Source Archive fallback strips .github/ (and dev files for isSelf)
//     while keeping existing unmanaged local files intact on disk
// ============================================================================
test('(b1) releaseAsset plugin falling back on ECONNRESET / 503 strips .github/ from Source Archive and leaves local unmanaged .github/workflows/release.yml untouched', async (t) => {
  for (const failureMode of ['ECONNRESET', 'HTTP_503']) {
    const ws = makeTempWorkspace(`agy-fallback-plugin-${failureMode}-`);
    t.after(ws.cleanup);

    const pluginDir = join(ws.pluginsDir, 'slim-plug');
    const localUnmanagedWorkflow = '# LOCAL UNMANAGED WORKFLOW - MUST REMAIN INTACT\nname: local-custom\n';
    writeFilesTree(pluginDir, {
      'plugin.json': JSON.stringify({
        name: 'slim-plug',
        version: '1.0.0',
        repository: 'https://github.com/acme/slim-plug',
      }),
      'agy-market.json': JSON.stringify({
        schemaVersion: 1,
        releaseAsset: 'slim-plug.tar.gz',
      }),
      'src/main.mjs': 'export const version = "1.0.0";\n',
      '.github/workflows/release.yml': localUnmanagedWorkflow,
      '.agy-market-receipt.json': JSON.stringify({
        schemaVersion: 1,
        id: 'acme__slim-plug',
        track: 'github-url',
        repositoryUrl: 'https://github.com/acme/slim-plug',
        pluginRoot: '.',
        installedVersion: '1.0.0',
        gitTag: 'v1.0.0',
        managedFiles: ['agy-market.json', 'plugin.json', 'src/main.mjs'],
      }),
    });

    const sourceArchiveV2 = buildArchiveTarGz(
      {
        'plugin.json': JSON.stringify({
          name: 'slim-plug',
          version: '2.0.0',
          repository: 'https://github.com/acme/slim-plug',
        }),
        'agy-market.json': JSON.stringify({
          schemaVersion: 1,
          releaseAsset: 'slim-plug.tar.gz',
        }),
        'src/main.mjs': 'export const version = "2.0.0";\n',
        'docs/guide.md': '# Guide v2\n',
        '.github/workflows/release.yml': '# UPSTREAM CI WORKFLOW v2 - MUST BE STRIPPED\n',
      },
      { topDir: 'slim-plug-2.0.0', commitSha: SHA_1 },
    );

    const seen = [];
    const mockFetch = async (url) => {
      const s = String(url);
      seen.push(s);
      if (s === 'https://api.github.com/repos/acme/slim-plug/releases/tags/v2.0.0') {
        return jsonResponse({
          tag_name: 'v2.0.0',
          assets: [
            {
              name: 'slim-plug.tar.gz',
              browser_download_url: 'https://github.com/acme/slim-plug/releases/download/v2.0.0/slim-plug.tar.gz',
            },
          ],
        });
      }
      if (s === 'https://github.com/acme/slim-plug/releases/download/v2.0.0/slim-plug.tar.gz') {
        if (failureMode === 'ECONNRESET') {
          throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
        }
        return new Response('Service Unavailable', { status: 503 });
      }
      if (s === 'https://github.com/acme/slim-plug/archive/refs/tags/v2.0.0.tar.gz') {
        return binaryResponse(sourceArchiveV2);
      }
      return new Response('Not Found', { status: 404 });
    };

    const result = await resolveAndStageGithubUpdate({
      loc: {
        dir: 'slim-plug',
        name: 'slim-plug',
        path: pluginDir,
        scope: 'global',
        version: '1.0.0',
        repositoryUrl: 'https://github.com/acme/slim-plug',
        receipt: JSON.parse(readFileSync(join(pluginDir, '.agy-market-receipt.json'), 'utf8')),
      },
      updateHint: { targetRef: 'v2.0.0', updateKind: 'semver' },
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      fetchImpl: mockFetch,
    });

    assert.equal(result.ok, true, `${failureMode}: update should succeed on Source Archive fallback`);
    assert.equal(result.status, 'INSTALLED');
    assert.equal(result.version, '2.0.0');
    assert.equal(
      seen.includes('https://github.com/acme/slim-plug/releases/download/v2.0.0/slim-plug.tar.gz'),
      true,
      'Must attempt release asset before falling back',
    );
    assert.equal(
      seen.includes('https://github.com/acme/slim-plug/archive/refs/tags/v2.0.0.tar.gz'),
      true,
      'Must fall back to Source Archive after release-asset failure',
    );

    // Runtime files updated
    assert.equal(JSON.parse(readFileSync(join(pluginDir, 'plugin.json'), 'utf8')).version, '2.0.0');
    assert.equal(readFileSync(join(pluginDir, 'src/main.mjs'), 'utf8'), 'export const version = "2.0.0";\n');
    // Non-self plugin only strips `.github/`, keeping `docs/`
    assert.equal(readFileSync(join(pluginDir, 'docs/guide.md'), 'utf8'), '# Guide v2\n');

    // Pre-existing unmanaged `.github/workflows/release.yml` MUST NOT be overwritten or deleted
    const workflowPath = join(pluginDir, '.github', 'workflows', 'release.yml');
    assert.equal(existsSync(workflowPath), true, 'Existing unmanaged workflow file must NOT be deleted');
    assert.equal(
      readFileSync(workflowPath, 'utf8'),
      localUnmanagedWorkflow,
      'Existing unmanaged workflow file must NOT be overwritten',
    );

    const updatedReceipt = JSON.parse(readFileSync(join(pluginDir, '.agy-market-receipt.json'), 'utf8'));
    assert.equal(
      updatedReceipt.managedFiles.some((f) => f.startsWith('.github/')),
      false,
      'Stripped .github/ files must not enter receipt.managedFiles',
    );
  }
});

test('(b2) POST /api/self-update falling back on ECONNRESET to unstripped legacy Source Archive strips dev files and preserves all unmanaged local files', async (t) => {
  const ws = makeTempWorkspace('agy-self-fallback-');
  const selfDir = join(ws.pluginsDir, 'agy-market');

  const legacyUnmanaged = {
    '.github/workflows/release.yml': '# LEGACY LOCAL RELEASE YML v1.7\n',
    '.gitignore': '# LEGACY LOCAL GITIGNORE\n',
    '.gitattributes': '# LEGACY LOCAL GITATTRIBUTES\n',
    'AGENTS.md': '# LEGACY LOCAL AGENTS\n',
    'docs/legacy.md': '# LEGACY LOCAL DOCS\n',
    'site/index.html': '<!-- LEGACY LOCAL SITE -->\n',
    'test/legacy.test.mjs': '// LEGACY LOCAL TEST\n',
    'dist/agy-market.tar.gz': 'LEGACY LOCAL DIST BYTES',
  };

  writeFilesTree(selfDir, {
    'plugin.json': JSON.stringify({
      name: 'agy-market',
      displayName: 'AGY Market',
      version: '2.0.2',
      repository: 'https://github.com/azwosile/agy-market',
    }),
    'agy-market.json': JSON.stringify({
      schemaVersion: 1,
      releaseAsset: 'agy-market.tar.gz',
    }),
    'src/index.mjs': 'export const SELF_VER = "2.0.2";\n',
    '.agy-market-receipt.json': JSON.stringify({
      schemaVersion: 1,
      id: 'azwosile__agy-market',
      track: 'verified',
      repositoryUrl: 'https://github.com/azwosile/agy-market',
      pluginRoot: '.',
      installedVersion: '2.0.2',
      gitTag: 'v2.0.2',
      managedFiles: ['agy-market.json', 'plugin.json', 'src/index.mjs'],
    }),
    ...legacyUnmanaged,
  });

  // Historical unstripped Source Archive containing BOTH runtime files AND all 8 non-runtime repo entries
  const unstrippedSourceTar = buildArchiveTarGz(
    {
      'plugin.json': JSON.stringify({
        name: 'agy-market',
        displayName: 'AGY Market',
        version: '2.2.1',
        repository: 'https://github.com/azwosile/agy-market',
      }),
      'agy-market.json': JSON.stringify({
        schemaVersion: 1,
        releaseAsset: 'agy-market.tar.gz',
      }),
      'src/index.mjs': 'export const SELF_VER = "2.2.1";\n',
      '.github/workflows/release.yml': '# UPSTREAM RELEASE YML v2.2.1\n',
      '.gitignore': '# UPSTREAM GITIGNORE v2.2.1\n',
      '.gitattributes': '# UPSTREAM GITATTRIBUTES v2.2.1\n',
      'AGENTS.md': '# UPSTREAM AGENTS v2.2.1\n',
      'docs/legacy.md': '# UPSTREAM DOCS v2.2.1\n',
      'docs/new-doc.md': '# UPSTREAM NEW DOC\n',
      'site/index.html': '<!-- UPSTREAM SITE v2.2.1 -->\n',
      'test/legacy.test.mjs': '// UPSTREAM TEST v2.2.1\n',
      'dist/agy-market.tar.gz': 'UPSTREAM DIST BYTES',
    },
    { topDir: 'agy-market-2.2.1', commitSha: SHA_2 },
  );

  // Put API in cooldown as well to verify combined cooldown + ECONNRESET fallback resilience!
  const nowMs = Date.now();
  writeRateLimitState(getGithubCacheDir(ws.dataDir), {
    resetAtMs: nowMs + 10 * 60 * 1000,
    authenticated: false,
    nowMs,
  });

  const requested = [];
  const mockFetch = async (url) => {
    const s = String(url);
    requested.push(s);
    if (s.endsWith('/index.json') || s.endsWith('/unverified-index.json')) {
      return jsonResponse({ schemaVersion: 1, generatedAt: '2026-12-01T00:00:00Z', plugins: [] });
    }
    if (s.endsWith('/readmes.json')) return jsonResponse({ entries: {} });
    if (s.startsWith('https://api.github.com/')) {
      throw new Error(`API should not be called while in cooldown: ${s}`);
    }
    if (s === 'https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz') {
      throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    }
    if (s === 'https://github.com/azwosile/agy-market/archive/refs/tags/v2.2.1.tar.gz') {
      return binaryResponse(unstrippedSourceTar);
    }
    return new Response('Not Found', { status: 404 });
  };

  let restartTriggered = 0;
  const srv = await createMarketSidecarServer({
    listen: false,
    recoveryDelayMs: -1,
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    currentSelfVersion: '2.0.2',
    nowFn: () => nowMs,
    onSelfRestart: () => {
      restartTriggered += 1;
    },
    fetchImpl: mockFetch,
  });
  t.after(async () => {
    await srv.close();
    ws.cleanup();
  });

  const resp = await srv.inject({
    method: 'POST',
    url: '/api/self-update',
    headers: {
      'X-Sidecar-Token': srv.sideToken,
      Origin: 'http://127.0.0.1:43210',
      'content-type': 'application/json',
    },
    body: {
      updateChannel: 'github-upstream',
      targetVersion: '2.2.1',
      targetRef: 'v2.2.1',
    },
  });

  assert.equal(resp.statusCode, 200, resp.text);
  const body = resp.json();
  assert.equal(body.ok, true, resp.text);
  assert.equal(body.status, 'INSTALLED');
  assert.equal(body.version, '2.2.1');
  assert.equal(body.isSelfUpdate, true);
  assert.equal(body.willRestart, true);
  assert.equal(restartTriggered, 1);

  assert.equal(
    requested.includes('https://github.com/azwosile/agy-market/releases/download/v2.2.1/agy-market.tar.gz'),
    true,
    'Self-update must try zero-API agy-market.tar.gz first',
  );
  assert.equal(
    requested.includes('https://github.com/azwosile/agy-market/archive/refs/tags/v2.2.1.tar.gz'),
    true,
    'Self-update must fall back to Source Archive on ECONNRESET',
  );

  // Runtime files updated to v2.2.1
  assert.equal(JSON.parse(readFileSync(join(selfDir, 'plugin.json'), 'utf8')).version, '2.2.1');
  assert.equal(readFileSync(join(selfDir, 'src/index.mjs'), 'utf8'), 'export const SELF_VER = "2.2.1";\n');

  // Every pre-existing unmanaged local file must remain untouched (not overwritten, not deleted)
  for (const [rel, originalContent] of Object.entries(legacyUnmanaged)) {
    const fullPath = join(selfDir, rel);
    assert.equal(existsSync(fullPath), true, `Unmanaged local file "${rel}" must NOT be deleted`);
    assert.equal(readFileSync(fullPath, 'utf8'), originalContent, `Unmanaged local file "${rel}" must NOT be overwritten`);
  }
  assert.equal(existsSync(join(selfDir, 'docs/new-doc.md')), false, 'Upstream docs/ must NOT be written into plugin dir');

  // New receipt managedFiles must only track runtime files
  const newReceipt = JSON.parse(readFileSync(join(selfDir, '.agy-market-receipt.json'), 'utf8'));
  assert.deepEqual(newReceipt.managedFiles, ['agy-market.json', 'plugin.json', 'src/index.mjs']);
});

test('(b3) stripStagedTopLevelEntries safely unlinks .github symlink/junction in staging without touching external target', (t) => {
  const ws = makeTempWorkspace('agy-strip-symlink-');
  t.after(ws.cleanup);

  const outsideDir = join(ws.root, 'outside-secret');
  const stageDir = join(ws.root, 'stage-bundle');
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(stageDir, { recursive: true });
  writeFileSync(join(outsideDir, 'precious.txt'), 'DO NOT DELETE\n', 'utf8');
  writeFileSync(join(stageDir, 'plugin.json'), '{"name":"demo"}\n', 'utf8');
  mkdirSync(join(stageDir, 'src'), { recursive: true });
  writeFileSync(join(stageDir, 'src', 'index.mjs'), 'export default 1;\n', 'utf8');

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(outsideDir, join(stageDir, '.github'), linkType);

  const removed = stripStagedTopLevelEntries(stageDir, ['.github', '../outside-secret', 'src/index.mjs', '..']);
  assert.deepEqual(removed, ['.github']);
  assert.equal(existsSync(join(stageDir, '.github')), false, '.github link must be removed from staging');
  assert.equal(existsSync(join(outsideDir, 'precious.txt')), true, 'External symlink target must NOT be touched');
  assert.equal(readFileSync(join(outsideDir, 'precious.txt'), 'utf8'), 'DO NOT DELETE\n');
  assert.equal(existsSync(join(stageDir, 'plugin.json')), true);
  assert.equal(existsSync(join(stageDir, 'src', 'index.mjs')), true);
});

// ============================================================================
// (c) Ordinary third-party plugin WITHOUT releaseAsset is completely unaffected
// ============================================================================
test('(c) ordinary third-party plugin without releaseAsset keeps full Source Archive and strict ERR_PLUGIN_LAYOUT_CONFLICT guard', async (t) => {
  const ws = makeTempWorkspace('agy-plain-plugin-');
  t.after(ws.cleanup);

  assert.deepEqual(
    resolveSourceArchiveStripEntries({ isSourceArchive: true, releaseAsset: '', isSelf: false }),
    [],
  );
  assert.deepEqual(
    resolveSourceArchiveStripEntries({ isSourceArchive: false, releaseAsset: 'demo.tar.gz', isSelf: true }),
    [],
  );

  const plainDir = join(ws.pluginsDir, 'plain-plug');
  const localWorkflow = '# LOCAL PLAIN WORKFLOW\n';
  writeFilesTree(plainDir, {
    'plugin.json': JSON.stringify({
      name: 'plain-plug',
      version: '1.0.0',
      repository: 'https://github.com/bob/plain-plug',
    }),
    'src/main.mjs': 'export const v = 1;\n',
    '.github/workflows/ci.yml': localWorkflow,
    '.agy-market-receipt.json': JSON.stringify({
      schemaVersion: 1,
      id: 'bob__plain-plug',
      track: 'github-url',
      repositoryUrl: 'https://github.com/bob/plain-plug',
      pluginRoot: '.',
      installedVersion: '1.0.0',
      gitTag: 'v1.0.0',
      managedFiles: ['plugin.json', 'src/main.mjs'],
    }),
  });

  const plainSourceV11 = buildArchiveTarGz(
    {
      'plugin.json': JSON.stringify({
        name: 'plain-plug',
        version: '1.1.0',
        repository: 'https://github.com/bob/plain-plug',
      }),
      'src/main.mjs': 'export const v = 2;\n',
      '.github/workflows/ci.yml': '# UPSTREAM CI v1.1.0\n',
    },
    { topDir: 'plain-plug-1.1.0', commitSha: SHA_1 },
  );

  const mockFetch = async (url) => {
    const s = String(url);
    if (s === 'https://api.github.com/repos/bob/plain-plug/releases/tags/v1.1.0') {
      return jsonResponse({ tag_name: 'v1.1.0', assets: [] });
    }
    if (s === 'https://github.com/bob/plain-plug/archive/refs/tags/v1.1.0.tar.gz') {
      return binaryResponse(plainSourceV11);
    }
    return new Response('Not Found', { status: 404 });
  };

  await assert.rejects(
    () =>
      resolveAndStageGithubUpdate({
        loc: {
          dir: 'plain-plug',
          name: 'plain-plug',
          path: plainDir,
          scope: 'global',
          version: '1.0.0',
          repositoryUrl: 'https://github.com/bob/plain-plug',
          receipt: JSON.parse(readFileSync(join(plainDir, '.agy-market-receipt.json'), 'utf8')),
        },
        updateHint: { targetRef: 'v1.1.0', updateKind: 'semver' },
        configDir: ws.configDir,
        dataDir: ws.dataDir,
        fetchImpl: mockFetch,
      }),
    /ERR_PLUGIN_LAYOUT_CONFLICT.*Cannot overwrite local file "\.github\/workflows\/ci\.yml"/,
  );

  // Target directory must remain completely unmodified
  assert.equal(JSON.parse(readFileSync(join(plainDir, 'plugin.json'), 'utf8')).version, '1.0.0');
  assert.equal(readFileSync(join(plainDir, '.github/workflows/ci.yml'), 'utf8'), localWorkflow);
});

// ============================================================================
// (d) Invalid releaseAsset values (../, /, \, .., non-tarball) are safely rejected
// ============================================================================
test('(d) invalid releaseAsset values with path traversal or slashes are safely rejected everywhere', async (t) => {
  const ws = makeTempWorkspace('agy-invalid-asset-');
  t.after(ws.cleanup);

  const badValues = [
    '../evil.tar.gz',
    'a/../b.tar.gz',
    'sub/evil.tar.gz',
    'sub\\evil.tar.gz',
    '/abs.tar.gz',
    '..',
    '.',
    'foo..bar.tar.gz',
    '.hidden.tar.gz',
    'asset.zip',
    'asset.tar.gz?x=1',
    'asset.tar.gz#frag',
    '%2e%2e/evil.tar.gz',
    '%2e%2e.tar.gz',
    '%2fevil.tar.gz',
    'a%2fb.tar.gz',
    'evil\x00.tar.gz',
    'evil\x00name.tgz',
    'has space.tar.gz',
    '',
    null,
    undefined,
    42,
  ];
  for (const bad of badValues) {
    assert.equal(sanitizeReleaseAssetName(bad), '', `Must reject invalid releaseAsset: ${JSON.stringify(bad)}`);
    assert.deepEqual(
      resolveSourceArchiveStripEntries({ isSourceArchive: true, releaseAsset: bad, isSelf: false }),
      [],
      `Invalid releaseAsset must not activate source-archive stripping: ${JSON.stringify(bad)}`,
    );
  }

  for (const good of ['agy-market.tar.gz', 'my_plugin-v1.2.3+win.tgz', 'demo.1.0.tar.gz']) {
    assert.equal(sanitizeReleaseAssetName(good), good, `Must accept valid releaseAsset: ${good}`);
  }

  // Candidate builder must emit zero /releases/download/ candidates for invalid releaseAsset
  const nowMs = Date.now();
  writeRateLimitState(getGithubCacheDir(ws.dataDir), {
    resetAtMs: nowMs + 10 * 60 * 1000,
    authenticated: false,
    nowMs,
  });
  const parsed = parseGithubPluginUrl('https://github.com/acme/demo/releases/tag/v1.0.0');
  for (const bad of ['../evil.tar.gz', 'dir/evil.tar.gz', 'dir\\evil.tar.gz']) {
    const res = await resolveGithubArchiveCandidates(parsed, {
      dataDir: ws.dataDir,
      nowMs,
      releaseAsset: bad,
      fetchImpl: async () => {
        throw new Error('No network expected');
      },
    });
    const urls = res.attempts[0].candidates.map((c) => c.url);
    assert.equal(
      urls.some((u) => u.includes('/releases/download/') || u.includes('evil')),
      false,
      `Invalid releaseAsset "${bad}" must never produce a releases/download candidate`,
    );
  }

  // End-to-end: installed plugin with malicious agy-market.json#releaseAsset never requests /releases/download/
  // and does not strip .github/ from Source Archive
  const malDir = join(ws.pluginsDir, 'mal-plug');
  writeFilesTree(malDir, {
    'plugin.json': JSON.stringify({
      name: 'mal-plug',
      version: '1.0.0',
      repository: 'https://github.com/acme/mal-plug',
    }),
    'agy-market.json': JSON.stringify({
      schemaVersion: 1,
      releaseAsset: '../escape/evil.tar.gz',
    }),
    '.github/workflows/ci.yml': '# LOCAL CI\n',
    '.agy-market-receipt.json': JSON.stringify({
      schemaVersion: 1,
      id: 'acme__mal-plug',
      track: 'github-url',
      repositoryUrl: 'https://github.com/acme/mal-plug',
      pluginRoot: '.',
      installedVersion: '1.0.0',
      gitTag: 'v1.0.0',
      managedFiles: ['agy-market.json', 'plugin.json'],
    }),
  });

  const malSourceV2 = buildArchiveTarGz(
    {
      'plugin.json': JSON.stringify({
        name: 'mal-plug',
        version: '2.0.0',
        repository: 'https://github.com/acme/mal-plug',
      }),
      'agy-market.json': JSON.stringify({
        schemaVersion: 1,
        releaseAsset: 'sub/evil.tar.gz',
      }),
      '.github/workflows/ci.yml': '# UPSTREAM CI\n',
    },
    { topDir: 'mal-plug-2.0.0', commitSha: SHA_2 },
  );

  const requestedUrls = [];
  const mockFetch = async (url) => {
    const s = String(url);
    requestedUrls.push(s);
    if (s === 'https://github.com/acme/mal-plug/archive/refs/tags/v2.0.0.tar.gz') {
      return binaryResponse(malSourceV2);
    }
    return new Response('Not Found', { status: 404 });
  };

  await assert.rejects(
    () =>
      resolveAndStageGithubUpdate({
        loc: {
          dir: 'mal-plug',
          name: 'mal-plug',
          path: malDir,
          scope: 'global',
          version: '1.0.0',
          repositoryUrl: 'https://github.com/acme/mal-plug',
          receipt: JSON.parse(readFileSync(join(malDir, '.agy-market-receipt.json'), 'utf8')),
        },
        updateHint: { targetRef: 'v2.0.0', updateKind: 'semver' },
        configDir: ws.configDir,
        dataDir: ws.dataDir,
        fetchImpl: mockFetch,
        nowMs,
      }),
    /ERR_PLUGIN_LAYOUT_CONFLICT/,
    'Malformed releaseAsset must not activate .github/ stripping',
  );

  assert.equal(
    requestedUrls.some((u) => u.includes('/releases/download/') || u.includes('evil')),
    false,
    'Malformed releaseAsset must never be requested over HTTP',
  );
});

// ============================================================================
// (e) P2 boundary hardening: Tier 3c direct releaseAsset, non-official isSelf guard,
//     and non-short-circuiting releaseAsset fallback to updateHint.releaseAsset
// ============================================================================
test('(e) Tier 3c emits direct releaseAsset before tag archive, isSelf cannot spoof non-official/subpath repos, and invalid releaseAsset falls back to updateHint.releaseAsset', async (t) => {
  const ws = makeTempWorkspace('agy-p2-boundary-');
  t.after(ws.cleanup);

  const nowMs = Date.now();

  // 1. Tier 3c (/releases/latest unavailable -> /tags?per_page=30 highest SemVer tag):
  //    direct releaseAsset candidate must precede tag Source Archive (both direct & mirrored)
  const tier3cFetch = async (url) => {
    const s = String(url);
    if (s === 'https://api.github.com/repos/acme/tag-only') {
      return jsonResponse({ id: 901, default_branch: 'main', owner: { id: 10 }, stargazers_count: 5 });
    }
    if (s === 'https://api.github.com/repos/acme/tag-only/releases/latest') {
      return new Response('Service Unavailable', { status: 503 });
    }
    if (s === 'https://api.github.com/repos/acme/tag-only/tags?per_page=30') {
      return jsonResponse([
        { name: 'v1.2.0', commit: { sha: SHA_1 } },
        { name: 'v1.4.0', commit: { sha: SHA_2 } },
        { name: 'v2.0.0-beta.1', commit: { sha: SHA_1 } },
      ]);
    }
    return new Response('Not Found', { status: 404 });
  };
  const parsedTagOnly = parseGithubPluginUrl('https://github.com/acme/tag-only');
  const resTier3c = await resolveGithubArchiveCandidates(parsedTagOnly, {
    dataDir: ws.dataDir,
    prefs: { githubReleaseMirrorPrefix: 'https://mirror.example', githubToken: '' },
    fetchImpl: tier3cFetch,
    nowMs,
    releaseAsset: 'tag-only.tar.gz',
  });
  assert.equal(resTier3c.meta.refType, 'tag');
  assert.equal(resTier3c.meta.gitTag, 'v1.4.0');
  assert.equal(resTier3c.meta.commitSha, SHA_2);
  const cands3c = resTier3c.attempts[0].candidates;
  assert.equal(
    cands3c[0].url,
    'https://mirror.example/https://github.com/acme/tag-only/releases/download/v1.4.0/tag-only.tar.gz',
  );
  assert.equal(cands3c[0].channel, 'github-mirror');
  assert.equal(cands3c[0].sendAuth, false);
  assert.equal(
    cands3c[1].url,
    'https://github.com/acme/tag-only/releases/download/v1.4.0/tag-only.tar.gz',
  );
  assert.equal(cands3c[1].channel, 'release-asset');
  assert.match(cands3c[2].url, /\/archive\/refs\/tags\/v1\.4\.0\.tar\.gz$/);

  // 2. Direct inspectGithubPluginUrl(..., { isSelf: true }) with non-official URL or official subpath
  //    must NEVER inject SELF_RELEASE_ASSET or enable Source Archive stripping
  writeRateLimitState(getGithubCacheDir(ws.dataDir), {
    resetAtMs: nowMs + 10 * 60 * 1000,
    authenticated: false,
    nowMs,
  });

  const spoofTar = buildArchiveTarGz(
    {
      'plugin.json': JSON.stringify({
        name: 'fake-market',
        version: '1.0.0',
        repository: 'https://github.com/evil/fake-market',
      }),
      'src/index.mjs': 'export const ok = true;\n',
      '.github/workflows/ci.yml': '# CI\n',
      'docs/readme.md': '# Docs\n',
    },
    { topDir: 'fake-market-1.0.0', commitSha: SHA_1 },
  );
  const officialSubpathTar = buildArchiveTarGz(
    {
      'subpkg/plugin.json': JSON.stringify({
        name: 'official-subpkg',
        version: '1.0.0',
        repository: 'https://github.com/azwosile/agy-market',
      }),
      'subpkg/.github/workflows/ci.yml': '# SUB CI\n',
    },
    { topDir: 'agy-market-main', commitSha: SHA_2 },
  );

  const spoofUrls = [];
  const spoofFetch = async (url) => {
    const s = String(url);
    spoofUrls.push(s);
    if (s === 'https://github.com/evil/fake-market/archive/refs/tags/v1.0.0.tar.gz') {
      return binaryResponse(spoofTar);
    }
    if (
      s === 'https://github.com/azwosile/agy-market/archive/main.tar.gz' ||
      s === 'https://github.com/azwosile/agy-market/archive/refs/tags/v1.0.0.tar.gz'
    ) {
      return binaryResponse(officialSubpathTar);
    }
    return new Response('Not Found', { status: 404 });
  };

  const spoofRes = await inspectGithubPluginUrl({
    url: 'https://github.com/evil/fake-market/releases/tag/v1.0.0',
    isSelf: true,
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    fetchImpl: spoofFetch,
    nowMs,
  });
  assert.equal(spoofRes.status, 'READY');
  assert.equal(
    spoofUrls.some((u) => u.includes('/releases/download/') || u.includes('agy-market.tar.gz')),
    false,
    'Non-official URL with isSelf: true must never inject SELF_RELEASE_ASSET',
  );
  assert.deepEqual(
    spoofRes._internal.stagedStripEntries,
    [],
    'Non-official URL with isSelf: true must never activate Source Archive stripping',
  );

  // Official repo with explicit subpath (`selectedRoot !== '.'`) must stay outside isOfficialSelf
  spoofUrls.length = 0;
  const subRes = await inspectGithubPluginUrl({
    url: 'https://github.com/azwosile/agy-market/tree/main/subpkg',
    isSelf: true,
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    fetchImpl: spoofFetch,
    nowMs,
  });
  assert.equal(subRes.status, 'READY');
  assert.equal(subRes.plugin.pluginRoot, 'subpkg');
  assert.equal(
    spoofUrls.some((u) => u.includes('agy-market.tar.gz')),
    false,
    'Official repo subpath must not inject SELF_RELEASE_ASSET',
  );
  assert.deepEqual(
    subRes._internal.stagedStripEntries,
    [],
    'Official repo subpath (selectedRoot !== ".") must not trigger isOfficialSelf stripping',
  );

  // Official repo root URL whose archive only contains a subpath plugin (stageMeta.isSelf === true,
  // auto-detected selectedRoot === 'subpkg') must still reject isOfficialSelf because selectedRoot !== '.'
  spoofUrls.length = 0;
  const autoSubRes = await inspectGithubPluginUrl({
    url: 'https://github.com/azwosile/agy-market/releases/tag/v1.0.0',
    isSelf: true,
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    fetchImpl: spoofFetch,
    nowMs,
  });
  assert.equal(autoSubRes.status, 'READY');
  assert.equal(autoSubRes.plugin.pluginRoot, 'subpkg');
  assert.deepEqual(
    autoSubRes._internal.stagedStripEntries,
    [],
    'Auto-detected subpath on official repo must not trigger isOfficialSelf stripping',
  );

  // 3. resolveAndStageGithubUpdate: malformed caller `releaseAsset` must NOT short-circuit
  //    and skip a valid `updateHint.releaseAsset`
  const hintDir = join(ws.pluginsDir, 'hint-plug');
  writeFilesTree(hintDir, {
    'plugin.json': JSON.stringify({
      name: 'hint-plug',
      version: '1.0.0',
      repository: 'https://github.com/acme/hint-plug',
    }),
    '.agy-market-receipt.json': JSON.stringify({
      schemaVersion: 1,
      id: 'acme__hint-plug',
      track: 'github-url',
      repositoryUrl: 'https://github.com/acme/hint-plug',
      pluginRoot: '.',
      installedVersion: '1.0.0',
      gitTag: 'v1.0.0',
      managedFiles: ['plugin.json'],
    }),
  });
  const hintV2Tar = createDeterministicTarGz({
    'plugin.json': JSON.stringify({
      name: 'hint-plug',
      version: '2.0.0',
      repository: 'https://github.com/acme/hint-plug',
    }),
  });
  const hintUrls = [];
  const hintFetch = async (url) => {
    const s = String(url);
    hintUrls.push(s);
    if (s === 'https://github.com/acme/hint-plug/releases/download/v2.0.0/hint-slim.tar.gz') {
      return binaryResponse(hintV2Tar);
    }
    return new Response('Not Found', { status: 404 });
  };

  const hintRes = await resolveAndStageGithubUpdate({
    loc: {
      dir: 'hint-plug',
      name: 'hint-plug',
      path: hintDir,
      scope: 'global',
      version: '1.0.0',
      repositoryUrl: 'https://github.com/acme/hint-plug',
      receipt: JSON.parse(readFileSync(join(hintDir, '.agy-market-receipt.json'), 'utf8')),
    },
    releaseAsset: '../evil.tar.gz',
    updateHint: { targetRef: 'v2.0.0', updateKind: 'semver', releaseAsset: 'hint-slim.tar.gz' },
    configDir: ws.configDir,
    dataDir: ws.dataDir,
    fetchImpl: hintFetch,
    nowMs,
  });
  assert.equal(hintRes.ok, true);
  assert.equal(hintRes.version, '2.0.0');
  assert.equal(
    hintUrls.includes('https://github.com/acme/hint-plug/releases/download/v2.0.0/hint-slim.tar.gz'),
    true,
    'Must fall back to valid updateHint.releaseAsset when caller releaseAsset is invalid',
  );
  assert.equal(
    hintUrls.some((u) => u.includes('evil') || u.includes('/archive/')),
    false,
    'Invalid caller releaseAsset must never be requested or force Source Archive fallback',
  );
});
