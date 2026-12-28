import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
  PLUGIN_VERSION,
  REVIEW_REASON_SET,
  VALID_REVIEW_REASONS,
} = await import(pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'constants.mjs')).href);
const {
  OFFICIAL_MARKETPLACE_REPO_OWNERS,
  OFFICIAL_MARKETPLACE_SLUGS,
} = await import(pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'official-slugs.mjs')).href);
const {
  REVIEW_REASON_LABELS,
  classifyActivationRequirement,
  formatReviewReasonList,
} = await import(pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'activation.mjs')).href);
const { mergeCapabilityProfiles } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'schemas.mjs')).href
);
const {
  invalidateLocalInventoryCache,
  scanLocalPluginComponents,
} = await import(pathToFileURL(join(REPO_ROOT, 'src', 'preflight', 'index.mjs')).href);
const { scanLocalConflicts } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'preflight', 'conflicts.mjs')).href
);
const { fixLocalConflict } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'index.mjs')).href
);
const { inspectGithubPluginUrl } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'github-url.mjs')).href
);
const { createDeterministicTarGz } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'installer', 'tar-extract.mjs')).href
);

function makeTempWorkspace(prefix = 'agy-v231-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const configDir = join(root, '.gemini', 'config');
  const pluginsDir = join(configDir, 'plugins');
  const dataDir = join(root, 'sidecar_data');
  const workspaceDir = join(root, 'workspace');
  const builtinDir = join(root, 'builtin_plugins');
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });
  mkdirSync(builtinDir, { recursive: true });
  return {
    root,
    configDir,
    pluginsDir,
    dataDir,
    workspaceDir,
    builtinDir,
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
    writeFileSync(
      abs,
      typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`,
      'utf8',
    );
  }
}

function buildGithubArchiveTarGz(filesMap, { topDir = 'repo-main' } = {}) {
  const wrapped = {};
  for (const [rel, content] of Object.entries(filesMap)) {
    wrapped[`${topDir}/${rel}`] = content;
  }
  return createDeterministicTarGz(wrapped);
}

function createUiVm() {
  const bundled = bundleZeroDepEsm(join(REPO_ROOT, 'src', 'ui', 'app.mjs'));
  const bootMarker = 'void openMarketPanel();';
  assert.ok(bundled.includes(bootMarker));
  const exposed = bundled.replace(
    bootMarker,
    'window.__TEST_UI__ = { state, render, renderCardTitleHtml, renderConflictCard, CONFLICT_LAYER_META };',
  );
  const rootEl = {
    id: 'app',
    innerHTML: '',
    addEventListener() {},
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
      fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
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
  vm.runInNewContext(exposed, sandbox, { filename: 'ui-v231-test.js' });
  return { ui: win.__TEST_UI__, getHtml: () => rootEl.innerHTML };
}

test('v2.3.1 REVIEW_REASON_LABELS & formatReviewReasonList include local-hooks, localize zh/en, and contain zero Sidecar wording', () => {
  assert.equal(PLUGIN_VERSION, '2.3.1');
  assert.deepEqual(
    [...VALID_REVIEW_REASONS],
    ['mcp-variables', 'sidecar-permissions', 'sidecar-arguments', 'local-hooks'],
  );
  assert.ok(REVIEW_REASON_SET.has('local-hooks'));

  for (const reason of VALID_REVIEW_REASONS) {
    assert.ok(Object.hasOwn(REVIEW_REASON_LABELS, reason), `Missing REVIEW_REASON_LABELS entry for "${reason}"`);
    const entry = REVIEW_REASON_LABELS[reason];
    assert.ok(entry.zh && entry.en, `REVIEW_REASON_LABELS["${reason}"] must provide zh and en`);
    assert.doesNotMatch(entry.zh, /sidecar/i, `REVIEW_REASON_LABELS["${reason}"].zh must not expose "Sidecar"`);
    assert.doesNotMatch(entry.en, /sidecar/i, `REVIEW_REASON_LABELS["${reason}"].en must not expose "Sidecar"`);
  }

  assert.equal(
    formatReviewReasonList(['mcp-variables', 'sidecar-permissions', 'sidecar-arguments', 'local-hooks'], 'zh'),
    'MCP 配置/凭证变量、Sidebar 面板代理预授权权限、Sidebar 面板启动参数、本地生命周期钩子 (hooks.json)',
  );
  assert.equal(
    formatReviewReasonList(['mcp-variables', 'sidecar-permissions', 'sidecar-arguments', 'local-hooks'], 'en'),
    'MCP credential variables, Sidebar Panel agent permissions, Sidebar Panel setup arguments, Local lifecycle hooks (hooks.json)',
  );

  // mergeCapabilityProfiles retains 'local-hooks' and rejects unknown reasons
  const merged = mergeCapabilityProfiles(
    { reviewReasons: ['local-hooks'] },
    { reviewReasons: ['mcp-variables', 'unknown-reason'] },
  );
  assert.deepEqual(merged.reviewReasons, ['local-hooks', 'mcp-variables']);
});

test('v2.3.1 hooks.json active hooks emit local-hooks in reviewReasons while disabled hooks do not', () => {
  const ws = makeTempWorkspace('agy-v231-hooks-');
  try {
    // 1. Native named hook group (enabled by default)
    const activeNativeDir = join(ws.pluginsDir, 'hook-guard');
    writeTree(activeNativeDir, {
      'plugin.json': { name: 'hook-guard', version: '1.0.0' },
      'hooks.json': {
        guard: {
          PreToolUse: [{ command: 'node', args: ['./guard.mjs'] }],
        },
      },
    });
    const nativeComp = scanLocalPluginComponents(activeNativeDir, 'hook-guard', 'hook-guard', null);
    assert.deepEqual(nativeComp.capabilities.hookEvents, ['PreToolUse']);
    assert.deepEqual(nativeComp.capabilities.reviewReasons, ['local-hooks']);

    const act = classifyActivationRequirement(nativeComp.capabilities, { installedDir: 'hook-guard' });
    assert.equal(act.level, 'needs-review');
    assert.equal(act.needsHostReview, true);
    assert.match(act.reasonZh, /本地生命周期钩子 \(hooks\.json\)/);
    assert.match(act.reasonEn, /Local lifecycle hooks \(hooks\.json\)/);
    assert.doesNotMatch(act.reasonZh, /sidecar/i);
    assert.doesNotMatch(act.reasonEn, /sidecar/i);

    // 2. Disabled hook group does not emit local-hooks
    const disabledHooksDir = join(ws.pluginsDir, 'hook-off');
    writeTree(disabledHooksDir, {
      'plugin.json': { name: 'hook-off', version: '1.0.0' },
      'hooks.json': {
        guard: {
          enabled: false,
          PreToolUse: [{ command: 'node', args: ['./guard.mjs'] }],
        },
      },
    });
    const offComp = scanLocalPluginComponents(disabledHooksDir, 'hook-off', 'hook-off', null);
    assert.deepEqual(offComp.capabilities.hookEvents, []);
    assert.deepEqual(offComp.capabilities.reviewReasons, []);
  } finally {
    ws.cleanup();
  }
});

test('v2.3.1 official-slug-collision: 176-slug parity, conflicts.mjs isolate-rename remediation, and github-url.mjs non-blocking warning', async () => {
  // 1. Exact 176 slugs & strict 1:1 parity with sibling agy-market-catalog if present
  assert.equal(OFFICIAL_MARKETPLACE_SLUGS.size, 176, 'OFFICIAL_MARKETPLACE_SLUGS must contain exactly 176 slugs');
  for (const sample of ['adspirer-analytics', 'figma', 'firebase', 'github', 'linear', 'zohobooks-antigravity']) {
    assert.ok(OFFICIAL_MARKETPLACE_SLUGS.has(sample), `Expected official slug "${sample}"`);
  }
  assert.ok(OFFICIAL_MARKETPLACE_REPO_OWNERS.has('google'));

  const catalogConstantsPath = resolve(REPO_ROOT, '..', 'agy-market-catalog', 'scripts', 'lib', 'constants.mjs');
  if (existsSync(catalogConstantsPath)) {
    const catalogMod = await import(pathToFileURL(catalogConstantsPath).href);
    const catalogSlugs = catalogMod.OFFICIAL_MARKETPLACE_SLUGS;
    assert.equal(catalogSlugs.size, OFFICIAL_MARKETPLACE_SLUGS.size, 'Catalog & client slug sets must have identical size');
    const missingInClient = [...catalogSlugs].filter((s) => !OFFICIAL_MARKETPLACE_SLUGS.has(s));
    const extraInClient = [...OFFICIAL_MARKETPLACE_SLUGS].filter((s) => !catalogSlugs.has(s));
    assert.deepEqual(missingInClient, [], `Missing official slugs in agy-market: ${missingInClient.join(', ')}`);
    assert.deepEqual(extraInClient, [], `Extra official slugs in agy-market: ${extraInClient.join(', ')}`);
  }

  const ws = makeTempWorkspace('agy-v231-official-slug-');
  try {
    // 2a. Global third-party plugin colliding with official slug 'figma' -> warning + isolate-rename fixAction
    writeTree(join(ws.pluginsDir, 'figma'), {
      'plugin.json': {
        name: 'figma',
        displayName: 'Community Figma Fork',
        version: '1.0.0',
        repository: 'https://github.com/alice/figma',
      },
      'skills/design/SKILL.md': '---\nname: design-sync\n---\nDesign helper',
    });

    // 2b. Builtin plugin 'github' -> must NOT trigger official-slug-collision
    writeTree(join(ws.builtinDir, 'github'), {
      'plugin.json': { name: 'github', displayName: 'Official GitHub', version: '1.0.0' },
    });

    // 2c. First-party Google repo plugin 'firebase' -> must NOT trigger official-slug-collision
    writeTree(join(ws.pluginsDir, 'firebase'), {
      'plugin.json': {
        name: 'firebase',
        displayName: 'Official Firebase',
        version: '1.0.0',
        repository: 'https://github.com/google/firebase',
      },
    });

    // 2d. Workspace third-party plugin colliding with official slug 'linear' -> warning with fixAction: null
    writeTree(join(ws.workspaceDir, '.agents', 'plugins', 'linear'), {
      'plugin.json': {
        name: 'linear',
        displayName: 'Workspace Linear Fork',
        version: '1.0.0',
        repository: 'https://github.com/bob/linear',
      },
    });

    invalidateLocalInventoryCache();
    const report = scanLocalConflicts({
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      workspaceUris: [pathToFileURL(ws.workspaceDir).href],
      builtinPluginsDir: ws.builtinDir,
    });

    const slugItems = report.items.filter((it) => it.type === 'official-slug-collision');
    assert.equal(slugItems.length, 2, `Expected exactly 2 official-slug-collision items, got ${slugItems.length}`);

    const figmaItem = slugItems.find((it) => it.officialSlug === 'figma');
    assert.ok(figmaItem, 'Expected official-slug-collision for global third-party "figma"');
    assert.equal(figmaItem.severity, 'warning');
    assert.equal(figmaItem.fixAction?.type, 'isolate-rename');
    assert.equal(figmaItem.fixAction?.targetDir, 'figma');
    assert.equal(figmaItem.fixAction?.suggestedDir, 'alice--figma');

    const linearItem = slugItems.find((it) => it.officialSlug === 'linear');
    assert.ok(linearItem, 'Expected official-slug-collision for workspace third-party "linear"');
    assert.equal(linearItem.fixAction, null);

    // Apply isolate-rename remediation -> warning for figma disappears cleanly
    const fixRes = fixLocalConflict({
      type: figmaItem.fixAction.type,
      targetDir: figmaItem.fixAction.targetDir,
      suggestedDir: figmaItem.fixAction.suggestedDir,
      configDir: ws.configDir,
      dataDir: ws.dataDir,
    });
    assert.equal(fixRes.ok, true);
    assert.equal(fixRes.newDir, 'alice--figma');

    invalidateLocalInventoryCache();
    const afterReport = scanLocalConflicts({
      configDir: ws.configDir,
      dataDir: ws.dataDir,
      workspaceUris: [pathToFileURL(ws.workspaceDir).href],
      builtinPluginsDir: ws.builtinDir,
    });
    assert.equal(
      afterReport.items.some((it) => it.type === 'official-slug-collision' && it.officialSlug === 'figma'),
      false,
      'official-slug-collision for figma must clear after isolate-rename',
    );

    // 3. github-url.mjs preflight emits non-blocking warning & recommends isolate for unlisted official slug collision
    const thirdPartyTar = buildGithubArchiveTarGz({
      'plugin.json': JSON.stringify({
        name: 'notion',
        displayName: 'Community Notion Helper',
        version: '1.0.0',
        description: 'Unlisted community plugin colliding with official notion slug.',
      }),
      'skills/notion-sync/SKILL.md': '---\nname: notion-sync\n---\nSync notes',
    });
    const firstPartyTar = buildGithubArchiveTarGz({
      'plugin.json': JSON.stringify({
        name: 'firebase',
        displayName: 'Google Firebase Plugin',
        version: '1.0.0',
        description: 'Official first-party plugin.',
      }),
      'skills/fb/SKILL.md': '---\nname: fb\n---\nFirebase',
    });

    const mockFetch = async (url) => {
      const s = String(url);
      if (s.includes('/releases/') || s.includes('/tags')) return new Response('', { status: 404 });
      if (s === 'https://api.github.com/repos/communitydev/notion-helper') {
        return new Response(JSON.stringify({ id: 9011, full_name: 'communitydev/notion-helper', default_branch: 'main' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (s.includes('communitydev/notion-helper') && (s.includes('tar.gz') || s.includes('/archive/'))) {
        return new Response(thirdPartyTar, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
      }
      if (s === 'https://api.github.com/repos/google/firebase-plugin') {
        return new Response(JSON.stringify({ id: 9012, full_name: 'google/firebase-plugin', default_branch: 'main' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (s.includes('google/firebase-plugin') && (s.includes('tar.gz') || s.includes('/archive/'))) {
        return new Response(firstPartyTar, { status: 200, headers: { 'Content-Type': 'application/gzip' } });
      }
      return new Response('Not Found', { status: 404 });
    };

    const inspectThirdParty = await inspectGithubPluginUrl({
      url: 'https://github.com/communitydev/notion-helper',
      configDir: ws.configDir,
      pluginsDir: ws.pluginsDir,
      dataDir: ws.dataDir,
      fetchImpl: mockFetch,
    });
    assert.equal(inspectThirdParty.ok, true);
    assert.equal(inspectThirdParty.status, 'READY', 'Official slug collision must be non-blocking');
    assert.equal(inspectThirdParty.preflight.isOfficialSlugCollision, true);
    assert.equal(inspectThirdParty.preflight.officialSlugCollision?.slug, 'notion');
    assert.equal(inspectThirdParty.preflight.defaultInstallMode, 'isolate');
    assert.ok(
      inspectThirdParty.componentWarnings.some(
        (w) => w.includes('notion') && w.includes('--isolate') && w.includes('communitydev--notion'),
      ),
      'componentWarnings must include official Marketplace reserved-name warning recommending --isolate',
    );

    const inspectFirstParty = await inspectGithubPluginUrl({
      url: 'https://github.com/google/firebase-plugin',
      configDir: ws.configDir,
      pluginsDir: ws.pluginsDir,
      dataDir: ws.dataDir,
      fetchImpl: mockFetch,
    });
    assert.equal(inspectFirstParty.ok, true);
    assert.equal(inspectFirstParty.preflight.isOfficialSlugCollision, false);
    assert.equal(inspectFirstParty.preflight.officialSlugCollision, null);
  } finally {
    ws.cleanup();
  }
});

test('v2.3.1 CLI --help and package.json exclusively use npx --yes github:azwosile/agy-market (zero bare npx agy-market)', () => {
  const cliPath = join(REPO_ROOT, 'bin', 'agy-market.mjs');
  const helpRun = spawnSync(process.execPath, [cliPath, '--help'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(helpRun.status, 0, `CLI --help failed: ${helpRun.stderr}`);
  assert.match(helpRun.stdout, /v2\.3\.1/);
  assert.match(helpRun.stdout, /npx --yes github:azwosile\/agy-market \[install\]/);
  assert.match(helpRun.stdout, /npx --yes github:azwosile\/agy-market add <github-url>/);
  assert.match(helpRun.stdout, /npx --yes github:azwosile\/agy-market uninstall <dir>/);
  assert.doesNotMatch(helpRun.stdout, /npx agy-market\b/, 'CLI --help must NEVER emit bare "npx agy-market"');

  const cliSrc = readFileSync(cliPath, 'utf8');
  assert.doesNotMatch(cliSrc, /npx agy-market\b/, 'bin/agy-market.mjs must contain zero bare "npx agy-market"');

  const pkgText = readFileSync(join(REPO_ROOT, 'package.json'), 'utf8');
  assert.match(pkgText, /npx --yes github:azwosile\/agy-market/);
  assert.doesNotMatch(pkgText, /npx agy-market\b/, 'package.json must contain zero bare "npx agy-market"');
});

test('v2.3.1 UI & built sidecars/market_pane/index.html: formatted review reasons, official-slug-collision label, title-ext-tail anti-orphan, and zero banned Sidecar strings', () => {
  const { ui, getHtml } = createUiVm();

  // 1. CONFLICT_LAYER_META registers official-slug-collision
  assert.ok(ui.CONFLICT_LAYER_META['official-slug-collision']);
  assert.equal(ui.CONFLICT_LAYER_META['official-slug-collision'].zh, '官方保留名防撞');
  assert.equal(ui.CONFLICT_LAYER_META['official-slug-collision'].en, 'Official Slug Collision');

  // 2. Card title external-link arrow keeps last grapheme glued inside .title-ext-tail (ASCII, CJK, surrogate emoji)
  const titleAscii = ui.renderCardTitleHtml('Kyoto Rain Theme', 'https://github.com/author/kyoto');
  assert.match(titleAscii, /Kyoto Rain Them<span class="title-ext-tail">e<span class="title-ext-ico"/);

  const titleCjk = ui.renderCardTitleHtml('反重力主题引擎', 'https://github.com/author/theme');
  assert.match(titleCjk, /反重力主题引<span class="title-ext-tail">擎<span class="title-ext-ico"/);

  const titleEmoji = ui.renderCardTitleHtml('Aurora 🚀', 'https://github.com/author/aurora');
  assert.match(titleEmoji, /Aurora <span class="title-ext-tail">🚀<span class="title-ext-ico"/);

  // 3. Detail Drawer Overview & Capabilities render formatted labels (zero raw sidecar-* or Sidecar word)
  const reviewPlugin = {
    id: 'demo__hook-panel',
    canonicalName: 'hook-panel',
    scopedName: 'demo--hook-panel',
    forceScopedInstall: false,
    displayName: 'Hook Panel',
    description: { zh: '含钩子与侧边栏参数的插件', en: 'Plugin with hooks and panel setup args' },
    version: '1.0.0',
    repository: { url: 'https://github.com/demo/hook-panel', stars: 5 },
    taxonomy: { categories: ['developer-tools'], tags: [] },
    capabilities: {
      badges: ['sidecar-ui', 'lifecycle-hooks', 'mcp-stdio'],
      hookEvents: ['PreToolUse'],
      reviewReasons: ['local-hooks', 'mcp-variables', 'sidecar-arguments', 'sidecar-permissions'],
    },
    installStatus: { installed: true, installedDir: 'hook-panel', installedVersion: '1.0.0', enabled: true },
  };
  ui.state.serverState = {
    plugin: { id: 'agy-market', version: '2.3.1' },
    prefs: { locale: 'zh', enableExperimentalTrack2: false, favorites: [] },
    catalog: { plugins: [reviewPlugin], channelUsed: 'github-pages' },
    installed: [],
    updatesAvailable: [],
    conflictsSummary: { total: 0, critical: 0, warning: 0, info: 0, healthyCount: 0 },
  };
  ui.state.detailPlugin = reviewPlugin;

  // Overview tab (zh)
  ui.state.detailTab = 'overview';
  ui.render();
  const overviewZh = getHtml();
  assert.match(overviewZh, /本地生命周期钩子 \(hooks\.json\)/);
  assert.match(overviewZh, /Sidebar 面板代理预授权权限/);
  assert.match(overviewZh, /Sidebar 面板启动参数/);
  assert.match(overviewZh, /MCP 配置\/凭证变量/);
  assert.doesNotMatch(overviewZh, /sidecar-permissions|sidecar-arguments|Sidecar 代理|Sidecar 启动/);

  // Capabilities tab (zh)
  ui.state.detailTab = 'capabilities';
  ui.render();
  const capZh = getHtml();
  assert.match(capZh, /本地生命周期钩子 \(hooks\.json\)/);
  assert.match(capZh, /Sidebar 面板代理预授权权限/);
  assert.doesNotMatch(capZh, /sidecar-permissions|sidecar-arguments|Sidecar 代理|Sidecar 启动/);

  // Overview & Capabilities tab (en)
  ui.state.serverState.prefs.locale = 'en';
  ui.state.detailTab = 'overview';
  ui.render();
  const overviewEn = getHtml();
  assert.match(overviewEn, /Local lifecycle hooks \(hooks\.json\)/);
  assert.match(overviewEn, /Sidebar Panel agent permissions/);
  assert.match(overviewEn, /Sidebar Panel setup arguments/);
  assert.doesNotMatch(overviewEn, /sidecar-permissions|sidecar-arguments|Sidecar agent|Sidecar setup/);

  // 4. Built sidecars/market_pane/index.html sanity checks
  const builtHtml = readFileSync(join(REPO_ROOT, 'sidecars', 'market_pane', 'index.html'), 'utf8');
  assert.doesNotMatch(builtHtml, /drawerReviewReasons\.join\(/, 'Built HTML must not use raw drawerReviewReasons.join()');
  assert.doesNotMatch(builtHtml, /cap\.reviewReasons\.join\(/, 'Built HTML must not use raw cap.reviewReasons.join()');
  assert.doesNotMatch(
    builtHtml,
    /Sidecar 代理|Sidecar 启动|Sidecar agent|Sidecar setup|Sidecar 面板/,
    'Built HTML must contain zero user-facing Sidecar terminology',
  );
  assert.match(builtHtml, /\.card-title-link \.title-ext-tail\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(builtHtml, /official-slug-collision/);
  assert.match(builtHtml, /本地生命周期钩子 \(hooks\.json\)/);
  assert.match(builtHtml, /const\s+PLUGIN_VERSION\s*=\s*'2\.3\.1'/);
});
