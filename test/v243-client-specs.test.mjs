import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { makeUiSandbox } from './helpers/ui-sandbox.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const { bundleZeroDepEsm } = await import(pathToFileURL(join(REPO_ROOT, 'scripts', 'build.mjs')).href);
const {
  CAPABILITY_BADGE_SPECS,
  PRIVILEGE_ESCALATION_BADGES,
  formatBadgeLabel,
} = await import(pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'constants.mjs')).href);
const {
  computeCapabilityEscalation,
  mergeCapabilityProfiles,
  sanitizeNativePluginManifest,
} = await import(pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'schemas.mjs')).href);
const { classifyActivationRequirement } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'activation.mjs')).href
);
const {
  applyScopedIsolationRewrite,
  invalidateLocalInventoryCache,
  resolvePluginManifestPath,
  scanLocalPluginComponents,
  scanLocalPluginInventory,
  scanLocalThemes,
} = await import(pathToFileURL(join(REPO_ROOT, 'src', 'preflight', 'index.mjs')).href);
const { BUILTIN_SKILL_NAMES, scanLocalConflicts } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'preflight', 'conflicts.mjs')).href
);
const { inspectGithubPluginUrl, installGithubPlugin } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'github-url.mjs')).href
);
const { installOrUpdateCatalogPlugin } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'index.mjs')).href
);
const { createDeterministicTarGz } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'tar-extract.mjs')).href
);
const { checkPluginUpdates } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'updates', 'index.mjs')).href
);

const CLEAN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#0f172a"/></svg>';
const SHA_1 = '1111111111111111111111111111111111111111';

function makeTempWorkspace(prefix = 'agy-v243-client-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const configDir = join(root, '.gemini', 'config');
  const pluginsDir = join(configDir, 'plugins');
  const dataDir = join(root, 'sidecar_data');
  const userAgentsSkillsDir = join(root, '.agents', 'skills');
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return {
    root,
    configDir,
    pluginsDir,
    dataDir,
    userAgentsSkillsDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function writeTree(baseDir, files) {
  mkdirSync(baseDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(baseDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    if (Buffer.isBuffer(content)) {
      writeFileSync(abs, content);
    } else {
      writeFileSync(
        abs,
        typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`,
        'utf8',
      );
    }
  }
}

function buildGithubArchiveTarGz(filesMap, { topDir = 'repo-main' } = {}) {
  const wrapped = {};
  for (const [rel, content] of Object.entries(filesMap)) {
    wrapped[`${topDir}/${rel}`] = content;
  }
  return createDeterministicTarGz(wrapped);
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function binaryResponse(buf, status = 200) {
  return new Response(buf, {
    status,
    headers: { 'Content-Type': 'application/gzip' },
  });
}

function createUiVm() {
  const bundled = bundleZeroDepEsm(join(REPO_ROOT, 'src', 'ui', 'app.mjs'));
  const bootMarker = 'void openMarketPanel();';
  assert.ok(bundled.includes(bootMarker));
  const exposed = bundled.replace(
    bootMarker,
    'window.__TEST_UI__ = { state, render, getFilteredPlugins, getScopeDisplay, renderThemeSwatchStripHtml, resolveActivationInfo, maybeTriggerRestartBanner, buildLocalDetailModel, mergeInstalledCapabilities };',
  );
  const rootEl = {
    id: 'app',
    innerHTML: '',
    listeners: new Map(),
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const toastEl = {
    id: 'toast-host',
    innerHTML: '',
    addEventListener() {},
  };
  const win = {
    location: { search: '?token=test-tok', reload() {} },
    __SIDECAR_BOOT__: { token: 'test-tok' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: true }),
    addEventListener() {},
    sidecar: {
      fetch: async () => jsonResponse({ ok: true }),
      getWorkspaceUris: async () => [],
      ui: { toggleAuxPane() {} },
    },
  };
  const sandbox = makeUiSandbox(win, win.sidecar.fetch, {
    getElementById(id) {
      if (id === 'app') return rootEl;
      if (id === 'toast-host') return toastEl;
      return null;
    },
  });
  vm.runInNewContext(exposed, sandbox, { filename: 'ui-v243-test.js' });
  return { ui: win.__TEST_UI__, getHtml: () => rootEl.innerHTML };
}

test('v2.43 badges, escalation policy, mergeCapabilityProfiles, and sidecar.json hygiene', () => {
  assert.equal(CAPABILITY_BADGE_SPECS['native-theme'].tone, 'pink');
  assert.equal(CAPABILITY_BADGE_SPECS['native-theme'].zh, '🎨 原生主题');
  assert.equal(CAPABILITY_BADGE_SPECS['native-theme'].en, 'Native Theme');
  assert.equal(PRIVILEGE_ESCALATION_BADGES.has('native-theme'), false);

  assert.equal(CAPABILITY_BADGE_SPECS['mcp-app'].tone, 'indigo');
  assert.equal(CAPABILITY_BADGE_SPECS['mcp-app'].zh, '🧩 MCP 应用界面');
  assert.equal(CAPABILITY_BADGE_SPECS['mcp-app'].en, 'MCP App UI');

  assert.equal(CAPABILITY_BADGE_SPECS['scheduled-automation'].tone, 'teal');
  assert.equal(CAPABILITY_BADGE_SPECS['scheduled-automation'].zh, '⏰ 定时自动化');
  assert.equal(CAPABILITY_BADGE_SPECS['scheduled-automation'].en, 'Scheduled Automation');
  assert.equal(PRIVILEGE_ESCALATION_BADGES.has('scheduled-automation'), true);

  assert.equal(formatBadgeLabel('native-theme', {}, 'zh'), '🎨 原生主题');
  assert.equal(formatBadgeLabel('mcp-app', {}, 'en'), 'MCP App UI');
  assert.equal(formatBadgeLabel('scheduled-automation', {}, 'zh'), '⏰ 定时自动化');

  // Native theme addition never triggers privilege escalation; scheduled-automation does
  const noEsc = computeCapabilityEscalation(
    { grantedCapabilities: { badges: ['declarative-only'] } },
    { capabilities: { badges: ['declarative-only', 'native-theme'] } },
  );
  assert.equal(noEsc.escalated, false);

  const schedEsc = computeCapabilityEscalation(
    { grantedCapabilities: { badges: ['declarative-only'] } },
    { capabilities: { badges: ['declarative-only', 'scheduled-automation'] } },
  );
  assert.equal(schedEsc.escalated, true);
  assert.deepEqual(schedEsc.addedBadges, ['scheduled-automation']);

  // mergeCapabilityProfiles preserves themesPreview (capped at 4) and reviewReasons
  const merged = mergeCapabilityProfiles(
    {
      badges: ['native-theme'],
      themesPreview: [
        { id: 'kyoto-night', label: 'Kyoto Night', mode: 'dark', seeds: { background: '#10121a', foreground: '#eef2ff', primary: '#f59e0b', card: '#181c28' }, hasWallpapers: true },
        { id: 'daylight', label: 'Daylight', mode: 'light', seeds: { background: '#fafaf9', foreground: '#1c1917', primary: '#0d9488' }, hasWallpapers: false },
      ],
      reviewReasons: ['mcp-variables'],
    },
    {
      badges: ['scheduled-automation'],
      themesPreview: [
        { id: 'kyoto-night', label: 'Duplicate Ignored', mode: 'dark', seeds: {}, hasWallpapers: false },
        { id: 't3', label: 'T3', mode: 'dark', seeds: { background: '#000000' }, hasWallpapers: false },
        { id: 't4', label: 'T4', mode: 'dark', seeds: { background: '#111111' }, hasWallpapers: false },
        { id: 't5', label: 'T5', mode: 'dark', seeds: { background: '#222222' }, hasWallpapers: false },
      ],
      reviewReasons: ['sidecar-permissions', 'sidecar-arguments', 'bogus-reason'],
    },
  );
  assert.equal(merged.themesPreview.length, 4);
  assert.equal(merged.themesPreview[0].id, 'kyoto-night');
  assert.equal(merged.themesPreview[0].hasWallpapers, true);
  assert.deepEqual(merged.reviewReasons, ['mcp-variables', 'sidecar-arguments', 'sidecar-permissions']);

  // sanitizeNativePluginManifest maps display_name / suggested_prompts aliases cleanly
  const cleanMf = sanitizeNativePluginManifest({
    name: 'alias-test',
    display_name: 'Alias Display',
    suggested_prompts: ['Run check'],
  });
  assert.equal(cleanMf.displayName, 'Alias Display');
  assert.deepEqual(cleanMf.suggestedPrompts, ['Run check']);
  assert.equal('display_name' in cleanMf, false);

  // Own sidecars/market_pane/sidecar.json must NOT contain non-standard agent_permissions
  const ownSidecar = JSON.parse(readFileSync(join(REPO_ROOT, 'sidecars', 'market_pane', 'sidecar.json'), 'utf8'));
  assert.equal('agent_permissions' in ownSidecar, false);
  assert.equal(ownSidecar.has_web_ui, true);
  assert.equal(ownSidecar.command, 'node');
  assert.deepEqual(ownSidecar.args, ['main.mjs']);
});

test('v2.43 manifest precedence: .antigravity-plugin/plugin.json wins over root plugin.json across local scan, installer, github-url, and updates', async () => {
  const ws = makeTempWorkspace('agy-precedence-');
  try {
    // 1. Local inventory scan & scoped isolation rewrite
    const localDualDir = join(ws.pluginsDir, 'dual-manifest');
    writeTree(localDualDir, {
      'plugin.json': { name: 'other-tool-name', displayName: 'Root Other Tool', version: '0.1.0' },
      '.antigravity-plugin/plugin.json': {
        $schema: 'https://antigravity.google/schemas/v1/plugin.json',
        name: 'agy-preferred',
        displayName: 'AGY Preferred',
        version: '2.3.0',
        description: 'Official dot-manifest wins.',
      },
      'skills/hello/SKILL.md': '---\nname: hello\ndescription: hi\n---\nHello',
    });

    assert.equal(resolvePluginManifestPath(localDualDir)?.isDotManifest, true);
    invalidateLocalInventoryCache();
    const inv = scanLocalPluginInventory({ configDir: ws.configDir, dataDir: ws.dataDir, bypassCache: true });
    const found = inv.installed.find((p) => p.dir === 'dual-manifest');
    assert.ok(found);
    assert.equal(found.name, 'agy-preferred');
    assert.equal(found.displayName, 'AGY Preferred');
    assert.equal(found.version, '2.3.0');

    // Scoped isolation rewrite keeps both manifests aligned and never leaves stale root name
    const rw = applyScopedIsolationRewrite(localDualDir, {
      canonicalName: 'agy-preferred',
      scopedName: 'acme--agy-preferred',
    });
    assert.equal(rw.manifest.name, 'acme--agy-preferred');
    assert.equal(JSON.parse(readFileSync(join(localDualDir, '.antigravity-plugin', 'plugin.json'), 'utf8')).name, 'acme--agy-preferred');
    assert.equal(JSON.parse(readFileSync(join(localDualDir, 'plugin.json'), 'utf8')).name, 'acme--agy-preferred');

    // 2. GitHub URL inspect & catalog installer precedence
    const dualTar = buildGithubArchiveTarGz(
      {
        'plugin.json': JSON.stringify({ name: 'shadowed-root', displayName: 'Shadowed Root', version: '0.5.0' }),
        '.antigravity-plugin/plugin.json': JSON.stringify({
          $schema: 'https://antigravity.google/schemas/v1/plugin.json',
          name: 'dot-winner',
          displayName: 'Dot Winner',
          version: '1.4.0',
          description: 'Dot dir takes precedence over root.',
        }),
        'skills/dot-skill/SKILL.md': '---\nname: dot-skill\ndescription: skill\n---\nBody',
      },
      { topDir: 'dual-repo-main' },
    );
    const dualSha = createHash('sha256').update(dualTar).digest('hex');

    const mockFetch = async (url) => {
      const s = String(url);
      if (s === 'https://api.github.com/repos/acme/dual-repo') {
        return jsonResponse({ id: 9010, owner: { id: 10 }, default_branch: 'main', stargazers_count: 5 });
      }
      if (s.includes('/releases')) return new Response('', { status: 404 });
      if (s.includes('/tags')) return jsonResponse([]);
      if (s.includes('tar.gz') || s.includes('/archive/')) return binaryResponse(dualTar);
      if (s === 'https://github.com/acme/dual-repo') return new Response('', { status: 200 });
      return new Response('Not Found', { status: 404 });
    };

    const inspected = await inspectGithubPluginUrl({
      url: 'https://github.com/acme/dual-repo',
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      fetchImpl: mockFetch,
    });
    assert.equal(inspected.status, 'READY');
    assert.equal(inspected.plugin.canonicalName, 'dot-winner');
    assert.equal(inspected.plugin.displayName, 'Dot Winner');
    assert.equal(inspected.plugin.version, '1.4.0');
    assert.equal(inspected.plugin.isDotManifest, true);

    const installed = await installOrUpdateCatalogPlugin({
      plugin: {
        id: 'acme__dual-repo',
        canonicalName: 'dot-winner',
        scopedName: 'acme--dot-winner',
        forceScopedInstall: false,
        displayName: 'Dot Winner',
        version: '1.4.0',
        repository: { url: 'https://github.com/acme/dual-repo', repositoryId: 9010, pluginRoot: '.' },
        distribution: { tarballUrl: 'https://github.com/acme/dual-repo/archive/refs/tags/v1.4.0.tar.gz', sha256: dualSha },
        capabilities: { badges: ['declarative-only'] },
      },
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      fetchImpl: async () => binaryResponse(dualTar),
    });
    assert.equal(installed.ok, true);
    assert.equal(installed.effectivePluginName, 'dot-winner');
    assert.equal(
      JSON.parse(readFileSync(join(ws.pluginsDir, 'dot-winner', 'plugin.json'), 'utf8')).name,
      'dot-winner',
    );

    // 3. Updates raw manifest probe checks `.antigravity-plugin/plugin.json` BEFORE root `plugin.json`
    const probedUrls = [];
    const subDir = join(ws.pluginsDir, 'mono-child');
    writeTree(subDir, {
      '.antigravity-plugin/plugin.json': { name: 'mono-child', version: '1.0.0', repository: 'https://github.com/acme/mono-repo/tree/main/packages/child' },
      '.agy-market-receipt.json': {
        schemaVersion: 1,
        id: 'acme__mono-repo--packages-child',
        track: 'github-url',
        installedDir: 'mono-child',
        effectivePluginName: 'mono-child',
        installedVersion: '1.0.0',
        repositoryUrl: 'https://github.com/acme/mono-repo',
        pluginRoot: 'packages/child',
      },
    });
    const updInv = scanLocalPluginInventory({ configDir: ws.configDir, dataDir: ws.dataDir, bypassCache: true });
    const updRes = await checkPluginUpdates({
      catalog: { plugins: [] },
      inventory: { installed: updInv.installed.filter((p) => p.dir === 'mono-child') },
      dataDir: ws.dataDir,
      force: true,
      fetchImpl: async (url) => {
        const s = String(url);
        probedUrls.push(s);
        if (s.includes('/releases/latest')) {
          return jsonResponse({ tag_name: 'v2.0.0', draft: false, prerelease: false, html_url: 'https://github.com/acme/mono-repo/releases/tag/v2.0.0' });
        }
        if (s.includes('/tags')) return jsonResponse([]);
        if (s.endsWith('/packages/child/.antigravity-plugin/plugin.json')) {
          return jsonResponse({ name: 'mono-child', version: '2.0.0' });
        }
        if (s.endsWith('/packages/child/plugin.json')) {
          return jsonResponse({ name: 'mono-child', version: '0.9.0' });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    const childUpdate = updRes.items.find((i) => i.dir === 'mono-child');
    assert.ok(childUpdate, 'Should detect v2.0.0 from .antigravity-plugin/plugin.json');
    assert.equal(childUpdate.latestVersion, '2.0.0');
    assert.ok(
      probedUrls.some((u) => u.endsWith('/packages/child/.antigravity-plugin/plugin.json')),
      'Raw probe must query .antigravity-plugin/plugin.json first',
    );
  } finally {
    ws.cleanup();
  }
});

test('v2.43 native themes scanning, pure theme GitHub URL install, and theme security gates', async () => {
  const ws = makeTempWorkspace('agy-themes-');
  try {
    // 1. Valid pure-theme plugin (no skills/rules/mcp/sidecars) inspected & installed via GitHub URL
    const validThemeTar = buildGithubArchiveTarGz(
      {
        'plugin.json': JSON.stringify({
          $schema: 'https://antigravity.google/schemas/v1/plugin.json',
          name: 'kyoto-rain-theme',
          displayName: 'Kyoto Rain Theme',
          version: '1.0.0',
          description: 'Cozy rainy-night Kyoto native theme.',
        }),
        'themes/kyoto-night.json': `// JSONC comment allowed
{
  "id": "kyoto-night",
  "label": "Kyoto Midnight Rain",
  "mode": "dark",
  "seeds": {
    "background": "#0f111a",
    "foreground": "#f1f5f9",
    "primary": "#f59e0b",
    "card": "#181c2a",
  },
  "wallpapers": {
    "home": { "src": "assets/rain.svg", "opacity": 0.9 }
  },
}`,
        'assets/rain.svg': CLEAN_SVG,
      },
      { topDir: 'kyoto-rain-main' },
    );

    const makeThemeFetch = (tarBuf) => async (url) => {
      const s = String(url);
      if (s.includes('/repos/themeauthor/kyoto-rain/releases')) return new Response('', { status: 404 });
      if (s.includes('/repos/themeauthor/kyoto-rain/tags')) return jsonResponse([]);
      if (s === 'https://api.github.com/repos/themeauthor/kyoto-rain') {
        return jsonResponse({ id: 9020, owner: { id: 20 }, default_branch: 'main' });
      }
      if (s.includes('tar.gz') || s.includes('/archive/')) return binaryResponse(tarBuf);
      if (s === 'https://github.com/themeauthor/kyoto-rain') return new Response('', { status: 200 });
      return new Response('Not Found', { status: 404 });
    };

    const inspectOk = await inspectGithubPluginUrl({
      url: 'https://github.com/themeauthor/kyoto-rain',
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      fetchImpl: makeThemeFetch(validThemeTar),
    });
    assert.equal(inspectOk.status, 'READY');
    assert.ok(inspectOk.plugin.capabilities.badges.includes('native-theme'));
    assert.equal(inspectOk.plugin.capabilities.themesPreview.length, 1);
    assert.deepEqual(inspectOk.plugin.capabilities.themesPreview[0], {
      id: 'kyoto-night',
      label: 'Kyoto Midnight Rain',
      mode: 'dark',
      seeds: {
        background: '#0f111a',
        foreground: '#f1f5f9',
        primary: '#f59e0b',
        card: '#181c2a',
      },
      hasWallpapers: true,
    });

    const installOk = await installGithubPlugin({
      inspectToken: inspectOk.inspectToken,
      url: 'https://github.com/themeauthor/kyoto-rain',
      installMode: 'native',
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      fetchImpl: makeThemeFetch(validThemeTar),
    });
    assert.equal(installOk.status, 'INSTALLED');
    assert.equal(installOk.activation.level, 'instant');
    assert.equal(installOk.activation.applyThemeGuide, true);
    assert.match(installOk.activation.reasonEn, /Apply.*Plugins > Installed/i);
    assert.match(installOk.activation.reasonEn, /Settings > Appearance > Preset/i);

    // 2. Security edge cases MUST be blocked by inspectGithubPluginUrl:
    // 2a. Theme JSON > 64 KiB
    const oversizedThemeTar = buildGithubArchiveTarGz({
      'plugin.json': JSON.stringify({ name: 'big-theme', version: '1.0.0' }),
      'themes/huge.json': JSON.stringify({ id: 'huge', label: 'Huge', mode: 'dark', seeds: { background: '#000000' }, pad: 'x'.repeat(70 * 1024) }),
    });
    const resOversized = await inspectGithubPluginUrl({
      url: 'https://github.com/themeauthor/kyoto-rain',
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      fetchImpl: makeThemeFetch(oversizedThemeTar),
    });
    assert.equal(resOversized.status, 'SECURITY_BLOCKED');
    assert.equal(resOversized.reasonCode, 'ERR_THEME_SIZE_EXCEEDED');

    // 2b. `.gif`, `../`, and `https://` wallpapers rejected (BOTH object-form `{ src }` AND string-form `"..."`)
    for (const badSrc of ['assets/anim.gif', '../secret.png', 'https://evil.example/bg.png']) {
      for (const wpVal of [{ src: badSrc }, badSrc]) {
        const badWpTar = buildGithubArchiveTarGz({
          'plugin.json': JSON.stringify({ name: 'bad-wp', version: '1.0.0' }),
          'themes/bad.json': JSON.stringify({
            id: 'bad',
            mode: 'dark',
            seeds: { background: '#111111' },
            wallpapers: { home: wpVal },
          }),
        });
        const resBadWp = await inspectGithubPluginUrl({
          url: 'https://github.com/themeauthor/kyoto-rain',
          configDir: ws.configDir,
          dataDir: ws.dataDir,
          fetchImpl: makeThemeFetch(badWpTar),
        });
        assert.equal(
          resBadWp.status,
          'SECURITY_BLOCKED',
          `Expected block for wallpaper value ${JSON.stringify(wpVal)}`,
        );
        assert.equal(resBadWp.reasonCode, 'ERR_THEME_WALLPAPER_UNSAFE');
      }
    }

    // 2c. SVG XSS and XXE blocked
    for (const badSvg of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&xxe;</svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
    ]) {
      const xssTar = buildGithubArchiveTarGz({
        'plugin.json': JSON.stringify({ name: 'xss-theme', version: '1.0.0' }),
        'themes/xss.json': JSON.stringify({
          id: 'xss',
          mode: 'dark',
          seeds: { background: '#111111' },
          wallpapers: { home: { src: 'assets/evil.svg' } },
        }),
        'assets/evil.svg': badSvg,
      });
      const resXss = await inspectGithubPluginUrl({
        url: 'https://github.com/themeauthor/kyoto-rain',
        configDir: ws.configDir,
        dataDir: ws.dataDir,
        fetchImpl: makeThemeFetch(xssTar),
      });
      assert.equal(resXss.status, 'SECURITY_BLOCKED');
      assert.equal(resXss.reasonCode, 'ERR_THEME_WALLPAPER_UNSAFE_SVG');
    }

    // 2d. Raster > 4 MiB blocked
    const bigPng = Buffer.alloc(4 * 1024 * 1024 + 64, 0x89);
    const bigRasterTar = buildGithubArchiveTarGz({
      'plugin.json': JSON.stringify({ name: 'big-raster', version: '1.0.0' }),
      'themes/big.json': JSON.stringify({
        id: 'big',
        mode: 'dark',
        seeds: { background: '#111111' },
        wallpapers: { chat: { src: 'assets/huge.png' } },
      }),
      'assets/huge.png': bigPng,
    });
    const resBigRaster = await inspectGithubPluginUrl({
      url: 'https://github.com/themeauthor/kyoto-rain',
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      fetchImpl: makeThemeFetch(bigRasterTar),
    });
    assert.equal(resBigRaster.status, 'SECURITY_BLOCKED');
    assert.equal(resBigRaster.reasonCode, 'ERR_THEME_WALLPAPER_SIZE');

    // Local scanLocalThemes also rejects string-form and object-form invalid wallpapers cleanly
    const localBadThemeDir = join(ws.root, 'local-bad-theme');
    writeTree(localBadThemeDir, {
      'themes/bad.json': {
        id: 'bad',
        mode: 'dark',
        seeds: { background: '#121212' },
        wallpapers: { home: { src: 'assets/bad.gif' }, chat: 'https://evil.example/x.png' },
      },
    });
    const localBadScan = scanLocalThemes(localBadThemeDir);
    assert.equal(localBadScan.themeErrors.length, 2);
    assert.equal(localBadScan.themesPreview[0].hasWallpapers, false);

    // Skills + themes plugin emits ['native-theme'] without 'declarative-only' (exact catalog parity)
    const skillsAndThemeDir = join(ws.root, 'skills-plus-theme');
    writeTree(skillsAndThemeDir, {
      'plugin.json': { name: 'skills-plus-theme', version: '1.0.0' },
      'skills/helper/SKILL.md': '---\nname: helper\ndescription: d\n---\nHelp',
      'themes/dusk.json': { id: 'dusk', label: 'Dusk', mode: 'dark', seeds: { background: '#10121a' } },
    });
    const stComp = scanLocalPluginComponents(skillsAndThemeDir, 'skills-plus-theme', 'skills-plus-theme', null);
    assert.deepEqual(stComp.capabilities.badges, ['native-theme']);

    // Native plugin with unrelated root mcp.json (no agent-plugins $schema & no portable transport type) is ignored
    const nonPortableMcpDir = join(ws.root, 'non-portable-mcp');
    writeTree(nonPortableMcpDir, {
      'plugin.json': {
        $schema: 'https://antigravity.google/schemas/v1/plugin.json',
        name: 'non-portable-mcp',
        version: '1.0.0',
      },
      'skills/only/SKILL.md': '---\nname: only\ndescription: d\n---\nOnly',
      'mcp.json': { mcpServers: { otherTool: { command: 'node', args: ['other.mjs'] } } },
    });
    const npComp = scanLocalPluginComponents(nonPortableMcpDir, 'non-portable-mcp', 'non-portable-mcp', null);
    assert.equal(npComp.hasMcp, false);
    assert.deepEqual(npComp.capabilities.badges, ['declarative-only']);
  } finally {
    ws.cleanup();
  }
});

test('v2.43 Agent Plugins 1.0/1.1, new component layouts, MCP Apps, review triggers, and conflicts (~/.agents/skills + 21 builtins)', () => {
  const ws = makeTempWorkspace('agy-agent-plugins-');
  try {
    // 1. Portable Agent Plugins 1.1.0 with mcp.json + com.google.antigravity/mcp_config.json + portable hooks.json + agents/<name>/agent.md + MCP App markers
    const portableDir = join(ws.pluginsDir, 'acme-portable');
    writeTree(portableDir, {
      'plugin.json': {
        $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
        name: 'acme-portable',
        version: '1.1.0',
        // Native `skills` custom paths must be ignored for Agent Plugins $schema
        skills: ['./ignored-extra-skills'],
      },
      'ignored-extra-skills/should-not-load/SKILL.md': '---\nname: should-not-load\ndescription: x\n---\nNo',
      'skills/real-skill/SKILL.md': '---\nname: real-skill\ndescription: y\n---\nYes',
      'agents/code-auditor/agent.md': '---\nname: code-auditor\ndescription: audits\n---\nAudit',
      'mcp.json': {
        $schema: 'https://agent-plugins.org/schemas/1.1.0/mcp.schema.json',
        mcpServers: {
          cloud: { type: 'streamable-http', url: 'https://mcp.acme.example.com/v1/mcp' },
          local: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/scripts/server.mjs'] },
        },
      },
      'com.google.antigravity/mcp_config.json': {
        mcpServers: {
          cloud: {
            variables: [{ name: 'ACME_TOKEN', title: 'Acme Token' }],
          },
          orphan: {
            url: 'https://ignored.example.com/mcp',
          },
        },
      },
      'scripts/server.mjs': `export const mime = 'text/html;profile=mcp-app'; export const ext = 'com.google.antigravity/ui'; export const uri = 'ui://acme/board.html';`,
      'hooks.json': {
        $schema: 'https://agent-plugins.org/schemas/1.1.0/hooks.schema.json',
        hooks: {
          UserPromptSubmit: [{ command: 'node', args: ['${PLUGIN_ROOT}/scripts/check.mjs'] }],
          PreToolUse: [{ command: './scripts/guard.sh' }],
        },
      },
    });

    const portableComp = scanLocalPluginComponents(portableDir, 'acme-portable', 'acme-portable', null);
    assert.deepEqual(portableComp.skills.map((s) => s.name), ['real-skill']);
    assert.deepEqual(portableComp.agents, ['code-auditor']);
    assert.deepEqual(portableComp.mcpServerKeys, ['cloud', 'local']);
    assert.deepEqual(portableComp.capabilities.mcpServers, ['acme-portable_cloud', 'acme-portable_local']);
    assert.deepEqual(portableComp.capabilities.mcpRemoteDomains, ['mcp.acme.example.com']);
    assert.ok(portableComp.capabilities.badges.includes('mcp-remote'));
    assert.ok(portableComp.capabilities.badges.includes('mcp-stdio'));
    assert.ok(portableComp.capabilities.badges.includes('mcp-app'));
    assert.ok(portableComp.capabilities.badges.includes('lifecycle-hooks'));
    assert.deepEqual(portableComp.capabilities.hookEvents, ['PreToolUse', 'UserPromptSubmit']);
    assert.deepEqual(portableComp.capabilities.reviewReasons, ['local-hooks', 'mcp-variables']);

    const reviewAct = classifyActivationRequirement(portableComp.capabilities, { installedDir: 'acme-portable' });
    assert.equal(reviewAct.level, 'needs-review');
    assert.equal(reviewAct.needsHostReview, true);
    assert.match(reviewAct.reasonEn, /Plugins > Installed \(customization:\/\/acme-portable\)/);

    // 2. Native plugin with custom `plugin.json.skills` dir + scheduled automation sidecar with permissions & arguments
    const schedDir = join(ws.pluginsDir, 'weekly-digest');
    writeTree(schedDir, {
      'plugin.json': {
        $schema: 'https://antigravity.google/schemas/v1/plugin.json',
        name: 'weekly-digest',
        version: '1.0.0',
        skills: ['./extra-skills'],
      },
      'extra-skills/digest-helper/SKILL.md': '---\nname: digest-helper\ndescription: digest\n---\nDigest',
      'sidecars/weekly_pr/sidecar.json': {
        display_name: 'Weekly PR Check',
        builtin: 'schedule',
        args: ['0 9 * * 1', 'agentapi', 'new-conversation', 'Check PRs'],
        arguments: [{ key: 'repo_dir', workspace_arg: {} }],
        agent_permissions: {
          workspace_uris: ['${repo_dir}'],
          access_grants: ['command(gh pr list)'],
        },
      },
    });

    const schedComp = scanLocalPluginComponents(schedDir, 'weekly-digest', 'weekly-digest', null);
    assert.deepEqual(schedComp.skills.map((s) => s.name), ['digest-helper']);
    assert.ok(schedComp.capabilities.badges.includes('scheduled-automation'));
    assert.equal(schedComp.capabilities.badges.includes('sidecar-ui'), false);
    assert.deepEqual(schedComp.capabilities.reviewReasons, ['sidecar-arguments', 'sidecar-permissions']);

    // 3. Built-in skills list contains all 21 official built-in skills (+ antigravity-guide/antigravity_guide)
    const expectedBuiltins = [
      'agy-customizations',
      'antigravity-guide',
      'antigravity_guide',
      'automation',
      'conversations',
      'document_deliverables',
      'generative_ui',
      'mcp-app-development',
      'memory',
      'migrate-agent-settings',
      'migrate-workflows',
      'native_swarm',
      'native_swarm_coordination',
      'native_swarm_sizing',
      'permissioned-github',
      'plugin',
      'run-workflow',
      'swarm_monitor',
      'swarm_narrator',
      'swarm_pane',
      'theme',
      'ui-plugin-navigation',
    ];
    for (const sk of expectedBuiltins) {
      assert.ok(BUILTIN_SKILL_NAMES.has(sk), `Missing official built-in skill "${sk}"`);
    }

    // 4. Conflicts scanner detects shadowing with `~/.agents/skills/` and built-in `theme` skill
    writeTree(ws.userAgentsSkillsDir, {
      'real-skill/SKILL.md': '---\nname: real-skill\ndescription: user standalone\n---\nUser copy',
    });
    writeTree(join(ws.pluginsDir, 'theme-shadow'), {
      'plugin.json': { name: 'theme-shadow', version: '1.0.0' },
      'skills/theme/SKILL.md': '---\nname: theme\ndescription: shadows builtin theme\n---\nShadow',
    });

    invalidateLocalInventoryCache();
    const conflicts = scanLocalConflicts({
      configDir: ws.configDir,
      dataDir: ws.dataDir,
    });
    assert.ok(
      conflicts.items.some((it) => it.id === 'skill-shadowing:real-skill' && it.winner?.scope === 'user-global'),
      'Conflicts scanner must detect ~/.agents/skills shadowing plugin skill',
    );
    assert.ok(
      conflicts.items.some((it) => it.id === 'skill-shadowing:theme'),
      'Conflicts scanner must detect shadowing of built-in `theme` skill',
    );
  } finally {
    ws.cleanup();
  }
});

test('v2.43 UI renders new badges, Theme Palette Swatch Strip, ui-themes quick filter, Needs Review banner, Workspace Trust tooltip, and Floating Composer clearance', () => {
  const { ui, getHtml } = createUiVm();
  const sampleThemePlugin = {
    id: 'themeauthor__kyoto-rain',
    canonicalName: 'kyoto-rain',
    scopedName: 'themeauthor--kyoto-rain',
    forceScopedInstall: false,
    displayName: 'Kyoto Rain Theme',
    description: { zh: '京都雨夜原生主题', en: 'Kyoto Midnight Rain native theme' },
    version: '1.0.0',
    repository: { url: 'https://github.com/themeauthor/kyoto-rain', stars: 42 },
    taxonomy: { categories: ['ui-themes'], tags: ['native-theme'] },
    capabilities: {
      badges: ['native-theme', 'mcp-app', 'scheduled-automation'],
      themesPreview: [
        {
          id: 'kyoto-night',
          label: 'Kyoto Night',
          mode: 'dark',
          seeds: { background: '#0f111a', foreground: '#f1f5f9', primary: '#f59e0b', card: '#181c2a' },
          hasWallpapers: true,
        },
      ],
      reviewReasons: ['mcp-variables', 'sidecar-permissions'],
    },
    installStatus: { installed: false, hasUpdate: false },
  };
  const nonWallpaperUiPlugin = {
    id: 'other__glass-skin',
    canonicalName: 'glass-skin',
    scopedName: 'other--glass-skin',
    forceScopedInstall: false,
    displayName: 'Glass Skin',
    description: { zh: '毛玻璃皮肤', en: 'Glass workbench skin' },
    version: '1.0.0',
    repository: { url: 'https://github.com/other/glass-skin', stars: 10 },
    taxonomy: { categories: ['ui-themes'], tags: [] },
    capabilities: { badges: ['host-enhancement'], hostEnhancementKind: ['cdp'] },
    installStatus: { installed: false, hasUpdate: false },
  };

  ui.state.serverState = {
    plugin: { id: 'agy-market', version: '2.3.0' },
    prefs: { locale: 'zh', enableExperimentalTrack2: true, favorites: [] },
    catalog: { plugins: [sampleThemePlugin, nonWallpaperUiPlugin], channelUsed: 'github-pages' },
    installed: [],
    updatesAvailable: [],
    conflictsSummary: { total: 0, critical: 0, warning: 0, info: 0, healthyCount: 0 },
  };
  ui.state.activeTab = 'discover';
  ui.state.category = 'ui-themes';
  ui.render();

  const discoverHtml = getHtml();
  assert.match(discoverHtml, /data-agy-theme-filter-strip="1"/);
  assert.match(discoverHtml, /data-agy-theme-preview="1"/);
  assert.match(discoverHtml, /Kyoto Night/);
  assert.match(discoverHtml, /cap-badge tone-pink/);
  assert.match(discoverHtml, /cap-badge tone-indigo/);
  assert.match(discoverHtml, /cap-badge tone-teal/);
  assert.match(discoverHtml, /<span>定时自动化<\/span>/);
  assert.doesNotMatch(discoverHtml, /<span>⏰/);

  // Filter by wallpapers under ui-themes keeps only Kyoto Rain Theme
  ui.state.themeSubFilter = 'wallpapers';
  const filtered = [...ui.getFilteredPlugins()];
  assert.deepEqual(filtered.map((p) => p.id), ['themeauthor__kyoto-rain']);

  // Detail drawer renders rich theme palette cards, Apply tip, and Host Review tip
  ui.state.detailPlugin = sampleThemePlugin;
  ui.state.detailTab = 'overview';
  ui.render();
  const drawerHtml = getHtml();
  assert.match(drawerHtml, /data-agy-theme-preview-detail="1"/);
  assert.match(drawerHtml, /data-agy-theme-apply-tip="1"/);
  assert.match(drawerHtml, /data-agy-review-gate-tip="1"/);
  assert.match(drawerHtml, /Plugins \(Customizations\) &gt; Installed/);

  // Needs Review post-install banner triggers non-alarmist indigo banner
  ui.state.detailPlugin = null;
  ui.state.restartBanner = null;
  ui.maybeTriggerRestartBanner({
    pluginName: 'Kyoto Rain Theme',
    pluginDir: 'kyoto-rain',
    operation: 'install',
    activation: {
      level: 'needs-review',
      needsHostReview: true,
      customizationUri: 'customization://kyoto-rain',
      reasonZh: 'Antigravity 将在 Plugins > Installed (customization://kyoto-rain) 等待审核',
    },
  });
  ui.render();
  assert.match(getHtml(), /restart-notice-banner is-needs-review/);

  // Workspace Trust tooltip note
  const wsScope = ui.getScopeDisplay('workspace');
  assert.match(wsScope.tooltip, /Workspace Trust|受限模式/);

  // Floating Composer clearance CSS & built index.html pure LF (0 \r) + docs sync
  const css = readFileSync(join(REPO_ROOT, 'src', 'ui', 'styles.css'), 'utf8');
  assert.match(css, /Floating Composer/);
  assert.match(css, /padding-bottom:\s*112px/);

  const builtHtmlBuf = readFileSync(join(REPO_ROOT, 'sidecars', 'market_pane', 'index.html'));
  assert.equal(builtHtmlBuf.includes(0x0d), false, 'Built sidecars/market_pane/index.html must contain 0 CR (\\r) bytes');
  const builtHtml = builtHtmlBuf.toString('utf8');
  assert.match(builtHtml, /cap-badge\.tone-pink/);
  assert.match(builtHtml, /theme-swatch-strip/);
  assert.doesNotMatch(builtHtml, /Sidecar 面板|0\s*Token|零\s*Token/i);

  const docsAppJs = readFileSync(join(REPO_ROOT, 'docs', 'app.js'), 'utf8');
  assert.match(docsAppJs, /native-theme/);
  assert.match(docsAppJs, /mcp-app/);
  assert.match(docsAppJs, /scheduled-automation/);
  assert.match(docsAppJs, /theme-swatch-strip/);
});

test('v2.43 Installed card and local Detail Drawer preserve richer local themesPreview & reviewReasons over stale catalog snapshot', () => {
  const { ui, getHtml } = createUiVm();
  const staleCatalogEntry = {
    id: 'themeauthor__local-plus',
    canonicalName: 'local-plus',
    scopedName: 'themeauthor--local-plus',
    forceScopedInstall: false,
    displayName: 'Local Plus Theme',
    description: { zh: '旧目录快照插件', en: 'Stale catalog snapshot plugin' },
    version: '1.0.0',
    repository: { url: 'https://github.com/themeauthor/local-plus', stars: 15 },
    taxonomy: { categories: ['ui-themes'], tags: [] },
    capabilities: {
      badges: ['declarative-only'],
      themesPreview: [],
      reviewReasons: [],
    },
    installStatus: { installed: true, installedDir: 'local-plus', installedVersion: '1.0.0', enabled: true },
  };
  const enrichedLocalPlugin = {
    dir: 'local-plus',
    name: 'local-plus',
    displayName: 'Local Plus Theme',
    version: '1.0.0',
    scope: 'global',
    enabled: true,
    catalogId: 'themeauthor__local-plus',
    capabilities: {
      badges: ['native-theme', 'mcp-stdio'],
      mcpServers: ['local-sync'],
      themesPreview: [
        {
          id: 'midnight-bamboo',
          label: 'Midnight Bamboo',
          mode: 'dark',
          seeds: { background: '#0c1614', foreground: '#e6fff9', primary: '#2dd4bf', card: '#132420' },
          hasWallpapers: true,
        },
      ],
      reviewReasons: ['mcp-variables'],
    },
  };

  ui.state.serverState = {
    plugin: { id: 'agy-market', version: '2.3.0' },
    prefs: { locale: 'zh', enableExperimentalTrack2: false, favorites: [] },
    catalog: { plugins: [staleCatalogEntry], channelUsed: 'github-pages' },
    installed: [enrichedLocalPlugin],
    updatesAvailable: [],
    conflictsSummary: { total: 0, critical: 0, warning: 0, info: 0, healthyCount: 1 },
  };

  // Installed tab card must show local themesPreview + native-theme badge (not shadowed by stale catalog)
  ui.state.activeTab = 'installed';
  ui.state.installedSearch = '';
  ui.state.installedFilter = 'all';
  ui.render();
  const installedHtml = getHtml();
  assert.match(installedHtml, /data-agy-theme-preview="1"/);
  assert.match(installedHtml, /Midnight Bamboo/);
  assert.match(installedHtml, /cap-badge tone-pink/);

  // Installed tab search by local badge id must match even if stale catalog lacked it
  ui.state.installedSearch = 'native-theme';
  ui.render();
  assert.match(getHtml(), /Midnight Bamboo/);

  // Local Detail Drawer model must preserve local themesPreview + reviewReasons
  const detailModel = ui.buildLocalDetailModel(enrichedLocalPlugin, staleCatalogEntry);
  assert.equal(detailModel.capabilities.themesPreview.length, 1);
  assert.equal(detailModel.capabilities.themesPreview[0].id, 'midnight-bamboo');
  assert.ok(detailModel.capabilities.reviewReasons.includes('mcp-variables'));

  ui.state.detailPlugin = detailModel;
  ui.state.detailTab = 'overview';
  ui.render();
  const drawerHtml = getHtml();
  assert.match(drawerHtml, /data-agy-theme-preview-detail="1"/);
  assert.match(drawerHtml, /Midnight Bamboo/);
  assert.match(drawerHtml, /data-agy-theme-apply-tip="1"/);
  assert.match(drawerHtml, /data-agy-review-gate-tip="1"/);
  assert.match(drawerHtml, /MCP 配置\/凭证变量/);
  assert.doesNotMatch(drawerHtml, /mcp-variables/);
});
