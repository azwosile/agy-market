// Visual AGY Market Sidebar Application (`src/ui/app.mjs`).
// Zero external dependencies; bundled into `sidecars/market_pane/index.html` by `scripts/build.mjs`.

import {
  CAPABILITY_BADGE_SPECS,
  CATEGORY_LABELS,
  PLUGIN_VERSION,
  formatBadgeLabel,
} from '../shared/constants.mjs';
import { formatReviewReasonList } from '../shared/activation.mjs';
import { sortCatalogPlugins } from '../shared/ranking.mjs';
import { compareSemver, isNewerVersion, stripLeadingV } from '../shared/semver.mjs';
import { BRAND_LOGO_SVG, badgeIcon, icon } from './icons.mjs';
import { escapeHtml, renderSafeMarkdown } from './markdown.mjs';

function stripV(raw) {
  return typeof stripLeadingV === 'function'
    ? stripLeadingV(raw)
    : String(raw ?? '').trim().replace(/^v+/i, '');
}

function formatV(ver) {
  const cleaned = stripV(ver);
  if (!cleaned || cleaned === '?') return '?';
  return `v${cleaned}`;
}

function renderCardVersion(from, to = '', commitDelta = '') {
  const full = formatV(from) + (to ? ' → ' + formatV(to) : '') + commitDelta;
  const compact = full.replace(/(v\d+\.\d+\.\d+)-git\.\d{14}\.[0-9a-f]{7,40}\b/gi, '$1 · git');
  return `<span class="${to || commitDelta ? 'version-delta' : 'version-tag'}" title="${escapeHtml(full)}">${escapeHtml(compact)}</span>`;
}

const SELF_OFFER_DISMISSED_KEY = 'agy-market-self-offer-dismissed';
const FAVS_SHELF_COLLAPSED_KEY = 'agy-market-favs-shelf-collapsed';
const SHOW_IGNORED_CONFLICTS_KEY = 'agy-market-show-ignored-conflicts';
const SUBMIT_PLUGIN_GUIDE_URL =
  'https://github.com/azwosile/agy-market-catalog/blob/main/docs/SUBMISSION_GUIDE.md';
const ASAR_LABEL = ['app', 'asar'].join('.');
const SELF_FALLBACK_DESC = Object.freeze({
  zh: 'Google Antigravity 社区插件市场侧边栏，支持镜像下载校验、本地冲突检查与一键安装更新。',
  en: 'Community plugin marketplace Sidebar panel & CLI for Google Antigravity with SHA-256 archive verification, conflict checks, and one-click updates.',
});
const STALE_SELF_DESC_RE = new RegExp(
  [
    ['\u96f6', '\\s*', 'token'].join(''),
    ['0', '\\s*', 'token'].join(''),
    ['zero', '-', 'token'].join(''),
    '\u9632\u7be1\u6539',
  ].join('|'),
  'i',
);

function readStorage(key, fallback = '') {
  try {
    return window.localStorage?.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null || value === undefined || value === '') {
      window.localStorage?.removeItem(key);
    } else {
      window.localStorage?.setItem(key, String(value));
    }
  } catch {
    /* storage unavailable */
  }
}

const CATEGORY_ACCENTS = Object.freeze({
  'monitoring-quota': { a1: '#06b6d4', a2: '#3b82f6' },
  'context-cache': { a1: '#14b8a6', a2: '#6366f1' },
  'ui-themes': { a1: '#a855f7', a2: '#ec4899' },
  'agents-reasoning': { a1: '#8b5cf6', a2: '#f43f5e' },
  'developer-tools': { a1: '#6366f1', a2: '#06b6d4' },
  'mcp-integrations': { a1: '#f59e0b', a2: '#f97316' },
  'skills-workflows': { a1: '#10b981', a2: '#34d399' },
  productivity: { a1: '#38bdf8', a2: '#14b8a6' },
  'data-science': { a1: '#3b82f6', a2: '#8b5cf6' },
  'cloud-devops': { a1: '#06b6d4', a2: '#3b82f6' },
  'creative-media': { a1: '#ec4899', a2: '#f97316' },
  'writing-knowledge': { a1: '#8b5cf6', a2: '#38bdf8' },
  automation: { a1: '#eab308', a2: '#10b981' },
  security: { a1: '#f43f5e', a2: '#f59e0b' },
  other: { a1: '#6366f1', a2: '#38bdf8' },
});

const CONFLICT_LAYER_META = Object.freeze({
  'duplicate-plugin-name': {
    zh: '同名插件冲突',
    en: 'Duplicate Plugin Name',
    descZh: '检测跨作用域相同 plugin.json.name 导致的加载冲突',
    descEn: 'Detects duplicate plugin.json.name across scopes',
  },
  'windows-symlink-ignored': {
    zh: 'Windows 符号链接失效',
    en: 'Windows Symlink Ignored',
    descZh: '检测被 Antigravity 宿主跳过的 Junction / 符号链接目录',
    descEn: 'Detects NTFS symlinks/junctions skipped by Antigravity on Windows',
  },
  'mcp-collision': {
    zh: 'MCP 服务名冲突',
    en: 'MCP Server Collision',
    descZh: '检测插件与全局 mcp_config.json 间重名或通用服务名',
    descEn: 'Detects overlapping or generic bare MCP server keys',
  },
  'skill-shadowing': {
    zh: 'Skill 技能覆盖',
    en: 'Skill Shadowing',
    descZh: '检测多插件或全局 skills/ 中同名 SKILL.md 重名覆盖',
    descEn: 'Detects duplicate SKILL.md names shadowing across plugins',
  },
  'agent-shadowing': {
    zh: 'Subagent 重名覆盖',
    en: 'Subagent Shadowing',
    descZh: '检测自定义 Subagent 与内置或其他插件代理名冲突',
    descEn: 'Detects subagent filename/name collisions across plugins',
  },
  'host-enhancement-overlap': {
    zh: '宿主界面增强叠加',
    en: 'Host Enhancement Overlap',
    descZh: `检测多个启用插件同时使用 ${ASAR_LABEL} 或 CDP 界面增强`,
    descEn: `Detects >=2 active plugins sharing ${ASAR_LABEL} or CDP skins`,
  },
  'official-slug-collision': {
    zh: '官方保留名防撞',
    en: 'Official Slug Collision',
    descZh: '检测第三方插件是否命中 Antigravity 官方 Marketplace 保留标识',
    descEn: 'Detects third-party plugins colliding with Antigravity official Marketplace reserved slugs',
  },
});

const state = {
  prefsSaving: false, // true only while a /api/prefs request is in flight (Track 2 toggle lock)
  visibleLimit: 48, // incremental Discover page window
  discoverFilterKey: '',
  catalogError: '',
  detailReadmeError: '',
  loading: false, // loadState(false) sets loading=true synchronously on boot; default false keeps idle VM harnesses unlocked
  busyId: '',
  togglingDir: '',
  fixingKey: '',
  removingDir: '',
  activeTab: 'discover', // 'discover' | 'favorites' | 'installed' | 'conflicts' | 'sources'
  search: '',
  category: 'all',
  themeSubFilter: 'all', // 'all' | 'native-theme' | 'wallpapers' (active under category === 'ui-themes')
  sortBy: 'recommended', // 'recommended' | 'stars' | 'updated' | 'name'
  heroPluginsExpanded: false,

  // Favorites state (synced with `prefs.favorites` via `POST /api/favorites`)
  favorites: [],
  favoritesShelfCollapsed: readStorage(FAVS_SHELF_COLLAPSED_KEY, '0') === '1',
  favoritesSearch: '',
  favoritesSortBy: 'added', // 'added' | 'stars' | 'name'

  // Installed view live search & status filter
  installedSearch: '',
  installedFilter: 'all', // 'all' | 'enabled' | 'disabled' | 'updatable'

  serverState: null,
  initialUiStamp: '',
  workspaceUris: [],

  // Auto update check state (`GET /api/updates?force=0|1`)
  updates: {
    loading: false,
    checkedAt: '',
    items: [],
    selfUpdate: null,
    rateLimited: false,
    warnings: [],
    error: '',
  },
  verifiedLatestDirs: new Set(),
  dismissedSelfVersion: readStorage(SELF_OFFER_DISMISSED_KEY, ''),
  selfUpdateBusy: false,
  selfChangelogModal: false,
  scrolledStuck: false,

  // Local conflict check state (`GET /api/conflicts`)
  conflicts: {
    loading: false,
    loaded: false,
    data: null, // { ok, checkedAt, summary, items }
    error: '',
  },
  showIgnoredConflicts: readStorage(SHOW_IGNORED_CONFLICTS_KEY, '0') === '1',
  ignoringConflictId: '',
  chipStripScrollLeft: 0,
  headerNavScrollLeft: 0,

  // Dismissible Smart Restart / Reload Banner (shown ONLY after a completed install/update/uninstall/toggle)
  restartBanner: null, // null | { level: 'host-restart'|'reload-pane', operation: 'install'|'update'|'uninstall'|'toggle', plugins: string[], reasons: string[] }

  // Dismissible Tier-0 Opt-In Public-Repo Nomination Banner (zero PII; shown only after unlisted public GitHub URL install)
  nominationBanner: null, // null | { displayName, repo, pluginRoot, issueUrl }

  // Prominent Red Error Alert Banner (shown whenever install / update / update-all / self-update / uninstall fails)
  errorBanner: null, // null | { title, items: [{ pluginName, message }], retryAction }

  // Batch update state (`POST /api/update-all`)
  batchUpdating: false,
  batchTargetIds: [],
  batchResults: null,
  batchResultsAutoClose: null, // null | { active: boolean, paused: boolean, delayMs: number }

  // Reconnect overlay after `POST /api/self-update`
  reconnecting: null,

  // Slide-over detail drawer
  detailPlugin: null,
  detailTab: 'overview', // 'overview' | 'changelog' | 'capabilities' | 'discuss'
  detailReadme: '',
  detailReadmeLoading: false,
  detailReadmeLocale: 'zh',
  detailReadmeIsZh: false,
  discussionsCache: {},

  // Modals
  githubUrlModal: null, // null | { phase, url, inspectToken, selectedPluginRoot, installMode, confirmEscalation, inspectResult, subpathCandidates, error }
  conflictModal: null,
  escalationModal: null,
  removeConfirmModal: null, // null | { dir, displayName, version, isFavorited, removeFavorite }

  // Clean Feedback Toast
  toast: null, // null | { message, subtext?, tone }
  copiedKey: '',
  focusTokenField: false,
  focusGithubUrlInput: false,
};

const DISCOVER_PAGE_SIZE = 48;
const BATCH_RESULTS_AUTO_CLOSE_MS = 8000;

let toastTimer = null;
let batchResultsAutoCloseTimer = null;
let reconnectTimer = null;
let updatesRequestSeq = 0;
let readmeRequestSeq = 0;
let githubInspectSeq = 0;
let stateRequestSeq = 0;
// A workspace refresh can supersede the opening request while the host resolves its workspace URIs.
let panelOpening = ''; // '' | 'pending' | 'requested'
let prefsRequestSeq = 0;
let prefsInFlight = 0;
let credentialSavesInFlight = 0;
let refreshAfterPrefs = false;
const prefsLastSeq = Object.create(null);
let lastForcedUpdatesAt = 0;
let loadMoreObserver = null;
let chipStripResizeObserver = null;
let headerNavResizeObserver = null;
let lastFiltered = { key: '', pluginsRef: null, totalLen: 0, plugins: null };
let searchDebounceTimer = null;
let isComposingSearch = false;
let lastRenderedTab = 'discover';
let lastDrawerKey = '';

function isSelfBannerVisible() {
  const su = state.updates.selfUpdate;
  if (!su) return false;
  const selfLoc = getGlobalInstalledByDirMap().get('agy-market') || null;
  const fromV = stripV(selfLoc?.version || state.serverState?.plugin?.version || su.installedVersion || '');
  const toV = stripV(su.latestVersion || '');
  if (!toV || !fromV || toV === '?' || fromV === '?' || !isNewerVersion(toV, fromV)) return false;
  return !state.dismissedSelfVersion || String(state.dismissedSelfVersion) !== String(su.latestVersion || '');
}

function isUpdateCheckBusy() {
  return Boolean(state.updates.loading || state.loading);
}

function isPluginMutationBusy() {
  return Boolean(
    state.busyId ||
      state.batchUpdating ||
      state.selfUpdateBusy ||
      state.removingDir ||
      state.togglingDir ||
      state.fixingKey ||
      (state.githubUrlModal && state.githubUrlModal.phase === 'installing'),
  );
}

function isUpdateActionLocked() {
  return isUpdateCheckBusy() || isPluginMutationBusy();
}

function getBootToken() {
  const params = new URLSearchParams(window.location.search);
  return params.get('token') || window.__SIDECAR_BOOT__?.token || '';
}

function getFetchImpl() {
  return (
    window.sidecar?.__marketFetch ||
    window.sidecar?.fetch?.bind(window.sidecar) ||
    window.fetch.bind(window)
  );
}

// Keep backend diagnostics stable for CLI callers while presenting actionable UI messages.
const apiErrorMessages = {
  ERR_EMPTY_URL: ['请粘贴 GitHub 仓库链接。', 'Paste a GitHub repository URL.'],
  ERR_INVALID_URL: ['请输入完整的 GitHub HTTPS 链接。', 'Enter a complete GitHub HTTPS URL.'],
  ERR_UNSUPPORTED_URL_HOST: ['请使用 github.com 或 codeload.github.com 的 HTTPS 链接。', 'Use an HTTPS URL on github.com or codeload.github.com.'],
  ERR_INVALID_GITHUB_REPO_URL: ['链接须包含仓库所有者和仓库名。', 'Include the repository owner and name in the URL.'],
  ERR_INVALID_GITHUB_OWNER: ['请检查链接中的 GitHub 所有者名称。', 'Check the GitHub owner name in the URL.'],
  ERR_INVALID_GITHUB_REPO: ['请检查链接中的 GitHub 仓库名。', 'Check the GitHub repository name in the URL.'],
  ERR_INVALID_CODELOAD_URL: ['请粘贴仓库主页或完整的 tar.gz 下载链接。', 'Paste the repository homepage or a complete tar.gz download URL.'],
  ERR_UNSUPPORTED_ARCHIVE_FORMAT: ['请改用仓库主页、.tar.gz 或 .tgz 链接。', 'Use the repository homepage or a .tar.gz or .tgz archive.'],
  ERR_UNSUPPORTED_GITHUB_URL_PATH: ['请使用仓库主页、插件子目录或发行归档链接。', 'Use the repository homepage, a plugin subdirectory, or a release archive URL.'],
  ERR_GITHUB_REPO_NOT_FOUND: ['仓库不存在或无法访问。私有仓库需要在设置中配置有读取权限的 GitHub Token。', 'Repository not found or inaccessible. For a private repository, configure a GitHub token with read access in Settings.'],
  ERR_HOST_DISABLED: [
    '该插件在 Antigravity 宿主「Plugins (Customizations) > Installed」中被禁用（或因声明了变量/权限正等待宿主审核），请先在宿主中启用。',
    'This plugin is disabled or awaiting host review in Antigravity Plugins (Customizations) > Installed. Review and enable it there first.',
  ],
  ERR_DOWNLOAD_TOO_LARGE: ['下载文件超过了配置的大小上限。', 'The download exceeds the configured size limit.'],
  ERR_NOT_GZIP_ARCHIVE: ['下载内容不是有效的 gzip 归档。请检查下载源。', 'The download is not a valid gzip archive. Check the download source.'],
  ERR_NO_TARBALL_URL: ['目录条目缺少归档下载链接。', 'The catalog entry has no archive download URL.'],
  ERR_MISSING_EXPECTED_SHA256: ['目录条目缺少有效的 SHA-256 校验值。', 'The catalog entry has no valid SHA-256 digest.'],
  INTEGRITY_SHA256_MISMATCH: ['归档的 SHA-256 校验失败，安装已中止。', 'The archive failed SHA-256 verification. Installation stopped.'],
  ERR_TARBALL_DOWNLOAD_FAILED: ['归档下载失败，请检查网络和下载源。', 'Archive download failed. Check your network and download source.'],
  ERR_GITHUB_DOWNLOAD_FAILED: ['无法下载 GitHub 归档，请检查网络、访问权限与版本。', 'Could not download the GitHub archive. Check network access, repository permissions and the selected revision.'],
  ERR_INVALID_INSPECT_TOKEN: ['请重新预检仓库，再继续安装。', 'Inspect the repository again before installing.'],
  ERR_INSPECT_TOKEN_EXPIRED: ['预检已过期，请重新预检。', 'The inspection expired. Inspect the repository again.'],
  ERR_CANNOT_REPLACE_SELF: ['市场本体只能从官方来源更新。请为其他插件选择隔离安装。', 'Only official updates can replace AGY Market. Choose an isolated install for another plugin.'],
  ERR_PLUGIN_NOT_FOUND: ['找不到所选插件，请刷新列表。', 'The selected plugin could not be found. Refresh the list.'],
  ERR_UNINSTALL_TARGET_CHANGED: ['待卸载的本地副本已变化，请刷新后重新选择。', 'The local copy changed. Refresh Installed and select it again.'],
  ERR_TARGET_DIR_EXISTS: ['目标目录已被占用。请检查本地副本后重试。', 'The destination is occupied. Check the local copies before retrying.'],
  ERR_UPDATE_TARGET_MISMATCH: ['所选目录与插件来源不一致。请刷新已安装列表。', 'The selected directory and plugin source do not match. Refresh Installed.'],
  ERR_REPLACEMENT_TARGET_CHANGED: ['待替换的副本已变化，请重新预检并确认。', 'The copy to replace has changed. Review the conflict again.'],
  ERR_MUTATION_BUSY: ['已有插件操作正在进行，请稍后重试。', 'Another plugin operation is in progress. Try again when it finishes.'],
  ERR_PLUGIN_DISABLE_FAILED: [
    '无法停用该插件，插件文件可能正被后台进程占用或备份未完成。请关闭相关进程或重启 Antigravity 后重试。',
    'Could not disable the plugin because its files may be locked by a background process or the backup was incomplete. Close the holding process or restart Antigravity and retry.',
  ],
  ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE: [
    '插件目录仍被后台进程占用或处于待删除状态，请完全退出并重启 Antigravity 后再重新启用，停放副本未受损。',
    'The plugin directory is still locked by a background process or pending deletion. Quit and restart Antigravity completely before re-enabling; your parked copy is intact.',
  ],
};

function localizeApiError(result) {
  if (!result?.error) return;
  const codes = String(result.error).match(/\b(?:ERR_[A-Z0-9_]+|INTEGRITY_SHA256_MISMATCH)\b/g) || [];
  if (result.errorCode) codes.unshift(result.errorCode);
  // Download errors can wrap a specific integrity, size or format error.
  for (const code of codes.reverse()) {
    const message = apiErrorMessages[code];
    if (message) {
      result.errorCode ||= code;
      result.error = t(...message);
      return;
    }
  }
}

async function apiFetch(path, { method = 'GET', body = null } = {}) {
  const token = getBootToken();
  const headers = {};
  if (token) headers['X-Sidecar-Token'] = token;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const fn = getFetchImpl();
  const res = await fn(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  localizeApiError(data);
  if (Array.isArray(data?.results)) data.results.forEach(localizeApiError);
  if (!res.ok && !data.status && !Array.isArray(data.results)) {
    throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { code: data.errorCode });
  }
  return data;
}

function getLocale() {
  return state.serverState?.prefs?.locale === 'en' ? 'en' : 'zh';
}

function t(zh, en) {
  return getLocale() === 'en' ? en : zh;
}

function getScopeDisplay(scope) {
  const raw = String(scope || 'global').trim().toLowerCase() || 'global';
  if (raw === 'workspace') {
    return {
      raw: 'workspace',
      label: t('工作区', 'Workspace'),
      tooltip: t(
        '工作区插件：安装于当前工作区 .agents/plugins/，仅对当前项目生效；Antigravity v2.43+ 受限模式（Workspace Trust / Restricted Mode）下工作区插件会被暂停，直到信任该工作区',
        'Workspace plugin: installed in .agents/plugins/ for the current workspace only. In Antigravity v2.43+ Restricted Mode (Workspace Trust), workspace plugins stay paused until you trust the folder.',
      ),
      searchTerms: 'workspace 工作区 trust restricted',
    };
  }
  if (raw === 'builtin') {
    return {
      raw: 'builtin',
      label: t('内置', 'Built-in'),
      tooltip: t(
        '内置插件：由 Antigravity 宿主自带并统一维护',
        'Built-in plugin: bundled and maintained by Antigravity host',
      ),
      searchTerms: 'builtin built-in 内置',
    };
  }
  if (raw === 'global') {
    return {
      raw: 'global',
      label: t('全局', 'Global'),
      tooltip: t(
        '全局插件：安装于 ~/.gemini/config/plugins/，对所有工作区生效',
        'Global plugin: installed in ~/.gemini/config/plugins/ for all workspaces',
      ),
      searchTerms: 'global 全局',
    };
  }
  return {
    raw,
    label: raw,
    tooltip: '',
    searchTerms: raw,
  };
}

function hasCjk(str) {
  return /[\u4e00-\u9fff]/.test(String(str || ''));
}

function isSafeHttpUrl(url) {
  const s = String(url || '').trim();
  return /^https?:\/\/[^\s]+$/i.test(s);
}

function renderToastHtml() {
  if (!state.toast) return '';
  const toastTone = state.toast.tone || 'info';
  const isToastErr = toastTone === 'danger' || toastTone === 'error' || toastTone === 'err';
  const toastIco = isToastErr
    ? icon('alertTriangle', 14, 'toast-lead-ico')
    : toastTone === 'ok'
      ? icon('checkCircle', 14, 'toast-lead-ico')
      : toastTone === 'warn'
        ? icon('alertCircle', 14, 'toast-lead-ico')
        : icon('info', 14, 'toast-lead-ico');
  return `<div class="toast-bar tone-${escapeHtml(toastTone)}" role="${isToastErr ? 'alert' : 'status'}">
      <div class="toast-copy">
        <span class="toast-lead-row">${toastIco}<span>${escapeHtml(state.toast.message)}</span></span>
        ${state.toast.subtext ? `<span class="toast-sub">${escapeHtml(state.toast.subtext)}</span>` : ''}
      </div>
      <div class="toast-actions">
        <button type="button" class="icon-btn is-square" data-action="dismiss-toast" title="${escapeHtml(t('关闭', 'Dismiss'))}">${icon('close', 12)}</button>
      </div>
    </div>`;
}

function ensureToastHost() {
  let host = document.getElementById?.('toast-host') || null;
  if (!host && document.body && typeof document.createElement === 'function' && typeof document.body.appendChild === 'function') {
    host = document.createElement('div');
    host.id = 'toast-host';
    host.className = 'toast-host';
    host.setAttribute?.('aria-live', 'polite');
    document.body.appendChild(host);
  }
  if (host && !host.__agyToastDelegated && typeof host.addEventListener === 'function') {
    host.__agyToastDelegated = true;
    host.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('[data-action="dismiss-toast"]');
      if (!btn) return;
      state.toast = null;
      renderToast();
    });
  }
  return host;
}

/** Update or clear the dedicated `#toast-host` node without triggering a full `render()`. */
function renderToast() {
  const host = ensureToastHost();
  if (!host) return false;
  host.innerHTML = renderToastHtml();
  return true;
}

function clearBatchResultsAutoCloseTimer() {
  if (batchResultsAutoCloseTimer !== null && typeof clearTimeout === 'function') {
    clearTimeout(batchResultsAutoCloseTimer);
  }
  batchResultsAutoCloseTimer = null;
}

function dismissBatchResults() {
  clearBatchResultsAutoCloseTimer();
  state.batchResults = null;
  state.batchResultsAutoClose = null;
}

function scheduleBatchResultsAutoClose(delayMs = BATCH_RESULTS_AUTO_CLOSE_MS) {
  clearBatchResultsAutoCloseTimer();
  if (!Array.isArray(state.batchResults) || state.batchResults.length === 0) {
    state.batchResultsAutoClose = null;
    return;
  }
  const allSucceeded = state.batchResults.every((r) => Boolean(r && r.ok));
  if (!allSucceeded) {
    state.batchResultsAutoClose = null;
    return;
  }
  state.batchResultsAutoClose = { active: true, paused: false, delayMs };
  if (typeof setTimeout === 'function') {
    batchResultsAutoCloseTimer = setTimeout(() => {
      batchResultsAutoCloseTimer = null;
      if (state.batchResultsAutoClose && !state.batchResultsAutoClose.paused) {
        state.batchResults = null;
        state.batchResultsAutoClose = null;
        render();
      }
    }, delayMs);
  }
}

function pauseBatchResultsAutoClose() {
  if (!state.batchResultsAutoClose || state.batchResultsAutoClose.paused) return;
  clearBatchResultsAutoCloseTimer();
  state.batchResultsAutoClose = { ...state.batchResultsAutoClose, active: false, paused: true };
  const hintEl = document.querySelector?.('.batch-results-hint');
  if (hintEl) {
    hintEl.textContent = t('已暂停自动关闭', 'Auto-close paused');
    hintEl.classList?.add?.('is-paused');
  }
}

function showToast(message, { subtext = '', tone = 'info', durationMs = 5000 } = {}) {
  state.toast = { message, subtext, tone };
  renderToast();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (state.toast?.message === message) {
      state.toast = null;
      renderToast();
    }
  }, durationMs);
}

function setErrorBanner({ title = '', items = [], retryAction = null } = {}) {
  const cleanItems = (Array.isArray(items) ? items : [])
    .filter((it) => it && (it.message || it.pluginName))
    .map((it) => ({
      pluginName: String(it.pluginName || '').trim(),
      message: String(it.message || '').trim() || t('未知错误', 'Unknown error'),
    }));
  state.errorBanner = {
    title: title || t('操作未能完成', 'Operation Failed'),
    items: cleanItems,
    retryAction: retryAction || null,
  };
}

function syncFavoritesFromServerState() {
  const favs = state.serverState?.prefs?.favorites;
  if (Array.isArray(favs)) {
    state.favorites = [...new Set(favs.map((x) => String(x || '').trim()).filter(Boolean))];
  }
}

function getLocalFavoriteKey(loc, catEntry = null) {
  if (loc?.scope === 'global' && !catEntry && loc.receipt?.id && isFavoritedKey(loc.receipt.id) &&
      !state.serverState?.catalog?.plugins?.some(p => p.id === loc.receipt.id) &&
      matchesFavoriteSource(loc.receipt.id, loc.receipt.repositoryUrl || loc.repositoryUrl, loc.receipt.pluginRoot || loc.repositoryRoot)) return loc.receipt.id;
  if (loc?.favoriteKey && (loc.scope !== 'global' || !catEntry || isFavoritedKey(loc.favoriteKey))) return loc.favoriteKey;
  if (catEntry?.id) return String(catEntry.id);
  if (loc?.receipt?.id) return String(loc.receipt.id);
  return loc?.dir ? `local:${loc.dir}` : '';
}

function isFavoritedKey(key) {
  return Boolean(key && state.favorites.includes(key));
}

function isPluginDirFavorited(dir, extraFavKey = '') {
  if (extraFavKey && isFavoritedKey(extraFavKey)) return true;
  const cleanDir = String(dir || '').trim();
  if (!cleanDir) return false;
  const loc = getInstalledByDirMap().get(cleanDir) || null;
  if (loc?.favoriteKey && isFavoritedKey(loc.favoriteKey)) return true;
  const { byId: catById, byDir: catByDir } = getCatalogMaps();
  const catEntry = catalogEntryForInstalled(loc, catById, catByDir);
  if (catEntry?.id && isFavoritedKey(catEntry.id)) return true;
  if (loc?.receipt?.id && isFavoritedKey(loc.receipt.id)) return true;
  return false;
}

function isDirectGithubUpdateItem(upd) {
  if (!upd) return false;
  return (
    upd.updateChannel === 'github-upstream' ||
    upd.updateChannel === 'github-url' ||
    upd.source === 'github-release' ||
    upd.source === 'github-tag' ||
    upd.source === 'github-branch'
  );
}

function formatCategoryLabel(catId, locale = getLocale()) {
  const key = String(catId || '').trim();
  if (!key) return '';
  const entry = CATEGORY_LABELS[key];
  if (entry) return locale === 'en' ? entry.en || entry.zh || key : entry.zh || entry.en || key;
  return key;
}

function renderCategoryTagsHtml(categories = [], { maxCount = 2, clickable = false } = {}) {
  const list = (Array.isArray(categories) ? categories : []).filter(Boolean);
  if (!list.length) return '';
  const shown = maxCount > 0 ? list.slice(0, maxCount) : list;
  return shown
    .map((catId) => {
      const label = formatCategoryLabel(catId);
      const accent = CATEGORY_ACCENTS[catId] || CATEGORY_ACCENTS.other;
      const styleAttr = `style="--cat-dot:${accent.a1}"`;
      if (clickable) {
        return `<button type="button" class="cat-tag-pill is-clickable" ${styleAttr} data-action="category" data-category="${escapeHtml(catId)}" data-stop-card="1" title="${escapeHtml(t(`筛选分类：${label}`, `Filter by ${label}`))}"><span class="cat-tag-dot" aria-hidden="true"></span><span class="cat-tag-label">${escapeHtml(label)}</span></button>`;
      }
      return `<span class="cat-tag-pill" ${styleAttr}><span class="cat-tag-dot" aria-hidden="true"></span><span class="cat-tag-label">${escapeHtml(label)}</span></span>`;
    })
    .join('');
}

function getUiBadgeSpec(badgeId) {
  const base = CAPABILITY_BADGE_SPECS[badgeId] || { tone: 'subtle', descZh: badgeId, descEn: badgeId };
  if (badgeId === 'sidecar-ui') {
    return {
      ...base,
      zh: 'Sidebar 侧边栏',
      en: 'Sidebar Panel',
      descZh: '在右侧 Sidebar 辅助栏提供可视化交互界面。',
      descEn: 'Provides a visual interactive panel in the right Sidebar.',
    };
  }
  if (badgeId === 'declarative-only') {
    return {
      ...base,
      zh: '纯声明式技能',
      en: 'Declarative Skill',
    };
  }
  return base;
}

function formatRelativeTime(isoStr) {
  if (!isoStr) return '';
  const ts = Date.parse(isoStr);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t('刚刚', 'just now');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t(`${diffMin} 分钟前`, `${diffMin}m ago`);
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t(`${diffHr} 小时前`, `${diffHr}h ago`);
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return t(`${diffDay} 天前`, `${diffDay}d ago`);
  const diffMon = Math.floor(diffDay / 30);
  if (diffMon < 12) return t(`${diffMon} 个月前`, `${diffMon}mo ago`);
  const diffYr = Math.floor(diffMon / 12);
  return t(`${diffYr} 年前`, `${diffYr}y ago`);
}

function cleanBadgeText(badgeId, capabilities = {}) {
  if (badgeId === 'sidecar-ui') return t('Sidebar 侧边栏', 'Sidebar Panel');
  if (badgeId === 'declarative-only') return t('纯声明式技能', 'Declarative Skill');
  const raw = formatBadgeLabel(badgeId, capabilities, getLocale());
  return String(raw || badgeId).replace(/^[\u{1F300}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\uFE0F\s]+/u, '').trim();
}

function deriveDiscussionsUrl(repoUrl) {
  const clean = String(repoUrl || '').trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+$/i.test(clean)) {
    return `${clean}/discussions`;
  }
  return '';
}

function resolveCardAccent(pluginOrLocal, catEntry = null) {
  const cats = catEntry?.taxonomy?.categories || pluginOrLocal?.taxonomy?.categories || [];
  if (cats.length && CATEGORY_ACCENTS[cats[0]]) {
    return CATEGORY_ACCENTS[cats[0]];
  }
  const badges = (pluginOrLocal?.capabilities?.badges?.length ? pluginOrLocal.capabilities.badges : null) || catEntry?.capabilities?.badges || [];
  if (badges.includes('native-theme') || badges.includes('host-enhancement')) return CATEGORY_ACCENTS['ui-themes'];
  if (badges.includes('scheduled-automation')) return CATEGORY_ACCENTS.automation;
  if (badges.includes('mcp-stdio') || badges.includes('mcp-remote') || badges.includes('mcp-app')) return CATEGORY_ACCENTS['mcp-integrations'];
  if (badges.includes('sidecar-ui')) return CATEGORY_ACCENTS['developer-tools'];
  if (badges.includes('declarative-only')) return CATEGORY_ACCENTS['skills-workflows'];
  return CATEGORY_ACCENTS.other;
}

function hasAppAsarCapability(...objs) {
  for (const obj of objs) {
    if (!obj || typeof obj !== 'object') continue;
    if (obj.requiresPatchScript === true || obj.activation?.requiresPatchScript === true) {
      return true;
    }
    const kinds = Array.isArray(obj.hostEnhancementKind)
      ? obj.hostEnhancementKind
      : Array.isArray(obj.capabilities?.hostEnhancementKind)
        ? obj.capabilities.hostEnhancementKind
        : Array.isArray(obj.receipt?.grantedCapabilities?.hostEnhancementKind)
          ? obj.receipt.grantedCapabilities.hostEnhancementKind
          : [];
    if (kinds.some((k) => String(k || '').toLowerCase() === 'app-asar')) {
      return true;
    }
  }
  return false;
}

function buildAsarPatchGuidanceText(operation = 'install') {
  if (operation === 'update') {
    return {
      zh: `修改 ${ASAR_LABEL} 的插件需按插件文档运行其自带补丁脚本（如 node setup.cjs）后再重启 Antigravity；在市场更新此类插件后，请重新运行补丁脚本并重启客户端以同步注入的客户端代码。`,
      en: `Plugins modifying ${ASAR_LABEL} require running their bundled patch script (e.g. node setup.cjs per plugin docs) before restarting Antigravity. After updating in AGY Market, re-run the patch script and restart Antigravity to sync injected client code.`,
    };
  }
  return {
    zh: `修改 ${ASAR_LABEL} 需先按插件文档运行其自带补丁脚本（如 node setup.cjs）后再重启 Antigravity；后续在市场更新该插件后，也需重新运行补丁脚本并重启客户端以同步注入的客户端代码。`,
    en: `Modifying ${ASAR_LABEL} requires running the plugin's bundled patch script (e.g. node setup.cjs per plugin docs) before restarting Antigravity; after updating it in AGY Market, re-run the patch script and restart Antigravity to sync injected client code.`,
  };
}

function resolvePluginLocalDirPath(dir, loc = null) {
  const cleanDir = String(dir || loc?.dir || '').trim();
  if (!cleanDir) return '';
  if (loc?.path) return String(loc.path);
  const pluginsDir = String(state.serverState?.paths?.pluginsDir || '').trim();
  if (pluginsDir) {
    const sep = pluginsDir.includes('\\') && !pluginsDir.includes('/') ? '\\' : '/';
    return `${pluginsDir.replace(/[\\/]+$/, '')}${sep}${cleanDir}`;
  }
  return `~/.gemini/config/plugins/${cleanDir}`;
}

function resolveActivationInfo(sourceObj, capabilitiesFallback = {}, { operation = 'update', installedDir = '' } = {}) {
  const act = sourceObj?.activation;
  const cap = sourceObj?.capabilities || capabilitiesFallback || {};
  const badges = Array.isArray(cap.badges) ? cap.badges : [];
  const hostKinds = Array.isArray(cap.hostEnhancementKind)
    ? cap.hostEnhancementKind.map((k) => String(k || '').toLowerCase())
    : [];
  const reviewReasons = Array.isArray(cap.reviewReasons) ? cap.reviewReasons.filter(Boolean) : [];
  const hasAsar = Boolean(act?.requiresPatchScript || hostKinds.includes('app-asar'));
  const custUri = installedDir ? `customization://${installedDir}` : act?.customizationUri || 'customization://<dir>';

  if (act && typeof act === 'object' && act.level) {
    if (!hasAsar || operation === 'uninstall') return act;
    const patchText = buildAsarPatchGuidanceText(operation);
    const hasPatchHintZh = /setup\.cjs|补丁脚本/.test(String(act.reasonZh || ''));
    const hasPatchHintEn = /setup\.cjs|patch script/i.test(String(act.reasonEn || ''));
    return {
      ...act,
      requiresPatchScript: true,
      reasonZh: hasPatchHintZh ? act.reasonZh : patchText.zh,
      reasonEn: hasPatchHintEn ? act.reasonEn : patchText.en,
    };
  }

  if (hasAsar) {
    const patchText = buildAsarPatchGuidanceText(operation);
    return {
      level: 'host-restart',
      requiresPatchScript: true,
      reasonZh: patchText.zh,
      reasonEn: patchText.en,
    };
  }
  if (hostKinds.includes('cdp') || badges.includes('host-enhancement')) {
    return {
      level: 'host-restart',
      reasonZh: '包含 CDP 界面增强，更新后需带调试端口重启 Antigravity 客户端生效',
      reasonEn: 'Uses CDP UI enhancement; restart Antigravity with debug port to apply',
    };
  }
  if (operation !== 'uninstall' && operation !== 'disable' && reviewReasons.length > 0) {
    const labelsZh = formatReviewReasonList(reviewReasons, 'zh');
    const labelsEn = formatReviewReasonList(reviewReasons, 'en');
    return {
      level: 'needs-review',
      needsHostReview: true,
      reviewReasons,
      customizationUri: custUri,
      reasonZh: `该插件声明了 ${labelsZh}，Antigravity 将先在 Plugins > Installed（${custUri}）中等待你审核启用`,
      reasonEn: `This plugin declares ${labelsEn}; Antigravity holds it in Plugins > Installed (${custUri}) until you review and enable it`,
    };
  }
  if (
    badges.includes('sidecar-ui') ||
    badges.includes('scheduled-automation') ||
    badges.includes('mcp-stdio') ||
    badges.includes('mcp-remote') ||
    badges.includes('lifecycle-hooks')
  ) {
    return {
      level: 'reload-pane',
      reasonZh: '包含 Sidebar 侧边栏、定时自动化、MCP 进程或生命周期钩子，更新后建议重开侧边栏或刷新 MCP 连接',
      reasonEn: 'Includes Sidebar panel, scheduled automation, MCP server, or hooks; reopen Sidebar or refresh MCP',
    };
  }
  if (operation !== 'uninstall' && operation !== 'disable' && badges.includes('native-theme')) {
    return {
      level: 'instant',
      applyThemeGuide: true,
      reasonZh: '原生主题已安装就绪：请在 Plugins > Installed 点击主题卡片上的 Apply（或到 Settings > Appearance > Preset 切换预设）',
      reasonEn: 'Native theme ready: click Apply on the theme card in Plugins > Installed (or switch under Settings > Appearance > Preset)',
    };
  }
  return {
    level: 'instant',
    reasonZh: '纯声明式技能或规则，安装更新后即刻生效',
    reasonEn: 'Pure declarative skills/rules — active immediately after update',
  };
}

function maybeTriggerRestartBanner({
  pluginName = '',
  pluginDir = '',
  pluginId = '',
  operation = 'update',
  restartRequired = false,
  reloadRequired = false,
  retiredBinaries = [],
  lockedOnDisable = false,
  lockedOnRemove = false,
  activation = null,
  requiresPatchScript = false,
} = {}) {
  const hasRetired = Array.isArray(retiredBinaries) && retiredBinaries.length > 0;
  const isLocked = Boolean(lockedOnDisable || lockedOnRemove || hasRetired);
  const op = operation || 'update';
  const needsPatchScript = Boolean(op !== 'uninstall' && (requiresPatchScript || activation?.requiresPatchScript));
  let level = '';
  let reason = '';

  if (restartRequired || isLocked || needsPatchScript || activation?.level === 'host-restart') {
    level = 'host-restart';
    if (isLocked) {
      reason =
        (getLocale() === 'en' ? activation?.reasonEn : activation?.reasonZh) ||
        (op === 'uninstall'
          ? t(
              '插件清单已摘除，部分被后台进程占用的旧文件将在重启 Antigravity 客户端后自动回收清理。',
              'Manifest removed; locked files will be cleaned up automatically after restarting Antigravity.',
            )
          : t(
              'Windows 后台进程句柄占用（已安全退役旧二进制），重启 Antigravity 客户端后即可完全释放生效。',
              'Windows background binary handle lock detected; restart Antigravity to fully release and apply.',
            ));
    } else if (needsPatchScript) {
      const patchText = buildAsarPatchGuidanceText(op);
      const actReason = getLocale() === 'en' ? activation?.reasonEn : activation?.reasonZh;
      const hasPatchDetail = Boolean(
        actReason && (getLocale() === 'en' ? /setup\.cjs|patch script/i : /setup\.cjs|补丁脚本/).test(actReason),
      );
      reason = hasPatchDetail ? actReason : getLocale() === 'en' ? patchText.en : patchText.zh;
    } else {
      reason =
        (getLocale() === 'en' ? activation?.reasonEn : activation?.reasonZh) ||
        (op === 'uninstall'
          ? t(
              `已卸载涉及 ${ASAR_LABEL} 界面补丁或 CDP 宿主增强的插件，请重启 Antigravity 客户端以彻底释放残留状态。`,
              `Uninstalled plugin with ${ASAR_LABEL} or CDP host enhancements; restart Antigravity to release remaining state.`,
            )
          : t(
              `该插件涉及 ${ASAR_LABEL} 界面补丁或 CDP 调试端口宿主增强，请重启 Antigravity 客户端生效。`,
              `This plugin modifies ${ASAR_LABEL} or CDP host enhancements; restart Antigravity to apply.`,
            ));
    }
  } else if (activation?.level === 'needs-review' && op !== 'uninstall' && op !== 'disable') {
    level = 'needs-review';
    const custUri = pluginDir ? `customization://${pluginDir}` : activation?.customizationUri || 'customization://<dir>';
    reason =
      (getLocale() === 'en' ? activation?.reasonEn : activation?.reasonZh) ||
      t(
        `该插件声明了需宿主确认的参数或权限，请在 Antigravity 的 Plugins > Installed（${custUri}）完成审核并启用。`,
        `This plugin declares parameters or permissions held for host review. Open Plugins > Installed (${custUri}) to review and enable it.`,
      );
  } else if (reloadRequired || activation?.level === 'reload-pane') {
    level = 'reload-pane';
    reason =
      (getLocale() === 'en' ? activation?.reasonEn : activation?.reasonZh) ||
      (op === 'uninstall'
        ? t(
            '已卸载包含 Sidebar 侧边栏、MCP 服务或钩子的插件，建议关闭对应侧边栏或刷新 MCP 列表。',
            'Uninstalled plugin with Sidebar panel, MCP server, or hooks; close its Sidebar or refresh MCP.',
          )
        : t(
            '该插件包含 Sidebar 侧边栏、MCP 服务或钩子，建议重开对应侧边栏或刷新 MCP 列表。',
            'This plugin includes a Sidebar panel, MCP server, or hooks; reopen Sidebar or refresh MCP.',
          ));
  }

  if (!level) return null;

  const key = pluginDir || pluginId || pluginName;
  const pending = state.restartBanner?.pending || [];
  const previous = pending.find(item => item.key === key);
  const replace = op === 'disable' || op === 'uninstall' || !previous ||
    (needsPatchScript || (!previous.target && (level === 'host-restart' || previous.level !== 'host-restart')));
  if (replace) {
    const target = needsPatchScript && key ? {
      dir: pluginDir, id: pluginId, name: pluginName || key,
      path: pluginDir ? resolvePluginLocalDirPath(pluginDir, getInstalledByDirMap().get(pluginDir)) : '',
    } : null;
    const next = [...pending.filter(item => item.key !== key), { key, op, level, reason, pluginName, target }];
    const leading = next.find(item => item.target) || next.find(item => item.level === 'host-restart') || next[0];
    state.restartBanner = {
      pending: next, operation: leading.op, level: leading.level,
      plugins: [...new Set(next.map(item => item.pluginName).filter(Boolean))],
      reasons: [...new Set(next.map(item => item.reason).filter(Boolean))],
      patchTargets: next.map(item => item.target).filter(Boolean),
      requiresPatchScript: Boolean(leading.target),
    };
  }
  return { level, reason, requiresPatchScript: needsPatchScript };
}

function isSelfTarget(dir, id) {
  return dir ? dir === 'agy-market' : id === 'azwosile__agy-market';
}

function isSelfPluginIdentity(pluginOrCat, loc = null) {
  const scope = loc?.scope || pluginOrCat?.installStatus?.scope;
  return (!scope || scope === 'global') &&
    isSelfTarget(loc?.dir || pluginOrCat?.installStatus?.installedDir, pluginOrCat?.id);
}

function sanitizeSelfDescription(text, locale = getLocale()) {
  const s = String(text || '').trim();
  if (s && STALE_SELF_DESC_RE.test(s)) {
    return locale === 'en' ? SELF_FALLBACK_DESC.en : SELF_FALLBACK_DESC.zh;
  }
  return s;
}

function resolveCatalogDescription(plugin, locale = getLocale()) {
  const rawDesc =
    plugin?.description && typeof plugin.description === 'object'
      ? plugin.description[locale] || plugin.description.zh || plugin.description.en || ''
      : String(plugin?.description || '');
  return isSelfPluginIdentity(plugin) ? sanitizeSelfDescription(rawDesc, locale) : rawDesc;
}

function resolveInstalledDescription(loc, catEntry) {
  const locale = getLocale();
  const catDescObj = catEntry && typeof catEntry.description === 'object' ? catEntry.description : null;
  const catZh = catDescObj ? String(catDescObj.zh || '').trim() : '';
  const catEn = catDescObj
    ? String(catDescObj.en || '').trim()
    : typeof catEntry?.description === 'string'
      ? catEntry.description.trim()
      : '';
  const locDesc = String(loc?.description || '').trim();

  let resolved = '';
  if (locale === 'zh') {
    if (catZh) resolved = catZh;
    else if (locDesc && hasCjk(locDesc)) resolved = locDesc;
    else if (locDesc) resolved = locDesc;
    else resolved = catEn;
  } else {
    resolved = catEn || locDesc || catZh;
  }

  return isSelfPluginIdentity(catEntry, loc) ? sanitizeSelfDescription(resolved, locale) : resolved;
}

function getGlobalInstalledByDirMap() {
  const byDir = new Map();
  for (const loc of state.serverState?.installed || []) {
    if (loc && loc.dir && loc.scope === 'global') {
      byDir.set(loc.dir, loc);
    }
  }
  return byDir;
}

function isLocalPluginUpdateManagedExternally(loc) {
  if (!loc) return false;
  if (loc.isGitManaged) return true;
  if (!loc.receipt && loc.hasDeclaredVersion === false) return true;
  return false;
}

function isUpdateEffectiveForLocal(upd, loc = null) {
  if (!upd) return false;
  if (loc) {
    if (loc.scope && loc.scope !== 'global') return false;
    if (upd.dir && loc.dir && upd.dir !== loc.dir) return false;
    if (isLocalPluginUpdateManagedExternally(loc)) return false;
  }
  const isCommit = upd.updateKind === 'commit';
  if (isCommit) {
    const instSha = String(upd.installedCommitSha || '').trim().toLowerCase();
    const latestSha = String(upd.latestCommitSha || '').trim().toLowerCase();
    if (
      !instSha ||
      !latestSha ||
      instSha === latestSha ||
      instSha.startsWith(latestSha) ||
      latestSha.startsWith(instSha)
    ) {
      return false;
    }
    const localSha = String(loc?.receipt?.commitSha || '').trim().toLowerCase();
    if (localSha) {
      const targetRef = String(upd.targetRef || '').trim().toLowerCase();
      const targetRefIsSha = /^[0-9a-f]{7,40}$/i.test(targetRef);
      if (
        localSha === latestSha ||
        localSha.startsWith(latestSha) ||
        latestSha.startsWith(localSha) ||
        (targetRefIsSha && (localSha === targetRef || localSha.startsWith(targetRef) || targetRef.startsWith(localSha)))
      ) {
        return false;
      }
    }
    return true;
  }
  const rawCurVer = loc?.version && loc.version !== '?' ? loc.version : upd.installedVersion || '';
  const curVer = stripV(rawCurVer);
  const latestVer = stripV(upd.latestVersion || '');
  if (!latestVer || !curVer || latestVer === '?' || curVer === '?') return false;
  return isNewerVersion(latestVer, curVer);
}

function findUpdateForLocal(loc, updById, updByDir) {
  if (!loc || loc.scope !== 'global' || installedUpdateNotice(loc)) return null;
  const dir = String(loc.dir || '').trim();
  if (dir && state.verifiedLatestDirs.has(dir)) return null;
  const candidates = [];
  if (dir && updByDir?.has(dir)) {
    candidates.push(updByDir.get(dir));
  }
  const receiptId = String(loc.receipt?.id || '').trim();
  if (receiptId && updById?.has(receiptId)) {
    const byIdCand = updById.get(receiptId);
    if (byIdCand && (!byIdCand.dir || byIdCand.dir === dir)) {
      candidates.push(byIdCand);
    }
  }
  if (dir === 'agy-market' && state.updates.selfUpdate) {
    const selfCand = state.updates.selfUpdate;
    if (!selfCand.dir || selfCand.dir === 'agy-market') {
      candidates.push(selfCand);
    }
  }
  for (const cand of candidates) {
    if (cand && (!cand.dir || !dir || cand.dir === dir) && isUpdateEffectiveForLocal(cand, loc)) {
      return cand;
    }
  }
  return null;
}

function hasStaleSafeCatalogUpdate(catEntry, loc = null) {
  if (!catEntry || installedUpdateNotice(loc)) return false;
  if (isLocalPluginUpdateManagedExternally(loc)) return false;
  if (state.updates.checkedAt && !state.updates.error) return false;
  const st = catEntry.installStatus || {};
  if (!st.hasUpdate) return false;
  if (loc) {
    if (loc.scope && loc.scope !== 'global') return false;
    if (st.installedDir && loc.dir && st.installedDir !== loc.dir) return false;
  } else if (!st.installed || (st.scope && st.scope !== 'global')) {
    return false;
  }
  const dir = String(loc?.dir || st.installedDir || '').trim();
  if (dir && state.verifiedLatestDirs.has(dir)) return false;
  const curVer = stripV(loc?.version || st.installedVersion || '');
  const catVer = stripV(catEntry.version || '');
  if (!catVer || !curVer || catVer === '?' || curVer === '?') return false;
  return isNewerVersion(catVer, curVer);
}

function reconcileUpdatesWithServerState() {
  const hasServerState = Boolean(state.serverState && Array.isArray(state.serverState.installed));
  const globalByDir = getGlobalInstalledByDirMap();

  if (Array.isArray(state.updates.items) && state.updates.items.length > 0) {
    state.updates.items = state.updates.items.filter((item) => {
      if (!item) return false;
      const itemDir = String(item.dir || '').trim();
      const isSelfItem = item.isSelf || isSelfTarget(itemDir, item.id);
      if (itemDir && globalByDir.has(itemDir)) {
        return isUpdateEffectiveForLocal(item, globalByDir.get(itemDir));
      }
      if (hasServerState) {
        if (isSelfItem) {
          const selfVer = stripV(state.serverState?.plugin?.version || item.installedVersion || '');
          const latestVer = stripV(item.latestVersion || '');
          return Boolean(selfVer && latestVer && selfVer !== '?' && latestVer !== '?' && isNewerVersion(latestVer, selfVer));
        }
        if (itemDir) return false;
      }
      return isUpdateEffectiveForLocal(item, null);
    });
  }

  if (state.updates.selfUpdate) {
    const su = state.updates.selfUpdate;
    const selfLoc = globalByDir.get('agy-market') || null;
    const selfVer = stripV(selfLoc?.version || state.serverState?.plugin?.version || su.installedVersion || '');
    const targetVer = stripV(su.latestVersion || '');
    if (!targetVer || !selfVer || targetVer === '?' || selfVer === '?' || !isNewerVersion(targetVer, selfVer)) {
      state.updates.selfUpdate = null;
    }
  }

  if (hasServerState && Array.isArray(state.serverState.updatesAvailable) && state.serverState.updatesAvailable.length > 0) {
    state.serverState.updatesAvailable = state.serverState.updatesAvailable.filter((u) => {
      if (!u) return false;
      const uDir = String(u.installedDir || u.dir || '').trim();
      const loc = uDir ? globalByDir.get(uDir) || null : null;
      if (uDir && !loc) return false;
      if (loc && isLocalPluginUpdateManagedExternally(loc)) return false;
      const curVer = stripV(loc?.version || u.installedVersion || '');
      const latestVer = stripV(u.latestVersion || '');
      return Boolean(latestVer && curVer && latestVer !== '?' && curVer !== '?' && isNewerVersion(latestVer, curVer));
    });
  }
}

function applyServerState(nextState) {
  state.serverState = nextState;
  if (!state.initialUiStamp && nextState?.plugin?.uiStamp) {
    state.initialUiStamp = nextState.plugin.uiStamp;
  }
  state.catalogError = nextState?.catalog?.channelUsed === 'offline-empty' && !nextState.catalog.plugins?.length
    ? t('目录源暂时不可用', 'Catalog sources are unavailable') : '';
  syncFavoritesFromServerState();
  syncDetailPluginReference();
  reconcileUpdatesWithServerState();
}

function getEffectiveUpdateItems() {
  const hasServerState = Boolean(state.serverState && Array.isArray(state.serverState.installed));
  const globalByDir = getGlobalInstalledByDirMap();
  let raw;
  if (Array.isArray(state.updates.items) && state.updates.items.length > 0) {
    raw = state.updates.items;
  } else if (state.updates.checkedAt) {
    raw = state.updates.items || [];
  } else {
    raw = (state.serverState?.updatesAvailable || []).map((u) => ({
      id: u.id,
      dir: u.installedDir || u.dir || '',
      displayName: u.displayName || u.id,
      installedVersion: u.installedVersion,
      latestVersion: u.latestVersion,
      source: 'catalog',
      releaseUrl: '',
      changelog: '',
      escalation: u.escalation || null,
      installable: true,
      isSelf: isSelfTarget(u.installedDir || u.dir, u.id),
    }));
  }

  const base = raw.filter((item) => {
    if (!item) return false;
    const dir = String(item.dir || '').trim();
    if (dir && state.verifiedLatestDirs.has(dir)) return false;
    const isSelfItem = item.isSelf || isSelfTarget(dir, item.id);
    if (isSelfItem && state.verifiedLatestDirs.has('agy-market')) {
      return false;
    }
    const loc = dir ? globalByDir.get(dir) || null : null;
    if (hasServerState && dir && !loc && !isSelfItem) {
      return false;
    }
    return !installedUpdateNotice(loc) && isUpdateEffectiveForLocal(item, loc);
  });

  const su = state.updates.selfUpdate;
  const selfLoc = globalByDir.get('agy-market') || null;
  if (
    su &&
    selfLoc &&
    !state.verifiedLatestDirs.has('agy-market') &&
    !base.some((item) => item.isSelf || isSelfTarget(item.dir, item.id))
  ) {
    const normalizedSelf = { ...su, id: su.id || 'azwosile__agy-market', dir: 'agy-market', isSelf: true };
    if (isUpdateEffectiveForLocal(normalizedSelf, selfLoc)) {
      return [...base, normalizedSelf];
    }
  }

  return base;
}

function getUpdateMaps() {
  const byId = new Map();
  const byDir = new Map();
  for (const item of getEffectiveUpdateItems()) {
    if (item.id) byId.set(item.id, item);
    if (item.dir) byDir.set(item.dir, item);
  }
  return { byId, byDir };
}

function getInstallableUpdates() {
  return getEffectiveUpdateItems().filter((item) => item.installable !== false);
}

function isPluginConfirmedLatest(loc, upd) {
  if (installedUpdateNotice(loc) || upd) return false;
  if (state.updates.loading) return false;
  const dir = String(loc?.dir || loc?.installedDir || '').trim();
  if (!dir) return false;
  const isSelf = dir === 'agy-market';
  if (
    isSelf &&
    state.updates.selfUpdate &&
    isUpdateEffectiveForLocal({ ...state.updates.selfUpdate, dir: 'agy-market' }, loc?.scope ? loc : null)
  ) {
    return false;
  }
  if (state.verifiedLatestDirs.has(dir)) return true;
  return Boolean(state.updates.checkedAt && !state.updates.error);
}

function markPluginVerifiedLatest(dir, id = '') {
  const cleanDir = String(dir || '').trim();
  const cleanId = String(id || '').trim();
  if (cleanDir) {
    state.verifiedLatestDirs.add(cleanDir);
  }
  const isSelf = isSelfTarget(cleanDir, cleanId);
  if (isSelf) {
    state.verifiedLatestDirs.add('agy-market');
    state.updates.selfUpdate = null;
  }
  if (Array.isArray(state.updates.items) && state.updates.items.length > 0) {
    state.updates.items = state.updates.items.filter((item) => {
      if (cleanDir && item.dir) return item.dir !== cleanDir;
      if (cleanId && item.id === cleanId) return false;
      if (isSelf && (item.isSelf || isSelfTarget(item.dir, item.id))) return false;
      return true;
    });
  }
  if (Array.isArray(state.serverState?.updatesAvailable) && state.serverState.updatesAvailable.length > 0) {
    state.serverState.updatesAvailable = state.serverState.updatesAvailable.filter((item) => {
      const itemDir = item.installedDir || item.dir;
      if (cleanDir && itemDir) return itemDir !== cleanDir;
      if (cleanId && item.id === cleanId) return false;
      if (isSelf && isSelfTarget(itemDir, item.id)) {
        return false;
      }
      return true;
    });
  }
}

function getCatalogMaps() {
  const byId = new Map();
  const byDir = new Map();
  for (const p of state.serverState?.catalog?.plugins || []) {
    byId.set(p.id, p);
    if (p.installStatus?.installed && p.installStatus.installedDir) byDir.set(p.installStatus.installedDir, p);
  }
  return { byId, byDir };
}

function getInstalledByDirMap() {
  const byDir = new Map();
  for (const loc of state.serverState?.installed || []) {
    if (!loc?.dir) continue;
    if (!byDir.has(loc.dir) || loc.scope === 'global') {
      byDir.set(loc.dir, loc);
    }
  }
  return byDir;
}

function catalogEntryForInstalled(loc, byId, byDir) {
  if (loc?.scope !== 'global') return null;
  if (loc.catalogId !== undefined) return byId.get(loc.catalogId) || null;
  return byDir.get(loc.dir) || byId.get(loc.receipt?.id) || null;
}

function getConflictsSummary() {
  const fromScan = state.conflicts.data?.summary;
  const fromState = state.serverState?.conflictsSummary;
  const s = fromScan || fromState;
  const installedCount = state.serverState?.installed?.length || 0;
  if (s && typeof s === 'object') {
    return {
      total: Number(s.total || 0),
      critical: Number(s.critical || 0),
      warning: Number(s.warning || 0),
      info: Number(s.info || 0),
      healthyCount: Number(s.healthyCount ?? Math.max(0, installedCount - Number(s.critical || 0))),
      ignoredCount: Number(s.ignoredCount || 0),
    };
  }
  return { total: 0, critical: 0, warning: 0, info: 0, healthyCount: installedCount, ignoredCount: 0 };
}

function localDetailAttrs(loc) {
  return `data-action="detail-local" data-dir="${escapeHtml(loc.dir)}" data-scope="${escapeHtml(loc.scope || 'global')}" data-path="${escapeHtml(loc.path || '')}"`;
}

function findSelectedLocal({ dir, scope, path }) {
  return (state.serverState?.installed || []).find(x =>
    x.dir === dir && (!scope || x.scope === scope) && (!path || x.path === path));
}

function mergeInstalledCapabilities(loc, catEntry) {
  const localCap = loc?.capabilities && typeof loc.capabilities === 'object' ? loc.capabilities : null;
  const catCap = catEntry?.capabilities && typeof catEntry.capabilities === 'object' ? catEntry.capabilities : null;
  const receiptCap =
    loc?.receipt?.grantedCapabilities && typeof loc.receipt.grantedCapabilities === 'object'
      ? loc.receipt.grantedCapabilities
      : null;
  if (!localCap && !catCap) return receiptCap || { badges: [] };
  if (!catCap) return localCap;
  if (!localCap) return catCap;

  const mergeStrList = (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])];
  const mergedThemes = [];
  const seenThemeIds = new Set();
  for (const list of [localCap.themesPreview, catCap.themesPreview]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const key = String(item.id || item.label || '').trim().toLowerCase();
      if (!key || seenThemeIds.has(key)) continue;
      seenThemeIds.add(key);
      mergedThemes.push(item);
      if (mergedThemes.length >= 4) break;
    }
    if (mergedThemes.length >= 4) break;
  }
  const badges = mergeStrList(localCap.badges, catCap.badges);
  const hostEnhancementKind = mergeStrList(localCap.hostEnhancementKind, catCap.hostEnhancementKind);
  if (hostEnhancementKind.length > 0 && !badges.includes('host-enhancement')) badges.push('host-enhancement');
  if (mergedThemes.length > 0 && !badges.includes('native-theme')) badges.push('native-theme');

  return {
    ...catCap,
    ...localCap,
    badges,
    rulesEstimatedTokens: Math.max(Number(localCap.rulesEstimatedTokens || 0), Number(catCap.rulesEstimatedTokens || 0)),
    mcpServers: mergeStrList(localCap.mcpServers, catCap.mcpServers),
    mcpRemoteDomains: mergeStrList(localCap.mcpRemoteDomains, catCap.mcpRemoteDomains),
    hookEvents: mergeStrList(localCap.hookEvents, catCap.hookEvents),
    hostEnhancementKind,
    themesPreview: mergedThemes,
    reviewReasons: mergeStrList(localCap.reviewReasons, catCap.reviewReasons),
  };
}

function buildLocalDetailModel(loc, catEntry) {
  const selection = { dir: loc.dir, scope: loc.scope || 'global', path: loc.path || '' };
  const installStatus = {
    ...(catEntry ? catEntry.installStatus : { hasUpdate: false }),
    scope: selection.scope,
    installed: true,
    installedDir: loc.dir,
    installedVersion: loc.version,
    enabled: loc.enabled,
    parkedByMarket: Boolean(loc.parkedByMarket),
    hostDisabled: Boolean(loc.hostDisabled),
    canToggle: loc.canToggle ?? (loc.scope === 'global' && loc.dir !== 'agy-market' && !loc.hostDisabled),
    toggleDisabledReason:
      loc.toggleDisabledReason ??
      (loc.dir === 'agy-market' ? 'self' : loc.hostDisabled ? 'host-disabled' : loc.scope !== 'global' ? loc.scope : ''),
    canUninstall: loc.canUninstall ?? (loc.scope === 'global' && loc.dir !== 'agy-market'),
    uninstallDisabledReason:
      loc.uninstallDisabledReason ??
      (loc.dir === 'agy-market' ? 'self' : loc.scope !== 'global' ? loc.scope : ''),
    isGitManaged: Boolean(loc.isGitManaged),
    hasDeclaredVersion: loc.hasDeclaredVersion,
    unmanagedReason: loc.unmanagedReason || null,
    hasReceipt: Boolean(loc.receipt),
    sidecarPane: loc.sidecarPane || catEntry?.installStatus?.sidecarPane || null,
  };
  if (catEntry) {
    return {
      ...catEntry,
      _localSelection: selection,
      commitSha: catEntry.commitSha || loc.receipt?.commitSha || '',
      repository: {
        ...(catEntry.repository || {}),
        url: catEntry.repository?.url || loc.repositoryUrl || loc.receipt?.repositoryUrl || '',
        pluginRoot: catEntry.repository?.pluginRoot || loc.receipt?.pluginRoot || '.',
      },
      capabilities: mergeInstalledCapabilities(loc, catEntry),
      activation: loc.activation || catEntry.activation,
      installStatus,
      _track: loc.receipt?.track || catEntry._track || 'verified',
    };
  }
  return {
    id: loc.receipt?.id || loc.dir,
    canonicalName: loc.name || loc.dir,
    scopedName: loc.dir,
    forceScopedInstall: false,
    displayName: loc.displayName || loc.name || loc.dir,
    description: isSelfPluginIdentity(null, loc) ? sanitizeSelfDescription(loc.description || '') : loc.description || '',
    version: loc.version || '0.0.0',
    gitTag: loc.receipt?.gitTag || '',
    commitSha: loc.receipt?.commitSha || '',
    repository: {
      url: loc.repositoryUrl || loc.receipt?.repositoryUrl || '',
      pluginRoot: loc.receipt?.pluginRoot || '.',
      stars: 0,
    },
    distribution: {
      sha256: loc.receipt?.sha256 || '',
    },
    media: {
      iconUrl: '',
    },
    taxonomy: {
      categories: [],
      tags: [],
    },
    capabilities: loc.capabilities || loc.receipt?.grantedCapabilities || { badges: [] },
    activation: loc.activation || null,
    installStatus,
    _track: loc.receipt?.track || 'local',
    _localOnly: true,
    _localSelection: selection,
  };
}

function syncDetailPluginReference() {
  if (!state.detailPlugin) return;
  const p = state.detailPlugin;
  const { byId, byDir } = getCatalogMaps();
  if (p._localSelection) {
    const loc = findSelectedLocal(p._localSelection);
    const catEntry = catalogEntryForInstalled(loc, byId, byDir);
    state.detailPlugin = loc ? buildLocalDetailModel(loc, catEntry) : null;
  } else {
    state.detailPlugin = byId.get(p.id) || null;
  }
  const current = state.detailPlugin;
  if (current && detailSourceKey(p) !== detailSourceKey(current)) {
    void openPluginDetail(current, state.detailTab);
  }
}

// ==========================================================================
// Data Fetching & Mutations (Strict X-Sidecar-Token via `apiFetch`)
// ==========================================================================

async function loadState(forceRefresh = false, { silent = false } = {}) {
  const seq = ++stateRequestSeq;
  const startPrefsSeq = prefsRequestSeq;
  if (!silent) {
    state.loading = true;
    render();
  }
  try {
    if (window.sidecar?.getWorkspaceUris) {
      const uris = await window.sidecar.getWorkspaceUris().catch(() => []);
      if (seq !== stateRequestSeq) return;
      state.workspaceUris = uris;
    }
    let nextState;
    if (forceRefresh) {
      nextState = await apiFetch('/api/catalog/refresh', {
        method: 'POST',
        body: { workspaceUris: state.workspaceUris },
      });
    } else {
      const qs = new URLSearchParams();
      if (state.workspaceUris.length) qs.set('workspaceUris', state.workspaceUris.join(','));
      if (panelOpening === 'pending') {
        qs.set('panelOpen', '1');
        panelOpening = 'requested';
      }
      nextState = await apiFetch(qs.size ? `/api/state?${qs}` : '/api/state');
    }
    if (seq !== stateRequestSeq) return;
    // Do not overwrite newer optimistic or committed prefs with a stale /api/state snapshot.
    if (prefsInFlight > 0 || prefsRequestSeq !== startPrefsSeq) {
      if (prefsInFlight > 0) {
        refreshAfterPrefs = true;
      } else if (forceRefresh || !state.serverState || silent) {
        await loadState(forceRefresh, { silent });
      }
      return;
    }
    applyServerState(nextState);
  } catch (err) {
    if (seq === stateRequestSeq && !silent) {
      state.catalogError = err?.message || String(err);
      showToast(`${t('加载失败', 'Load failed')}: ${err?.message || String(err)}`, { tone: 'danger' });
    }
  } finally {
    if (seq === stateRequestSeq) {
      state.loading = false;
      render();
      if (panelOpening && !prefsInFlight && !refreshAfterPrefs) {
        panelOpening = '';
        await checkUpdates(false, { silent: true });
      }
    }
  }
}

async function loadConflicts({ silent = true } = {}) {
  state.conflicts.loading = true;
  state.conflicts.error = '';
  render();
  try {
    const qs = state.workspaceUris.length
      ? `?workspaceUris=${encodeURIComponent(state.workspaceUris.join(','))}`
      : '';
    const res = await apiFetch(`/api/conflicts${qs}`);
    if (res && res.ok !== false) {
      state.conflicts = {
        loading: false,
        loaded: true,
        data: res,
        error: '',
      };
      if (state.serverState && res.summary) {
        state.serverState.conflictsSummary = res.summary;
      }
      if (!silent) {
        const total = Number(res.summary?.total || 0);
        showToast(
          total === 0
            ? t('冲突检查完成：未发现插件冲突', 'Conflict check complete: 0 conflicts found')
            : t(`冲突检查完成：发现 ${total} 项警告或提示`, `Conflict check complete: ${total} item(s) found`),
          { tone: total === 0 ? 'ok' : 'warn' },
        );
      }
    } else {
      state.conflicts.loading = false;
      state.conflicts.error = res?.error || t('冲突扫描返回异常', 'Conflict scan returned an error');
    }
  } catch (err) {
    state.conflicts.loading = false;
    state.conflicts.error = err?.message || String(err);
    if (!silent) {
      showToast(`${t('冲突扫描失败', 'Conflict scan failed')}: ${state.conflicts.error}`, { tone: 'error' });
    }
  } finally {
    render();
  }
}

async function triggerFixConflict({ type, targetDir, suggestedDir = '' }) {
  if (isPluginMutationBusy()) return;
  const fixKey = `${type}:${targetDir}`;
  state.fixingKey = fixKey;
  render();
  try {
    const res = await apiFetch('/api/fix-conflict', {
      method: 'POST',
      body: {
        type,
        targetDir,
        ...(suggestedDir ? { suggestedDir } : {}),
        workspaceUris: state.workspaceUris,
      },
    });

    if (res.state) {
      applyServerState(res.state);
    }
    if (res.conflicts) {
      state.conflicts = {
        loading: false,
        loaded: true,
        data: res.conflicts,
        error: '',
      };
    } else {
      void loadConflicts({ silent: true });
    }

    if (res.ok) {
      const msg =
        (getLocale() === 'en' ? res.messageEn : res.messageZh) ||
        t(`已修复冲突：${targetDir}${res.newDir ? ` → ${res.newDir}` : ''}`, `Fixed conflict: ${targetDir}`);
      showToast(msg, { tone: 'ok' });
      if (res.restartRequired || res.reloadRequired) {
        maybeTriggerRestartBanner({
          pluginName: res.newDir || targetDir,
          restartRequired: Boolean(res.restartRequired),
          reloadRequired: Boolean(res.reloadRequired),
          activation: res.activation || null,
        });
      }
    } else {
      showToast(res.error || t('冲突修复失败', 'Conflict fix failed'), { tone: 'danger' });
    }
  } catch (err) {
    showToast(`${t('冲突修复失败', 'Conflict fix failed')}: ${err?.message || String(err)}`, { tone: 'danger' });
  } finally {
    state.fixingKey = '';
    render();
  }
}

async function triggerIgnoreConflict(conflictId, ignored) {
  const id = String(conflictId || '').trim();
  if (!id) return;
  state.ignoringConflictId = id;
  render();
  try {
    const res = await apiFetch('/api/conflicts/ignore', {
      method: 'POST',
      body: {
        id,
        ignored: Boolean(ignored),
        workspaceUris: state.workspaceUris,
      },
    });
    if (res.state) {
      applyServerState(res.state);
    }
    if (res.conflicts) {
      state.conflicts = {
        loading: false,
        loaded: true,
        data: res.conflicts,
        error: '',
      };
    } else if (state.conflicts.data?.items) {
      const nextItems = state.conflicts.data.items.map((it) =>
        it?.id === id ? { ...it, ignored: Boolean(ignored) } : it,
      );
      state.conflicts.data = {
        ...state.conflicts.data,
        items: nextItems,
        uncheckedDirs: res.uncheckedDirs || [],
        summary: res.conflictsSummary || state.conflicts.data.summary,
      };
    }
    if (state.serverState && (res.conflictsSummary || res.conflicts?.summary)) {
      state.serverState.conflictsSummary = res.conflictsSummary || res.conflicts.summary;
    }
    showToast(
      ignored ? t('已忽略该冲突提示', 'Conflict ignored') : t('已恢复显示该冲突提示', 'Conflict restored'),
      { tone: 'ok' },
    );
  } catch (err) {
    showToast(
      `${ignored ? t('忽略冲突失败', 'Failed to ignore conflict') : t('取消忽略失败', 'Failed to unignore conflict')}: ${err?.message || String(err)}`,
      { tone: 'danger' },
    );
  } finally {
    state.ignoringConflictId = '';
    render();
  }
}

async function triggerTogglePlugin(dir, nextEnabled) {
  if (!dir || dir === 'agy-market' || isPluginMutationBusy()) return;
  state.togglingDir = dir;
  render();
  try {
    const res = await apiFetch('/api/toggle-plugin', {
      method: 'POST',
      body: {
        dir,
        enabled: Boolean(nextEnabled),
        workspaceUris: state.workspaceUris,
      },
    });

    if (res.state) {
      applyServerState(res.state);
    }
    if (res.conflictsSummary && state.serverState) {
      state.serverState.conflictsSummary = res.conflictsSummary;
    }
    if (state.conflicts.loaded) {
      void loadConflicts({ silent: true });
    }

    if (res.ok) {
      const cleanup = res.cleanup || null;
      const label = nextEnabled
        ? t(`已启用插件「${dir}」`, `Enabled "${dir}"`)
        : cleanup?.liveCleaned
          ? t(`已自动关闭「${dir}」的界面/壁纸效果并禁用`, `Auto-closed "${dir}" effects & disabled`)
          : t(`已将「${dir}」移入停放仓并禁用`, `Parked & disabled "${dir}"`);
      const banner = maybeTriggerRestartBanner({
        ...res, pluginName: dir, pluginDir: dir, operation: nextEnabled ? 'enable' : 'disable',
      });
      const defaultSubtext = nextEnabled
        ? ''
        : cleanup?.autoClosed && !cleanup?.liveCleaned
          ? t('已写入停用配置；如窗口仍有旧画面残留，按 Ctrl+Shift+P 执行 Reload Window 即可清除', 'Saved disabled config; run Reload Window if an older overlay remains')
          : t('仍可在已安装列表中重新启用', 'You can re-enable it from Installed');
      showToast(label, {
        subtext: banner?.reason || defaultSubtext,
        tone: 'ok',
      });
    } else {
      showToast(res.error || t('启停切换失败', 'Failed to toggle plugin'), { tone: 'danger' });
      if (!res.state) {
        await loadState(false, { silent: true });
      }
    }
  } catch (err) {
    showToast(`${t('启停切换失败', 'Toggle failed')}: ${err?.message || String(err)}`, {
      tone: 'danger',
      ...(err?.code === 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE' ? { durationMs: 8000 } : {}),
    });
    await loadState(false, { silent: true });
  } finally {
    state.togglingDir = '';
    render();
  }
}

async function triggerUninstallPlugin(dir, { removeFavorite = false, displayName = '' } = {}) {
  if (isUpdateActionLocked()) return;
  const cleanDir = String(dir || '').trim();
  if (!cleanDir || cleanDir === 'agy-market') return;
  const label = String(displayName || state.removeConfirmModal?.displayName || cleanDir).trim();
  state.removingDir = cleanDir;
  state.errorBanner = null;
  render();
  try {
    const res = await apiFetch('/api/uninstall', {
      method: 'POST',
      body: {
        dir: cleanDir,
        expectedInstall: state.removeConfirmModal?.expectedInstall,
        removeFavorite: Boolean(removeFavorite),
        workspaceUris: state.workspaceUris,
      },
    });
    if (res.state) {
      applyServerState(res.state);
    }
    state.removeConfirmModal = null;

    if (res?.ok === false || res?.removed === false) {
      syncDetailPluginReference();
      if (state.conflicts.loaded) {
        void loadConflicts({ silent: true });
      }
      const isLocked = Boolean(res?.locked);
      const errMsg =
        res?.error ||
        (isLocked
          ? t(
              `插件 "${cleanDir}" 的文件正被后台进程占用，无法立即卸载。请关闭或重启 Antigravity 后重试。`,
              `Files for "${cleanDir}" are locked by a background process and could not be uninstalled. Close or restart Antigravity and try again.`,
            )
          : t('插件未能卸载', 'Failed to uninstall plugin'));
      setErrorBanner({
        title: isLocked ? t('插件卸载受阻', 'Plugin Uninstall Blocked') : t('插件卸载失败', 'Failed to Uninstall Plugin'),
        items: [{ pluginName: label, message: errMsg }],
      });
      showToast(`${t('卸载失败', 'Uninstall failed')}: ${errMsg}`, { tone: 'err', durationMs: 7000 });
      return;
    }

    state.verifiedLatestDirs.delete(cleanDir);
    if (state.detailPlugin?.installStatus?.installedDir === cleanDir) {
      if (state.detailPlugin._localOnly) {
        state.detailPlugin = null;
      } else {
        syncDetailPluginReference();
      }
    }
    if (state.conflicts.loaded) {
      void loadConflicts({ silent: true });
    }

    const isPartiallyLocked = Boolean(res?.locked);
    const restartInfo = maybeTriggerRestartBanner({
      pluginName: label,
      operation: 'uninstall',
      restartRequired: Boolean(res?.restartRequired || isPartiallyLocked),
      reloadRequired: Boolean(res?.reloadRequired),
      retiredBinaries: res?.retiredBinaries || [],
      lockedOnRemove: Boolean(res?.lockedOnRemove || isPartiallyLocked),
      activation: res?.activation || null,
    });

    showToast(t(`已卸载插件：${label}`, `Uninstalled plugin: ${label}`), {
      subtext:
        restartInfo?.reason ||
        (isPartiallyLocked
          ? t(
              '清单已立即摘除，残留的被占用文件将在下次重启 Antigravity 后自动清理',
              'Manifest removed immediately; locked files will be cleaned up after restarting Antigravity',
            )
          : ''),
      tone: 'ok',
      durationMs: restartInfo || isPartiallyLocked ? 6500 : 4000,
    });
    void checkUpdates(false, { silent: true, allowWhileBusy: true });
  } catch (err) {
    const errMsg = err?.message || String(err);
    setErrorBanner({
      title: t('插件卸载失败', 'Failed to Uninstall Plugin'),
      items: [{ pluginName: label, message: errMsg }],
    });
    showToast(`${t('卸载失败', 'Uninstall failed')}: ${errMsg}`, { tone: 'danger', durationMs: 7000 });
  } finally {
    state.removingDir = '';
    render();
  }
}

async function triggerRemovePluginFiles(dir, opts = {}) {
  return triggerUninstallPlugin(dir, opts);
}

async function toggleFavorite(key, displayName = '') {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return;
  const prev = [...state.favorites];
  const wasFav = prev.includes(cleanKey);
  const next = wasFav ? prev.filter((k) => k !== cleanKey) : [cleanKey, ...prev];

  // Optimistic UI update
  state.favorites = next;
  if (state.serverState?.prefs) {
    state.serverState.prefs.favorites = next;
  }
  render();

  try {
    const catalogEntry = state.serverState?.catalog?.plugins?.find(plugin => plugin.id === cleanKey);
    const res = await apiFetch('/api/favorites', {
      method: 'POST',
      body: { key: cleanKey, favorite: !wasFav, workspaceUris: state.workspaceUris,
        ...(catalogEntry ? { plugin: { id: cleanKey, repository: catalogEntry.repository, _feedUrl: catalogEntry._feedUrl, _track: catalogEntry._track } } : {}) },
    });
    if (Array.isArray(res?.favorites)) {
      state.favorites = [...new Set(res.favorites.map((x) => String(x || '').trim()).filter(Boolean))];
      if (state.serverState?.prefs) {
        state.serverState.prefs.favorites = state.favorites;
        if (res.favoriteSources) state.serverState.prefs.favoriteSources = res.favoriteSources;
      }
      render();
    }
    if (displayName) {
      showToast(
        !wasFav
          ? t(`已收藏「${displayName}」`, `Favorited "${displayName}"`)
          : t(`已取消收藏「${displayName}」`, `Removed "${displayName}" from Favorites`),
        { tone: 'ok', durationMs: 2200 },
      );
    }
  } catch (err) {
    // Rollback optimistic update on persistence failure
    state.favorites = prev;
    if (state.serverState?.prefs) {
      state.serverState.prefs.favorites = prev;
    }
    render();
    showToast(`${t('收藏状态保存失败', 'Failed to save favorite')}: ${err?.message || String(err)}`, {
      tone: 'danger',
      durationMs: 5000,
    });
  }
}

async function openSiblingSidecarPane({ dir, folder, viewPath, title, uri }) {
  const parsed = parseSidecarPaneTarget(dir, {
    sidecarFolder: folder,
    viewPath,
    title,
    uri,
  });
  const cleanDir = parsed?.dir || String(dir || '').trim();
  const cleanFolder = parsed?.folder || String(folder || 'pane').trim() || 'pane';
  const normPath = parsed?.viewPath || normalizeSidecarViewPath(viewPath);
  const paneUri = parsed?.uri || buildSidecarPaneUri(cleanDir, cleanFolder, normPath);
  const safeTitle = parsed?.title || title || cleanDir;
  const togglePayload = {
    tabType: 'sidecarView',
    uri: paneUri,
  };

  const inHostIframe = Boolean(window.parent && window.parent !== window);
  if (inHostIframe) {
    try {
      if (typeof window.sidecar?.ui?.toggleAuxPane === 'function') {
        await window.sidecar.ui.toggleAuxPane(togglePayload);
      } else {
        window.parent.postMessage({ type: 'toggle-aux-pane', payload: togglePayload }, '*');
      }
    } catch {
      try {
        window.parent.postMessage({ type: 'toggle-aux-pane', payload: togglePayload }, '*');
      } catch {
        /* ignore */
      }
    }
    return;
  }

  // Standalone external browser mode only: ask backend loopback CDP helper to wake host Sidebar.
  try {
    const result = await apiFetch('/api/open-pane', {
      method: 'POST',
      body: {
        dir: cleanDir,
        sidecarFolder: cleanFolder,
        viewPath: normPath,
        title: safeTitle,
        uri: paneUri,
      },
    });
    const message = getLocale() === 'en' ? result.messageEn : result.messageZh;
    if (message) showToast(message, { tone: result.opened ? 'ok' : 'info' });
  } catch {
    showToast(t(`请在反重力侧栏的「+ → Plugins」中打开 ${safeTitle}`, `Open ${safeTitle} from + → Plugins in the Antigravity sidebar.`), { tone: 'warn' });
  }
}

async function checkUpdates(force = false, { silent = true, allowWhileBusy = false } = {}) {
  if (!allowWhileBusy && (state.updates.loading || isPluginMutationBusy())) return;
  const seq = ++updatesRequestSeq;
  if (force) {
    lastForcedUpdatesAt = Date.now();
  }
  state.updates.loading = true;
  state.updates.error = '';
  render();
  try {
    const qs = force ? '?force=1' : '?force=0';
    const res = await apiFetch(`/api/updates${qs}`);
    if (seq !== updatesRequestSeq) return;
    if (res && res.ok !== false) {
      if (force) {
        state.verifiedLatestDirs.clear();
      }
      const nextItems = Array.isArray(res.items) ? res.items : [];
      const nextSelfUpdate = res.selfUpdate || null;
      state.updates = {
        loading: false,
        checkedAt: res.checkedAt || new Date().toISOString(),
        items: nextItems,
        uncheckedDirs: res.uncheckedDirs || [],
        unavailableDirs: res.unavailableDirs || [],
        selfUpdate: nextSelfUpdate,
        rateLimited: Boolean(res.rateLimited),
        warnings: Array.isArray(res.warnings) ? res.warnings : [],
        error: '',
      };
      reconcileUpdatesWithServerState();
      for (const item of state.updates.items) {
        if (item?.dir) state.verifiedLatestDirs.delete(item.dir);
      }
      if (state.updates.selfUpdate) {
        state.verifiedLatestDirs.delete('agy-market');
      }
      if (!silent) {
        const count = getEffectiveUpdateItems().length;
        const missed = state.updates.uncheckedDirs.length;
        const message = count > 0
          ? t(`发现 ${count} 个更新`, `Found ${count} update(s)`)
          : noUpdatesMessage();
        const toastMsg = count && missed
          ? t(`${message}，另有 ${missed} 个插件未能完成检查`, `${message}. Could not check ${missed} other plugin(s).`)
          : message;
        if (state.updates.rateLimited) {
          showToast(
            t('GitHub API 匿名请求已限流', 'GitHub API rate limit reached'),
            {
              subtext: t('可在「源与设置」配置 GitHub Token 解除限额', 'Add a GitHub Token in Sources & Settings to lift the limit'),
              tone: 'warn',
              durationMs: 10000,
            },
          );
        } else {
          showToast(toastMsg, { tone: missed ? 'warn' : 'ok' });
        }
      }
    } else {
      state.updates.loading = false;
      state.updates.error = res?.error || t('更新检查未返回有效数据', 'Update check returned an error');
      reconcileUpdatesWithServerState();
    }
  } catch (err) {
    if (seq !== updatesRequestSeq) return;
    state.updates.loading = false;
    state.updates.error = err?.message || String(err);
    reconcileUpdatesWithServerState();
    if (!silent) {
      showToast(`${t('检查更新失败', 'Update check failed')}: ${state.updates.error}`, { tone: 'error' });
    }
  } finally {
    if (seq === updatesRequestSeq) render();
  }
}

function resyncRequest(loc, catalogPlugin) {
  const receipt = loc?.receipt;
  const targetVersion = loc?.version || catalogPlugin?.installStatus?.installedVersion || '';
  const versionMatchesReceipt = loc?.legacyRepoTagVersion || !receipt?.installedVersion || compareSemver(targetVersion, receipt.installedVersion) === 0;
  const useCatalog = catalogPlugin && !receipt?.githubSource && receipt?.track !== 'github-url' &&
    compareSemver(targetVersion, catalogPlugin.version) === 0 &&
    !(receipt?.commitSha && catalogPlugin.commitSha && receipt.commitSha !== catalogPlugin.commitSha);
  if (useCatalog) return { forceResync: true, updateChannel: 'catalog', targetVersion };

  const source = receipt?.githubSource;
  const gitTag = versionMatchesReceipt && receipt?.gitTag;
  const commit = versionMatchesReceipt && receipt?.commitSha;
  const trackedBranch = source?.trackBranch || (source?.refType === 'branch' && source.ref !== 'HEAD' ? source.ref : '');
  const targetRef = (trackedBranch && commit) || gitTag || commit;
  return {
    forceResync: true,
    updateChannel: receipt?.track === 'github-url' ? 'github-url' : 'github-upstream',
    targetVersion,
    ...(targetRef ? { targetRef, updateKind: targetRef === commit ? 'commit' : 'semver' } : {}),
    ...(trackedBranch ? { trackBranch: trackedBranch } : {}),
  };
}

async function triggerInstall(
  plugin,
  { conflictStrategy = 'prompt', replacementKey = '', confirmEscalation = false, approvalKey = '', forceResync = false, dir = '', _internalDelegated = false } = {},
) {
  if (!plugin) return;
  if (!_internalDelegated && isUpdateActionLocked()) return;
  const isUpdate = forceResync || Boolean(plugin.installStatus?.installed);
  const pluginName = plugin.displayName || plugin.canonicalName || plugin.id;
  const targetDir = String(dir || plugin.installStatus?.installedDir || '').trim();
  state.busyId = plugin.id;
  state.errorBanner = null;
  render();
  try {
    const endpoint = isUpdate ? '/api/update' : '/api/install';
    const res = await apiFetch(endpoint, {
      method: 'POST',
      body: {
        id: plugin.id,
        ...(isUpdate ? { dir: targetDir } : {}),
        ...(forceResync ? resyncRequest(getGlobalInstalledByDirMap().get(targetDir), plugin) : {}),
        plugin,
        conflictStrategy,
        ...(conflictStrategy === 'replace' && replacementKey ? { replacementKey } : {}),
        confirmEscalation,
        ...(confirmEscalation && approvalKey ? { approvalKey } : {}),
        workspaceUris: state.workspaceUris,
      },
    });

    if (res.state) {
      applyServerState(res.state);
    }

    if (res.status === 'CONFLICT_CHOICE_REQUIRED') {
      state.conflictModal = {
        plugin,
        opts: { dir: targetDir, forceResync, confirmEscalation, approvalKey, replacementKey: res.replacementKey },
        conflict: res.conflict,
        scopedFallbackName: res.scopedFallbackName,
        choices: res.choices || ['isolate'],
      };
      return;
    }

    if (res.status === 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED') {
      state.escalationModal = {
        mode: 'single',
        items: [
          {
            plugin,
            id: plugin.id,
            dir: targetDir,
            forceResync: Boolean(forceResync),
            conflictStrategy,
            replacementKey,
            displayName: pluginName,
            installedVersion: res.installedVersion || plugin.installStatus?.installedVersion || '?',
            targetVersion: res.targetVersion || plugin.version || '?',
            escalation: res.escalation || { addedBadges: [], addedRemoteDomains: [], addedHookEvents: [] },
          },
        ],
      };
      return;
    }

    if (res.ok) {
      state.conflictModal = null;
      state.escalationModal = null;
      state.errorBanner = null;
      if (res.isSelfUpdate || res.willRestart) {
        startReconnectPolling(res.version || plugin.version || '');
        return;
      }

      const installedDir = String(
        res.installedDir || targetDir || plugin.installStatus?.installedDir || plugin.canonicalName || '',
      ).trim();
      markPluginVerifiedLatest(installedDir, plugin.id || '');

      if (res.alreadyUpToDate || res.status === 'ALREADY_UP_TO_DATE') {
        const verStr = res.version ? formatV(res.version) : '';
        showToast(
          verStr
            ? t(`「${pluginName}」当前已是最新版本（${verStr}）`, `"${pluginName}" is already up to date (${verStr})`)
            : t(`「${pluginName}」当前已是最新版本`, `"${pluginName}" is already up to date`),
          { tone: 'ok', durationMs: 3500 },
        );
        return;
      }

      const opKind = isUpdate ? 'update' : 'install';
      const act = resolveActivationInfo(
        res.activation ? { ...plugin, activation: res.activation } : plugin,
        plugin.capabilities || {},
        { operation: opKind, installedDir },
      );
      const needsPatchScript = hasAppAsarCapability(res, act, plugin);
      const restartInfo = maybeTriggerRestartBanner({
        pluginName: plugin.displayName || installedDir || plugin.canonicalName,
        pluginDir: installedDir,
        pluginId: plugin.id || res.id || '',
        operation: opKind,
        restartRequired: Boolean(res.restartRequired),
        reloadRequired: Boolean(res.reloadRequired),
        retiredBinaries: res.retiredBinaries || [],
        activation: act,
        requiresPatchScript: needsPatchScript,
      });

      const themeApplySubtext =
        !restartInfo && act?.applyThemeGuide
          ? getLocale() === 'en'
            ? act.reasonEn
            : act.reasonZh
          : '';
      const noteSuffix = res.compatibilityNotes?.length ? ` (${res.compatibilityNotes[0]})` : '';
      showToast(
        `${t(isUpdate ? '更新已完成' : '安装已完成', isUpdate ? 'Updated' : 'Installed')}: ${res.installedDir} ${formatV(res.version)}${noteSuffix}`,
        {
          subtext: restartInfo?.reason || themeApplySubtext,
          tone: 'ok',
          durationMs: needsPatchScript ? 9000 : restartInfo || themeApplySubtext ? 6500 : 4500,
        },
      );
      await checkUpdates(false, { silent: true, allowWhileBusy: true });
      if (state.conflicts.loaded) void loadConflicts({ silent: true });
    } else {
      throw new Error(res.error || res.status || t('安装或更新未能完成', 'Install or update did not complete'));
    }
  } catch (err) {
    const errMsg = err?.message || String(err);
    setErrorBanner({
      title: t(isUpdate ? '插件更新失败' : '插件安装失败', isUpdate ? 'Plugin Update Failed' : 'Plugin Install Failed'),
      items: [{ pluginName, message: errMsg }],
      retryAction: { type: 'install', plugin, opts: { conflictStrategy, forceResync, dir: targetDir } },
    });
    showToast(
      `${t(isUpdate ? '更新失败' : '安装失败', isUpdate ? 'Update failed' : 'Install failed')} (${pluginName}): ${errMsg}`,
      { tone: 'danger', durationMs: 8000 },
    );
  } finally {
    state.busyId = '';
    render();
  }
}

async function triggerUpdateAll(ids = null, { confirmEscalation = false, approvalKeys = null, _internalDelegated = false } = {}) {
  if (!_internalDelegated && isUpdateActionLocked()) return;
  let targetIds = Array.isArray(ids) && ids.length ? ids : getInstallableUpdates().map((u) => u.dir || u.id);
  let didLiveCheck = false;

  if (!targetIds.length && (!Array.isArray(ids) || ids.length === 0)) {
    clearBatchResultsAutoCloseTimer();
    state.batchResultsAutoClose = null;
    state.batchUpdating = true;
    state.batchTargetIds = [];
    state.errorBanner = null;
    render();
    didLiveCheck = true;
    await checkUpdates(true, { silent: true, allowWhileBusy: true });
    targetIds = getInstallableUpdates().map((u) => u.dir || u.id);
    if (!targetIds.length) {
      state.batchUpdating = false;
      state.batchTargetIds = [];
      render();
      if (state.updates.error) {
        showToast(`${t('检查更新失败', 'Update check failed')}: ${state.updates.error}`, {
          tone: 'danger',
          durationMs: 7000,
        });
      } else {
        showToast(noUpdatesMessage(), {
          tone: state.updates.uncheckedDirs?.length ? 'warn' : 'ok',
        });
      }
      return;
    }
  }

  if (!targetIds.length) {
    showToast(noUpdatesMessage(), {
      tone: state.updates.uncheckedDirs?.length ? 'warn' : 'ok',
    });
    return;
  }

  clearBatchResultsAutoCloseTimer();
  state.batchResultsAutoClose = null;
  state.batchUpdating = true;
  state.batchTargetIds = targetIds;
  if (!Array.isArray(ids)) state.errorBanner = null;
  render();

  try {
    const res = await apiFetch('/api/update-all', {
      method: 'POST',
      body: {
        ids: targetIds,
        confirmEscalation,
        ...(confirmEscalation && approvalKeys ? { approvalKeys } : {}),
        ...(didLiveCheck ? { forceCheck: true } : {}),
        workspaceUris: state.workspaceUris,
      },
    });

    if (res.state) {
      applyServerState(res.state);
    }

    const results = Array.isArray(res.results) ? res.results : [];
    if (res.ok === false && results.length === 0) throw new Error(res.error || t('批量更新请求返回异常', 'Batch update returned an error'));
    if (Array.isArray(ids) && Array.isArray(state.batchResults)) {
      const merged = new Map(state.batchResults.map((r) => [r.dir || r.installedDir || r.id, r]));
      for (const r of results) merged.set(r.dir || r.installedDir || r.id, r);
      state.batchResults = [...merged.values()];
    } else {
      state.batchResults = results;
    }

    const { byId: updById, byDir: updByDir } = getUpdateMaps();
    const { byId: catById, byDir: catByDir } = getCatalogMaps();
    const globalByDir = getGlobalInstalledByDirMap();

    for (const r of results) {
      if (r.ok) {
        markPluginVerifiedLatest(r.installedDir || r.dir || '', r.id || '');
        if (!r.alreadyUpToDate && r.status !== 'ALREADY_UP_TO_DATE') {
          const rDir = r.installedDir || r.dir || '';
          const rLoc = rDir ? globalByDir.get(rDir) || null : null;
          const rCat = rLoc ? catalogEntryForInstalled(rLoc, catById, catByDir) : catById.get(r.id);
          const act = resolveActivationInfo(
            r.activation ? { ...(rCat || rLoc || {}), activation: r.activation } : rCat || rLoc || {},
            rCat?.capabilities || rLoc?.capabilities || {},
            { operation: 'update' },
          );
          const needsPatchScript = hasAppAsarCapability(r, act, rCat, rLoc);
          maybeTriggerRestartBanner({
            pluginName: r.displayName || rDir || r.id,
            pluginDir: rDir,
            pluginId: r.id || rCat?.id || '',
            operation: 'update',
            restartRequired: Boolean(r.restartRequired),
            reloadRequired: Boolean(r.reloadRequired),
            retiredBinaries: r.retiredBinaries || [],
            activation: act,
            requiresPatchScript: needsPatchScript,
          });
        }
      }
    }

    const escalated = state.batchResults.filter((r) => r.status === 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED');
    if (escalated.length > 0) {
      state.escalationModal = {
        mode: 'batch',
        items: escalated.map((r) => {
          const upd = updByDir.get(r.dir) || updById.get(r.id);
          const cat = catById.get(r.id);
          return {
            id: r.id,
            dir: r.dir || r.installedDir,
            displayName: r.displayName || upd?.displayName || cat?.displayName || r.id,
            installedVersion: r.installedVersion || upd?.installedVersion || cat?.installStatus?.installedVersion || '?',
            targetVersion: r.targetVersion || upd?.latestVersion || cat?.version || '?',
            updateKind: r.updateKind || upd?.updateKind || '',
            installedCommitSha: r.installedCommitSha || upd?.installedCommitSha || '',
            latestCommitSha: r.latestCommitSha || upd?.latestCommitSha || '',
            escalation: r.escalation || upd?.escalation || { addedBadges: [], addedRemoteDomains: [], addedHookEvents: [] },
          };
        }),
      };
    } else {
      state.escalationModal = null;
    }

    const okCount = state.batchResults.filter((r) => r.ok).length;
    const failedItems = state.batchResults.filter((r) => !r.ok && r.status !== 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED');
    const failCount = failedItems.length;
    if (failCount > 0) {
      setErrorBanner({
        title: t(
          `批量更新失败：${failCount} 个插件未能完成更新`,
          `Batch update failed: ${failCount} plugin(s) did not complete`,
        ),
        items: failedItems.map((r) => ({
          pluginName: r.displayName || r.installedDir || r.dir || r.installedDir || r.id,
          message: r.error || r.status || t('更新失败', 'Update failed'),
        })),
        retryAction: { type: 'update-all', ids: failedItems.map((r) => r.dir || r.installedDir || r.id).filter(Boolean) },
      });
    } else if (state.errorBanner?.retryAction?.type === 'update-all') {
      state.errorBanner = null;
    }

    if (res.willRestart) {
      const selfItem = results.find((r) => r.isSelfUpdate || isSelfTarget(r.installedDir || r.dir, r.id));
      startReconnectPolling(selfItem?.version || state.updates.selfUpdate?.latestVersion || '');
      return;
    }

    if (failCount > 0) {
      const firstFail = failedItems[0];
      const firstReason = firstFail.error || firstFail.status || t('更新失败', 'Update failed');
      showToast(
        t(
          `批量更新失败（${okCount} 成功，${failCount} 失败）：${firstFail.displayName || firstFail.id} — ${firstReason}`,
          `Batch update failed (${okCount} ok, ${failCount} failed): ${firstFail.displayName || firstFail.id} — ${firstReason}`,
        ),
        { tone: 'danger', durationMs: 8000 },
      );
    } else if (escalated.length > 0) {
      showToast(
        t(
          `已完成 ${okCount} 个，另有 ${escalated.length} 个插件新增能力需确认`,
          `Updated ${okCount}; ${escalated.length} plugin(s) require capability confirmation`,
        ),
      );
    } else {
      showToast(t(`全部更新完成（共 ${okCount} 个插件）`, `Updated ${okCount} plugin(s) successfully`), { tone: 'ok' });
    }

    await checkUpdates(false, { silent: true, allowWhileBusy: true });
    if (state.conflicts.loaded) void loadConflicts({ silent: true });
    if (failCount === 0 && escalated.length === 0 && res.ok !== false) {
      scheduleBatchResultsAutoClose(BATCH_RESULTS_AUTO_CLOSE_MS);
    } else {
      clearBatchResultsAutoCloseTimer();
      state.batchResultsAutoClose = null;
    }
  } catch (err) {
    clearBatchResultsAutoCloseTimer();
    state.batchResultsAutoClose = null;
    const errMsg = err?.message || String(err);
    const priorFailures = (Array.isArray(ids) ? state.batchResults || [] : [])
      .filter(r => !r.ok && r.status !== 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED');
    setErrorBanner({
      title: t('批量更新失败', 'Batch Update Failed'),
      items: [
        ...priorFailures.map(r => ({ pluginName: r.displayName || r.dir || r.installedDir || r.id, message: r.error || r.status })),
        { pluginName: t('批量更新队列', 'Batch Update Queue'), message: errMsg },
      ],
      retryAction: { type: 'update-all', ids: [...new Set([...targetIds, ...priorFailures.map(r => r.dir || r.installedDir || r.id)])] },
    });
    showToast(`${t('批量更新失败', 'Batch update error')}: ${errMsg}`, { tone: 'danger', durationMs: 8000 });
  } finally {
    state.batchUpdating = false;
    state.batchTargetIds = [];
    render();
  }
}

async function triggerSelfUpdate({
  confirmEscalation = false,
  approvalKey = '',
  updateChannel = '',
  targetVersion = '',
  latestVersion = '',
  targetRef = '',
  _internalDelegated = false,
} = {}) {
  if (!_internalDelegated && isUpdateActionLocked()) return;
  state.selfUpdateBusy = true;
  state.errorBanner = null;
  render();
  const su = state.updates.selfUpdate || null;
  const resolvedChannel = String(updateChannel || su?.updateChannel || '').trim();
  const resolvedVersion = String(targetVersion || latestVersion || su?.latestVersion || '').trim();
  const resolvedRef = String(targetRef || su?.targetRef || '').trim();
  try {
    const body = {
      workspaceUris: state.workspaceUris,
    };
    if (confirmEscalation) body.confirmEscalation = true;
    if (confirmEscalation && approvalKey) body.approvalKey = approvalKey;
    if (resolvedChannel) body.updateChannel = resolvedChannel;
    if (resolvedVersion) body.targetVersion = resolvedVersion;
    if (resolvedRef) body.targetRef = resolvedRef;

    const res = await apiFetch('/api/self-update', {
      method: 'POST',
      body,
    });

    if (res.state) {
      applyServerState(res.state);
    }

    if (res.status === 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED') {
      state.escalationModal = {
        mode: 'self',
        items: [
          {
            id: su?.id || 'azwosile__agy-market',
            displayName: 'AGY Market · 反重力插件市场',
            installedVersion: res.installedVersion || su?.installedVersion || state.serverState?.plugin?.version || '?',
            targetVersion: res.targetVersion || resolvedVersion || '?',
            updateChannel: resolvedChannel,
            targetRef: resolvedRef,
            escalation: res.escalation || { addedBadges: [], addedRemoteDomains: [], addedHookEvents: [] },
          },
        ],
      };
      return;
    }

    if (res.ok || res.willRestart) {
      state.escalationModal = null;
      state.selfChangelogModal = false;
      state.errorBanner = null;
      startReconnectPolling(res.version || resolvedVersion || '');
    } else {
      throw new Error(res.error || res.status || t('插件市场自更新未完成', 'Self-update did not complete'));
    }
  } catch (err) {
    const errMsg = err?.message || String(err);
    setErrorBanner({
      title: t('AGY Market 自更新失败', 'AGY Market Self-Update Failed'),
      items: [{ pluginName: 'AGY Market', message: errMsg }],
      retryAction: {
        type: 'self-update',
        updateChannel: resolvedChannel,
        targetVersion: resolvedVersion,
        targetRef: resolvedRef,
      },
    });
    showToast(`${t('市场更新失败', 'Self-update failed')}: ${errMsg}`, { tone: 'danger', durationMs: 8000 });
  } finally {
    state.selfUpdateBusy = false;
    render();
  }
}

function extractGithubPrefillUrl(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return '';
  if (/^https?:\/\/(?:www\.|codeload\.)?github\.com\/[^\s]+/i.test(s)) {
    return s;
  }
  if (/^(?:www\.)?github\.com\/[^\s]+/i.test(s)) {
    return `https://${s}`;
  }
  return '';
}

function formatBytesCompact(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function normalizeInspectEscalation(esc) {
  if (!esc || typeof esc !== 'object') {
    return { hasEscalation: false, addedBadges: [], addedDomains: [], addedHooks: [] };
  }
  const addedBadges = Array.isArray(esc.addedBadges) ? esc.addedBadges : [];
  const addedDomains = Array.isArray(esc.addedDomains)
    ? esc.addedDomains
    : Array.isArray(esc.addedRemoteDomains)
      ? esc.addedRemoteDomains
      : [];
  const addedHooks = Array.isArray(esc.addedHooks)
    ? esc.addedHooks
    : Array.isArray(esc.addedHookEvents)
      ? esc.addedHookEvents
      : [];
  const hasEscalation = Boolean(
    esc.hasEscalation ??
      esc.escalated ??
      (addedBadges.length > 0 || addedDomains.length > 0 || addedHooks.length > 0),
  );
  return { hasEscalation, addedBadges, addedDomains, addedHooks };
}

function formatInspectWarningItem(item) {
  if (!item) return '';
  if (typeof item === 'string') return item.trim();
  const isEn = getLocale() === 'en';
  const msg = isEn
    ? item.messageEn || item.summaryEn || item.titleEn || item.message || item.messageZh || item.summaryZh || item.titleZh
    : item.messageZh || item.summaryZh || item.titleZh || item.message || item.messageEn || item.summaryEn || item.titleEn;
  return String(msg || item.code || '').trim();
}

function formatInspectChannelLabel(channelUsed) {
  const ch = String(channelUsed || '').trim();
  if (!ch) return '';
  if (ch === 'github-mirror') return t('镜像加速', 'Mirror');
  if (ch === 'codeload' || ch === 'github-codeload' || ch === 'codeload-head') return t('Codeload 直连', 'Codeload');
  if (ch === 'github-release' || ch === 'release-asset') return 'GitHub Release';
  if (ch === 'github-direct') return t('GitHub 直连', 'GitHub Direct');
  if (ch === 'staged-inspect') return t('本地预检缓存', 'Staged Cache');
  return ch;
}

function openGithubUrlModal(prefillUrl = '') {
  state.githubUrlModal = {
    phase: 'input',
    url: String(prefillUrl || '').trim(),
    inspectToken: '',
    selectedPluginRoot: '.',
    installMode: 'native',
    confirmEscalation: false,
    inspectResult: null,
    subpathCandidates: null,
    error: '',
  };
  state.focusGithubUrlInput = true;
  render();
}

async function triggerGithubUrlInspect({ url = '', inspectToken = '', pluginRoot = '' } = {}) {
  if (!state.githubUrlModal) openGithubUrlModal(url);
  const m = state.githubUrlModal;
  const cleanUrl = String(url || m.url || '').trim();
  if (!cleanUrl) {
    m.error = t('请粘贴完整的 GitHub 插件仓库或归档链接。', 'Please enter a valid GitHub repository or archive URL.');
    m.phase = 'input';
    render();
    return;
  }

  const seq = ++githubInspectSeq;
  m.url = cleanUrl;
  m.phase = 'inspecting';
  m.error = '';
  if (!inspectToken) {
    m.subpathCandidates = null;
  }
  render();

  try {
    const body = {
      url: cleanUrl,
      workspaceUris: state.workspaceUris,
    };
    if (inspectToken) body.inspectToken = inspectToken;
    if (pluginRoot) body.pluginRoot = pluginRoot;

    const res = await apiFetch('/api/github/inspect', {
      method: 'POST',
      body,
    });
    if (seq !== githubInspectSeq || !state.githubUrlModal) return;

    const status = String(res?.status || '');
    if (status === 'READY') {
      const pf = res.preflight || {};
      const defaultMode =
        pf.defaultInstallMode && ['native', 'isolate', 'replace'].includes(pf.defaultInstallMode)
          ? pf.defaultInstallMode
          : pf.action === 'conflict-prompt' || pf.action === 'install-scoped' || pf.isForeignSelfCollision
            ? 'isolate'
            : 'native';
      const resolvedRoot =
        res.plugin?.pluginRoot || res.plugin?.repository?.pluginRoot || pluginRoot || '.';
      state.githubUrlModal = {
        ...state.githubUrlModal,
        phase: 'preview',
        url: cleanUrl,
        inspectToken: res.inspectToken || inspectToken || '',
        selectedPluginRoot: resolvedRoot,
        installMode: defaultMode,
        confirmEscalation: false,
        inspectResult: res,
        error: '',
      };
      return;
    }

    if (status === 'SUBPATH_SELECTION_REQUIRED') {
      const candidates = Array.isArray(res.candidates) ? res.candidates : [];
      state.githubUrlModal = {
        ...state.githubUrlModal,
        phase: 'subpaths',
        url: cleanUrl,
        inspectToken: res.inspectToken || inspectToken || '',
        selectedPluginRoot: '.',
        inspectResult: res,
        subpathCandidates: candidates,
        error: '',
      };
      return;
    }

    if (
      status === 'NOT_A_PLUGIN_REPO' ||
      status === 'SECURITY_BLOCKED' ||
      status === 'UNSAFE_ARCHIVE'
    ) {
      state.githubUrlModal = {
        ...state.githubUrlModal,
        phase: 'unsupported',
        url: cleanUrl,
        inspectToken: '',
        inspectResult: res,
        error: '',
      };
      return;
    }

    const errMsg =
      (getLocale() === 'en' ? res?.reasonEn || res?.error || res?.reasonZh : res?.reasonZh || res?.error || res?.reasonEn) ||
      t('无法解析该 GitHub 链接，请检查链接格式与网络连通性。', 'Unable to inspect this GitHub URL. Check the link format and network access.');
    state.githubUrlModal = {
      ...state.githubUrlModal,
      phase: 'input',
      error: errMsg,
    };
  } catch (err) {
    if (seq !== githubInspectSeq || !state.githubUrlModal) return;
    state.githubUrlModal = {
      ...state.githubUrlModal,
      phase: 'input',
      error: err?.message || String(err),
    };
  } finally {
    if (seq === githubInspectSeq) render();
  }
}

async function triggerGithubUrlInstall() {
  if (isUpdateActionLocked()) return;
  const m = state.githubUrlModal;
  if (!m || m.phase !== 'preview') return;

  const pluginInfo = m.inspectResult?.plugin || {};
  const pf = m.inspectResult?.preflight || {};
  const esc = normalizeInspectEscalation(m.inspectResult?.escalation);
  const pluginLabel = pluginInfo.displayName || pluginInfo.canonicalName || pluginInfo.id || 'Plugin';
  const isUpdate = pf.action === 'update';

  if (esc.hasEscalation && !m.confirmEscalation) {
    m.error = t(
      '此次更新包含新增能力声明，请先勾选下方确认框后再继续。',
      'Please check the confirmation box for added capabilities before continuing.',
    );
    render();
    return;
  }

  m.phase = 'installing';
  m.error = '';
  state.errorBanner = null;
  render();

  try {
    const res = await apiFetch('/api/github/install', {
      method: 'POST',
      body: {
        inspectToken: m.inspectToken || '',
        url: m.url,
        pluginRoot: m.selectedPluginRoot || pluginInfo.pluginRoot || '.',
        installMode: m.installMode || 'native',
        ...(m.installMode === 'replace' ? { replacementKey: pf.replacementKey } : {}),
        confirmEscalation: Boolean(m.confirmEscalation),
        ...(m.confirmEscalation && m.inspectResult?.escalation?.approvalKey ? { approvalKey: m.inspectResult.escalation.approvalKey } : {}),
        workspaceUris: state.workspaceUris,
      },
    });

    if (res.state) {
      applyServerState(res.state);
    }

    if (res.status === 'CONFLICT_CHOICE_REQUIRED') {
      const nextPf = {
        ...(m.inspectResult?.preflight || {}),
        action: 'conflict-prompt',
        replacementKey: res.replacementKey,
        conflictItem: res.conflict || m.inspectResult?.preflight?.conflictItem || null,
        canReplace:
          Array.isArray(res.choices) &&
          res.choices.includes('replace') &&
          res.conflict?.dir !== 'agy-market',
      };
      if (m.inspectResult) {
        m.inspectResult = { ...m.inspectResult, preflight: nextPf };
      }
      m.installMode = 'isolate';
      m.phase = 'preview';
      m.error = t(
        '检测到本地同名插件冲突，请选择隔离安装或覆盖替换后再确认。',
        'Local plugin name collision detected. Choose isolated install or replace and confirm again.',
      );
      return;
    }

    if (res.status === 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED') {
      if (m.inspectResult) {
        m.inspectResult = { ...m.inspectResult, escalation: res.escalation || m.inspectResult.escalation };
      }
      m.confirmEscalation = false;
      m.phase = 'preview';
      m.error = t(
        '检测到新增能力权限，请勾选确认框后再继续安装。',
        'New capabilities detected. Confirm via the checkbox to proceed.',
      );
      return;
    }

    if (res.ok || res.status === 'INSTALLED') {
      state.githubUrlModal = null;
      state.errorBanner = null;
      const installedDir = res.installedDir || pluginInfo.canonicalName || '';
      const installedVer = res.version || pluginInfo.version || '';
      const nom = res.nomination || m.inspectResult?.nomination || null;
      const isPublicUnlisted = Boolean(
        (res.isPublicRepo ?? m.inspectResult?.isPublicRepo) &&
          !(res.catalogMatch ?? m.inspectResult?.catalogMatch) &&
          nom?.issueUrl &&
          isSafeHttpUrl(nom.issueUrl),
      );
      state.nominationBanner = isPublicUnlisted
        ? {
            displayName: pluginInfo.displayName || installedDir || pluginLabel,
            repo: nom.repo || '',
            pluginRoot: nom.pluginRoot || pluginInfo.pluginRoot || '.',
            issueUrl: nom.issueUrl,
          }
        : null;
      markPluginVerifiedLatest(installedDir, res.id || pluginInfo.id || '');
      const opKind = isUpdate ? 'update' : 'install';
      const act = resolveActivationInfo(
        res.activation ? { ...pluginInfo, activation: res.activation } : pluginInfo,
        pluginInfo.capabilities || {},
        { operation: opKind, installedDir },
      );
      const needsPatchScript = hasAppAsarCapability(res, act, pluginInfo);
      const restartInfo = maybeTriggerRestartBanner({
        pluginName: pluginInfo.displayName || installedDir || pluginLabel,
        pluginDir: installedDir,
        pluginId: res.id || pluginInfo.id || '',
        operation: opKind,
        restartRequired: Boolean(res.restartRequired),
        reloadRequired: Boolean(res.reloadRequired),
        retiredBinaries: res.retiredBinaries || [],
        activation: act,
        requiresPatchScript: needsPatchScript,
      });

      const themeApplySubtext =
        !restartInfo && act?.applyThemeGuide
          ? getLocale() === 'en'
            ? act.reasonEn
            : act.reasonZh
          : '';
      showToast(
        `${t(isUpdate ? '更新已完成' : '安装已完成', isUpdate ? 'Updated' : 'Installed')}: ${installedDir}${installedVer ? ` ${formatV(installedVer)}` : ''}`,
        {
          subtext: restartInfo?.reason || themeApplySubtext,
          tone: 'ok',
          durationMs: needsPatchScript ? 9000 : restartInfo || themeApplySubtext ? 6500 : 4500,
        },
      );
      state.activeTab = 'installed';
      state.installedSearch = '';
      state.installedFilter = 'all';
      void checkUpdates(false, { silent: true, allowWhileBusy: true });
      if (state.conflicts.loaded) void loadConflicts({ silent: true });
      return;
    }

    const errMsg = res.error || res.status || t('通过 GitHub 链接安装失败', 'Install from GitHub URL failed');
    throw Object.assign(new Error(errMsg), { code: res.errorCode || res.status });
  } catch (err) {
    const errMsg = err?.message || String(err);
    if (err?.code === 'ERR_INSPECT_TOKEN_EXPIRED' || err?.code === 'ERR_INVALID_INSPECT_TOKEN') {
      openGithubUrlModal(m.url);
      state.githubUrlModal.error = errMsg;
      return;
    }
    setErrorBanner({
      title: t('GitHub 链接安装失败', 'GitHub URL Install Failed'),
      items: [{ pluginName: pluginLabel, message: errMsg }],
    });
    showToast(`${t('安装失败', 'Install failed')} (${pluginLabel}): ${errMsg}`, {
      tone: 'danger',
      durationMs: 8000,
    });
    if (state.githubUrlModal) {
      state.githubUrlModal.phase = 'preview';
      state.githubUrlModal.error = errMsg;
    }
  } finally {
    render();
  }
}

async function triggerDirectPluginUpdate({
  id = '',
  dir = '',
  displayName = '',
  source = '',
  updateChannel = '',
  targetRef = '',
  updateKind = '',
  trackBranch = '',
  repositoryUrl = '',
  preferUpstream = false,
  forceResync = false,
  confirmEscalation = false,
  approvalKey = '',
  _internalDelegated = false,
} = {}) {
  if (!_internalDelegated && isUpdateActionLocked()) return;
  const cleanDir = String(dir || '').trim();
  const targetId = String(id || cleanDir).trim();
  if (!targetId && !cleanDir) return;
  const label = String(displayName || cleanDir || targetId).trim();
  const notice = installedUpdateNotice(getGlobalInstalledByDirMap().get(cleanDir) || { dir: cleanDir });
  if (notice) {
    showToast(notice);
    return;
  }

  if (isSelfTarget(cleanDir, targetId)) {
    await triggerSelfUpdate({
      confirmEscalation,
      approvalKey,
      updateChannel,
      targetRef,
      _internalDelegated: true,
    });
    return;
  }

  state.busyId = targetId || cleanDir;
  state.errorBanner = null;
  render();
  try {
    const body = {
      ...(forceResync ? resyncRequest(getGlobalInstalledByDirMap().get(cleanDir), null) : {}),
      id: targetId,
      dir: cleanDir,
      confirmEscalation: Boolean(confirmEscalation),
      ...(confirmEscalation && approvalKey ? { approvalKey } : {}),
      workspaceUris: state.workspaceUris,
    };
    if (source) body.source = source;
    if (updateChannel) body.updateChannel = updateChannel;
    if (targetRef) body.targetRef = targetRef;
    if (updateKind) body.updateKind = updateKind;
    if (trackBranch) body.trackBranch = trackBranch;
    if (repositoryUrl) body.repositoryUrl = repositoryUrl;
    if (preferUpstream) body.preferUpstream = true;

    const res = await apiFetch('/api/update', {
      method: 'POST',
      body,
    });

    if (res.state) {
      applyServerState(res.state);
    }

    if (res.status === 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED') {
      const normEsc = normalizeInspectEscalation(res.escalation);
      const { byId: updById, byDir: updByDir } = getUpdateMaps();
      const loc = cleanDir ? getGlobalInstalledByDirMap().get(cleanDir) || getInstalledByDirMap().get(cleanDir) || null : null;
      const matchedUpd =
        (loc && findUpdateForLocal(loc, updById, updByDir)) ||
        (cleanDir && updByDir.get(cleanDir)) ||
        (targetId && updById.get(targetId)) ||
        null;
      const escInstalledCommitSha =
        res.installedCommitSha ||
        matchedUpd?.installedCommitSha ||
        String(loc?.receipt?.commitSha || '').slice(0, 7) ||
        '';
      const escLatestCommitSha =
        res.latestCommitSha ||
        matchedUpd?.latestCommitSha ||
        (updateKind === 'commit' && /^[0-9a-f]{7,40}$/i.test(String(targetRef || '').trim())
          ? String(targetRef).trim().slice(0, 7)
          : '');
      state.escalationModal = {
        mode: 'direct-update',
        items: [
          {
            id: targetId,
            dir: cleanDir,
            displayName: label,
            source,
            updateChannel,
            targetRef,
            updateKind,
            trackBranch,
            repositoryUrl,
            preferUpstream,
            forceResync: Boolean(forceResync),
            installedVersion: res.installedVersion || loc?.version || matchedUpd?.installedVersion || '?',
            targetVersion: res.targetVersion || matchedUpd?.latestVersion || '?',
            installedCommitSha: escInstalledCommitSha,
            latestCommitSha: escLatestCommitSha,
            escalation: {
              approvalKey: res.escalation?.approvalKey,
              addedBadges: normEsc.addedBadges,
              addedRemoteDomains: normEsc.addedDomains,
              addedHookEvents: normEsc.addedHooks,
            },
          },
        ],
      };
      return;
    }

    if (res.ok) {
      state.escalationModal = null;
      state.errorBanner = null;
      if (res.isSelfUpdate || res.willRestart) {
        startReconnectPolling(res.version || '');
        return;
      }
      const installedDir = String(res.installedDir || cleanDir).trim();
      markPluginVerifiedLatest(installedDir, targetId);
      if (cleanDir && cleanDir !== installedDir) {
        markPluginVerifiedLatest(cleanDir, targetId);
      }
      if (res.alreadyUpToDate || res.status === 'ALREADY_UP_TO_DATE') {
        const verStr = res.version ? formatV(res.version) : '';
        showToast(
          verStr
            ? t(`「${label}」当前已是最新版本（${verStr}）`, `"${label}" is already up to date (${verStr})`)
            : t(`「${label}」当前已是最新版本`, `"${label}" is already up to date`),
          { tone: 'ok', durationMs: 3500 },
        );
        return;
      }
      const loc = getGlobalInstalledByDirMap().get(installedDir) || getInstalledByDirMap().get(installedDir) || null;
      const { byId: catById, byDir: catByDir } = getCatalogMaps();
      const catEntry = loc ? catalogEntryForInstalled(loc, catById, catByDir) : catById.get(targetId);
      const act = resolveActivationInfo(
        res.activation ? { ...(catEntry || loc || {}), activation: res.activation } : catEntry || loc || {},
        catEntry?.capabilities || loc?.capabilities || {},
        { operation: 'update', installedDir },
      );
      const needsPatchScript = hasAppAsarCapability(res, act, catEntry, loc);
      const restartInfo = maybeTriggerRestartBanner({
        pluginName: label,
        pluginDir: installedDir,
        pluginId: targetId || catEntry?.id || '',
        operation: 'update',
        restartRequired: Boolean(res.restartRequired),
        reloadRequired: Boolean(res.reloadRequired),
        retiredBinaries: res.retiredBinaries || [],
        activation: act,
        requiresPatchScript: needsPatchScript,
      });
      const themeApplySubtext =
        !restartInfo && act?.applyThemeGuide
          ? getLocale() === 'en'
            ? act.reasonEn
            : act.reasonZh
          : '';
      showToast(
        `${t('更新已完成', 'Updated')}: ${installedDir}${res.version ? ` ${formatV(res.version)}` : ''}`,
        {
          subtext: restartInfo?.reason || themeApplySubtext,
          tone: 'ok',
          durationMs: needsPatchScript ? 9000 : restartInfo || themeApplySubtext ? 6500 : 4500,
        },
      );
      await checkUpdates(false, { silent: true, allowWhileBusy: true });
      if (state.conflicts.loaded) void loadConflicts({ silent: true });
    } else {
      throw new Error(res.error || res.status || t('插件更新未能完成', 'Plugin update did not complete'));
    }
  } catch (err) {
    const errMsg = err?.message || String(err);
    setErrorBanner({
      title: t('插件更新失败', 'Plugin Update Failed'),
      items: [{ pluginName: label, message: errMsg }],
      retryAction: {
        type: 'update-plugin-direct',
        id: targetId,
        dir: cleanDir,
        displayName: label,
        source,
        updateChannel,
        targetRef,
        updateKind,
        trackBranch,
        repositoryUrl,
        preferUpstream,
        forceResync: Boolean(forceResync),
      },
    });
    showToast(`${t('更新失败', 'Update failed')} (${label}): ${errMsg}`, {
      tone: 'danger',
      durationMs: 8000,
    });
  } finally {
    state.busyId = '';
    render();
  }
}

async function triggerUpdateLocalGithub(opts = {}) {
  return triggerDirectPluginUpdate(opts);
}

async function triggerSyncInstalledPlugin({ dir = '', id = '', displayName = '' } = {}) {
  if (isUpdateActionLocked()) return;
  const cleanDir = String(dir || '').trim();
  const targetId = String(id || cleanDir).trim();
  if (!cleanDir && !targetId) return;
  const label = String(displayName || cleanDir || targetId).trim();
  const notice = installedUpdateNotice(getGlobalInstalledByDirMap().get(cleanDir) || { dir: cleanDir });
  if (notice) {
    showToast(notice);
    return;
  }

  if (isSelfTarget(cleanDir, targetId)) {
    state.busyId = cleanDir || targetId;
    state.errorBanner = null;
    render();
    try {
      await checkUpdates(true, { silent: true, allowWhileBusy: true });
      if (state.updates.error) {
        state.busyId = '';
        showToast(`${t('检查更新失败', 'Update check failed')}: ${state.updates.error}`, {
          tone: 'danger',
          durationMs: 7000,
        });
        return;
      }
      const su = state.updates.selfUpdate || null;
      if (!su && state.updates.uncheckedDirs?.includes('agy-market')) {
        showToast(installedUpdateNotice({ dir: 'agy-market' }), { tone: 'warn' });
        return;
      }
      if (!su) {
        markPluginVerifiedLatest('agy-market', 'azwosile__agy-market');
        state.busyId = '';
        showToast(t('AGY Market 当前已是最新版本', 'AGY Market is already up to date'), {
          tone: 'ok',
          durationMs: 3500,
        });
        return;
      }
      await triggerSelfUpdate({
        confirmEscalation: false,
        updateChannel: su.updateChannel || '',
        targetVersion: su.latestVersion || '',
        targetRef: su.targetRef || '',
        _internalDelegated: true,
      });
    } finally {
      state.busyId = '';
      render();
    }
    return;
  }

  state.busyId = targetId || cleanDir;
  state.errorBanner = null;
  render();
  let delegated = false;
  try {
    await checkUpdates(true, { silent: true, allowWhileBusy: true });

    if (state.updates.error) {
      state.busyId = '';
      showToast(`${t('检查更新失败', 'Update check failed')}: ${state.updates.error}`, {
        tone: 'danger',
        durationMs: 7000,
      });
      return;
    }

    const { byId: updById, byDir: updByDir } = getUpdateMaps();
    const { byId: catById, byDir: catByDir } = getCatalogMaps();
    const loc = getGlobalInstalledByDirMap().get(cleanDir) || getInstalledByDirMap().get(cleanDir) || null;
    const checkedNotice = installedUpdateNotice(loc || { dir: cleanDir });
    if (checkedNotice) {
      showToast(checkedNotice);
      return;
    }
    const freshUpd = loc
      ? findUpdateForLocal(loc, updById, updByDir)
      : (() => {
          const cand = (cleanDir && updByDir.get(cleanDir)) || (targetId && updById.get(targetId)) || null;
          if (!cand || (cleanDir && cand.dir && cand.dir !== cleanDir)) return null;
          return isUpdateEffectiveForLocal(cand, null) ? cand : null;
        })();
    const catEntry = loc ? catalogEntryForInstalled(loc, catById, catByDir) : catById.get(freshUpd?.id || targetId);

    if (!freshUpd) {
      markPluginVerifiedLatest(cleanDir || loc?.dir || '', catEntry?.id || targetId);
      state.busyId = '';
      showToast(t(`「${label}」当前已是最新版本`, `"${label}" is already up to date`), {
        tone: 'ok',
        durationMs: 3500,
      });
      return;
    }

    delegated = true;
    await triggerDirectPluginUpdate({
      id: freshUpd.id || catEntry?.id || targetId,
      dir: freshUpd.dir || cleanDir,
      displayName: label,
      source: freshUpd.source || '',
      updateChannel: freshUpd.updateChannel || '',
      targetRef: freshUpd.targetRef || '',
      updateKind: freshUpd.updateKind || '',
      trackBranch: freshUpd.trackBranch || '',
      repositoryUrl: freshUpd.repositoryUrl || catEntry?.repository?.url || loc?.repositoryUrl || loc?.receipt?.repositoryUrl || '',
      preferUpstream: isDirectGithubUpdateItem(freshUpd),
      _internalDelegated: true,
    });
  } finally {
    if (!delegated) {
      state.busyId = '';
      render();
    }
  }
}

function startReconnectPolling(targetVersion = '') {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const previousVersion = state.serverState?.plugin?.version || '';
  state.reconnecting = {
    targetVersion,
    previousVersion,
    phase: 'restarting',
    attempts: 0,
    sawDown: false,
    timedOut: false,
  };
  render();

  const maxAttempts = 28;
  const poll = async () => {
    if (!state.reconnecting) return;
    state.reconnecting.attempts += 1;
    state.reconnecting.phase = 'polling';
    render();

    try {
      const fn = getFetchImpl();
      const res = await fn('/healthz', { method: 'GET', cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const versionChanged = Boolean(
          targetVersion && data?.version && String(data.version) === String(targetVersion),
        );
        const recovered =
          state.reconnecting.sawDown ||
          versionChanged ||
          state.reconnecting.attempts >= 3;
        if (recovered) {
          state.reconnecting = null;
          state.dismissedSelfVersion = '';
          writeStorage(SELF_OFFER_DISMISSED_KEY, '');
          render();
          await loadState(false);
          await checkUpdates(false, { silent: true });
          if (!state.updates.selfUpdate && !state.updates.error && !state.updates.uncheckedDirs?.includes('agy-market')) {
            state.verifiedLatestDirs.add('agy-market');
          }
          const versionBehind = Boolean(
            targetVersion && data?.version && String(data.version) !== String(targetVersion),
          );
          if (versionBehind) {
            maybeTriggerRestartBanner({
              pluginName: 'AGY Market',
              reloadRequired: true,
              activation: {
                level: 'reload-pane',
                reasonZh: 'AGY Market 已完成自更新，若界面未切换新版本请重开侧边栏。',
                reasonEn: 'AGY Market updated; reopen Sidebar if UI has not switched to the new version.',
              },
            });
          }
          showToast(
            versionBehind
              ? t(
                  `服务已恢复 (${formatV(data.version)})，若界面未切换请重开侧边栏`,
                  `Reconnected (${formatV(data.version)}); reopen Sidebar if UI did not refresh`,
                )
              : t(
                  `AGY Market 已重启并恢复服务${data?.version ? ` (${formatV(data.version)})` : ''}`,
                  `AGY Market reconnected${data?.version ? ` (${formatV(data.version)})` : ''}`,
                ),
            { tone: 'ok' },
          );
          return;
        }
      } else {
        state.reconnecting.sawDown = true;
      }
    } catch {
      if (state.reconnecting) state.reconnecting.sawDown = true;
    }

    if (!state.reconnecting) return;
    if (state.reconnecting.attempts >= maxAttempts) {
      state.reconnecting.timedOut = true;
      render();
      return;
    }
    reconnectTimer = setTimeout(poll, 900);
  };

  reconnectTimer = setTimeout(poll, 700);
}

function detailQuery(plugin) {
  const qs = new URLSearchParams();
  const loc = plugin?._localSelection;
  if (loc?.scope && (loc.scope !== 'global' || (plugin._localOnly && loc.path))) {
    qs.set('scope', loc.scope);
    qs.set('dir', loc.dir);
    if (loc.path) qs.set('localPath', loc.path);
    if (loc.scope === 'workspace') for (const uri of state.workspaceUris) qs.append('workspace', uri);
  }
  return qs;
}

function detailSourceKey(plugin) {
  return JSON.stringify([plugin.id, plugin.repository?.url || '', plugin.repository?.pluginRoot || '.',
    plugin._feedUrl || '', detailQuery(plugin).toString()]);
}

async function fetchDetailReadme(plugin) {
  if (!plugin) return;
  const seq = ++readmeRequestSeq;
  const locale = getLocale();
  const dir = plugin.installStatus?.installedDir || plugin.canonicalName || '';
  state.detailReadmeLoading = true;
  state.detailReadmeLocale = locale;
  state.detailReadmeError = '';
  render();
  try {
    const qs = detailQuery(plugin);
    if (plugin.id) qs.set('id', plugin.id);
    if (dir) qs.set('dir', dir);
    qs.set('locale', locale);
    const res = await apiFetch(`/api/readme?${qs.toString()}`);
    if (seq !== readmeRequestSeq) return;
    if (state.detailPlugin?.id === plugin.id) {
      state.detailReadme = res.markdown || '';
      if (res.unavailable || res.ok === false) state.detailReadmeError = t('README 暂时无法加载', 'Could not load the README');
      state.detailReadmeLocale = res.locale || locale;
      state.detailReadmeIsZh = Boolean(res.isTranslatedOrNativeZh || hasCjk(res.markdown || ''));
    }
  } catch {
    if (seq === readmeRequestSeq && state.detailPlugin?.id === plugin.id) {
      state.detailReadme = '';
      state.detailReadmeError = t('README 暂时无法加载', 'Could not load the README');
      state.detailReadmeIsZh = false;
    }
  } finally {
    if (seq === readmeRequestSeq && state.detailPlugin?.id === plugin.id) {
      state.detailReadmeLoading = false;
      render();
    }
  }
}

async function openPluginDetail(plugin, initialTab = 'overview') {
  state.detailPlugin = plugin;
  state.detailTab = initialTab;
  state.detailReadme = '';
  state.detailReadmeIsZh = false;
  state.detailReadmeLoading = true;
  render();

  if (initialTab === 'discuss') {
    void loadPluginDiscussions(plugin.id, false);
  }
  void fetchDetailReadme(plugin);
}

async function loadPluginDiscussions(pluginId, force = false) {
  if (!pluginId || state.detailPlugin?.id !== pluginId || credentialSavesInFlight) return;
  const qs = detailQuery(state.detailPlugin);
  const cache = state.discussionsCache;
  const cacheKey = detailSourceKey(state.detailPlugin);
  qs.set('id', pluginId);
  if (force) qs.set('force', '1');
  const cached = cache[cacheKey];
  // Another panel can switch credentials. On every visit ask the sidecar for its current session's cached result.
  if (!force && cached?.loading) return;
  cache[cacheKey] = { loading: true, data: cached?.data || null, error: '' };
  render();
  try {
    const res = await apiFetch(`/api/discussions?${qs}`);
    cache[cacheKey] = {
      loading: false,
      data: {
        url: res.url || '',
        newDiscussionUrl: res.newDiscussionUrl || '',
        items: Array.isArray(res.items) ? res.items : [],
        disabled: Boolean(res.disabled),
        needsToken: Boolean(res.needsToken),
        rateLimited: Boolean(res.rateLimited),
        warning: res.warning || '',
        tokenRejected: Boolean(res.tokenRejected),
      },
      error: res.ok === false ? res.error || '' : '',
    };
  } catch (err) {
    cache[cacheKey] = {
      loading: false,
      data: null,
      error: err?.message || String(err),
    };
  } finally {
    render();
  }
}

/** Update `.track2-pill` DOM state in place so `updatePrefs` avoids an extra full `render()`. */
function syncTrack2PillDom({
  saving = state.prefsSaving,
  enabled = Boolean(state.serverState?.prefs?.enableExperimentalTrack2),
} = {}) {
  const label = document.querySelector?.('.track2-pill');
  if (!label || !label.classList) return;
  label.classList.toggle('enabled', Boolean(enabled));
  label.classList.toggle('is-saving', Boolean(saving));
  label.setAttribute('aria-busy', saving ? 'true' : 'false');
  const input = label.querySelector?.('#track2-checkbox');
  if (input) {
    input.checked = Boolean(enabled);
    input.disabled = Boolean(saving);
    if (saving) input.setAttribute('aria-disabled', 'true');
    else input.removeAttribute('aria-disabled');
  }
  const icoWrap = label.querySelector?.('.track2-ico');
  if (icoWrap) {
    icoWrap.innerHTML = saving ? icon('refresh', 12, 'spin') : icon('flask', 12);
  }
  const existingText = label.querySelector?.('.track2-saving-text');
  if (saving) {
    const msg = t('切换中…', 'Switching…');
    if (existingText) {
      existingText.textContent = msg;
    } else if (typeof label.insertAdjacentHTML === 'function') {
      label.insertAdjacentHTML(
        'beforeend',
        `<span class="track2-saving-text" role="status">${escapeHtml(msg)}</span>`,
      );
    }
  } else if (existingText) {
    existingText.remove();
  }
}

const sourceFieldIds = new Set(['net-mode-select', 'mirror-prefix-input', 'primary-url-input', 'custom-feeds-textarea', 'github-token-input']);
const sourceDraft = new Map();

async function updatePrefs(patch, successMsg = '', submittedDraft = null) {
  const seq = ++prefsRequestSeq;
  const tokenChanged = 'githubToken' in patch || 'clearGithubToken' in patch;
  if (tokenChanged) {
    credentialSavesInFlight++;
    state.discussionsCache = {};
    if (state.detailPlugin && state.detailTab === 'discuss') render();
  }
  if (state.serverState && !state.serverState.prefs) {
    state.serverState.prefs = {};
  }
  const prefsObj = state.serverState?.prefs || null;
  const skipOptimistic = new Set(['githubToken', 'clearGithubToken', 'workspaceUris']);
  const rollback = {};
  const optimisticKeys = prefsObj ? Object.keys(patch).filter((k) => !skipOptimistic.has(k)) : [];
  for (const k of optimisticKeys) {
    rollback[k] = {
      hadOwn: Object.prototype.hasOwnProperty.call(prefsObj, k),
      value: prefsObj[k],
    };
    prefsObj[k] = patch[k];
    prefsLastSeq[k] = seq;
  }

  prefsInFlight += 1;
  state.prefsSaving = true;
  syncTrack2PillDom({
    saving: true,
    enabled: Boolean(state.serverState?.prefs?.enableExperimentalTrack2),
  });

  let rolledBackAny = false;
  try {
    const nextState = await apiFetch(submittedDraft ? '/api/sources' : '/api/prefs', {
      method: 'POST',
      body: { ...patch, workspaceUris: state.workspaceUris },
    });
    if (seq !== prefsRequestSeq) return;
    applyServerState(nextState);
    if (submittedDraft) {
      for (const [id, value] of submittedDraft) {
        if (sourceDraft.get(id) === value) sourceDraft.delete(id);
      }
    }
    const failed = submittedDraft && nextState.catalog?.failedCustomFeeds?.length;
    showToast(failed
      ? t(`设置已保存，${failed} 个自定义源未能加载`, `Settings saved. Could not load ${failed} custom feed(s).`)
      : nextState.catalog?.warnings?.length ? t('设置已保存，目录同步有提示', 'Settings saved with catalog sync notices')
      : successMsg || t('已保存源与网络加速设置', 'Saved catalog & mirror preferences'), { tone: failed || nextState.catalog?.warnings?.length ? 'warn' : 'ok' });
    if ('locale' in patch && state.detailPlugin) {
      void fetchDetailReadme(state.detailPlugin);
    }
    if ('githubToken' in patch || 'clearGithubToken' in patch || 'primaryCatalogUrl' in patch || 'networkMode' in patch) {
      void checkUpdates(true, { silent: true });
    }
  } catch (err) {
    if (state.serverState?.prefs) {
      for (const k of optimisticKeys) {
        if (prefsLastSeq[k] !== seq) continue;
        rolledBackAny = true;
        if (rollback[k].hadOwn) state.serverState.prefs[k] = rollback[k].value;
        else delete state.serverState.prefs[k];
      }
    }
    showToast(`${t('保存失败', 'Save error')}: ${err?.message || String(err)}`, { tone: 'danger' });
  } finally {
    if (tokenChanged && --credentialSavesInFlight === 0 && state.detailPlugin && state.detailTab === 'discuss') {
      void loadPluginDiscussions(state.detailPlugin.id);
    }
    prefsInFlight = Math.max(0, prefsInFlight - 1);
    state.prefsSaving = prefsInFlight > 0;
    if (!prefsInFlight && refreshAfterPrefs) {
      refreshAfterPrefs = false;
      void loadState(true);
    }
    syncTrack2PillDom({
      saving: state.prefsSaving,
      enabled: Boolean(state.serverState?.prefs?.enableExperimentalTrack2),
    });
    if (seq === prefsRequestSeq || rolledBackAny) {
      render();
    }
  }
}

function execCommandCopyFallback(text) {
  const ta = document.createElement('textarea');
  ta.value = String(text ?? '');
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  ta.style.pointerEvents = 'none';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    ta.setSelectionRange(0, ta.value.length);
  } catch {
    /* ignore */
  }
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    ta.remove();
  }
  return ok;
}

async function copyText(text, key, toastMsg = '') {
  const str = String(text ?? '');
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(str);
      copied = true;
    } catch {
      copied = execCommandCopyFallback(str);
    }
  } else {
    copied = execCommandCopyFallback(str);
  }

  if (copied) {
    state.copiedKey = key;
    if (toastMsg) {
      showToast(toastMsg, { tone: 'ok', durationMs: 2800 });
    } else {
      render();
    }
    setTimeout(() => {
      if (state.copiedKey === key) {
        state.copiedKey = '';
        render();
      }
    }, 1800);
  }
  return copied;
}

// ==========================================================================
// Rendering Helpers (UI Components)
// ==========================================================================

const SAFE_THEME_HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function sanitizeUiThemeColor(raw, fallback = '') {
  return typeof raw === 'string' && SAFE_THEME_HEX_RE.test(raw.trim()) ? raw.trim() : fallback;
}

function getThemesPreviewList(capabilities = {}) {
  const raw = Array.isArray(capabilities?.themesPreview) ? capabilities.themesPreview : [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || item.label || '').trim();
    if (!id) continue;
    const label = String(item.label || item.id || '').trim() || id;
    const mode = String(item.mode || '').toLowerCase() === 'light' ? 'light' : 'dark';
    const seeds = item.seeds && typeof item.seeds === 'object' ? item.seeds : {};
    out.push({
      id,
      label,
      mode,
      seeds: {
        background: sanitizeUiThemeColor(seeds.background, mode === 'light' ? '#f8fafc' : '#0f172a'),
        foreground: sanitizeUiThemeColor(seeds.foreground, mode === 'light' ? '#0f172a' : '#f1f5f9'),
        primary: sanitizeUiThemeColor(seeds.primary, '#6366f1'),
        card: sanitizeUiThemeColor(seeds.card, mode === 'light' ? '#ffffff' : '#1e293b'),
      },
      hasWallpapers: Boolean(item.hasWallpapers),
    });
    if (out.length >= 4) break;
  }
  return out;
}

function renderThemeSwatchStripHtml(capabilities = {}, { compact = true } = {}) {
  const items = getThemesPreviewList(capabilities);
  if (!items.length) return '';

  if (compact) {
    return `<div class="theme-swatch-strip" data-agy-theme-preview="1">${items
      .map((item) => {
        const modeTitle = item.mode === 'light' ? t('浅色主题', 'Light theme') : t('深色主题', 'Dark theme');
        const tip = `${item.label} · ${modeTitle}${item.hasWallpapers ? ` · ${t('含壁纸', 'Includes wallpapers')}` : ''}`;
        return `<span class="theme-swatch-chip" title="${escapeHtml(tip)}">
          <span class="theme-swatch-mini" style="--sw-bg:${item.seeds.background}">
            <span class="theme-swatch-dot" style="background:${item.seeds.card}"></span>
            <span class="theme-swatch-dot" style="background:${item.seeds.primary}"></span>
            <span class="theme-swatch-dot" style="background:${item.seeds.foreground}"></span>
          </span>
          <span class="theme-swatch-label">${escapeHtml(item.label)}</span>
          <span class="theme-swatch-mode" aria-hidden="true">${icon(item.mode === 'light' ? 'sun' : 'moon', 10)}</span>
          ${item.hasWallpapers ? `<span class="theme-swatch-wp">${icon('image', 9)}<span>${escapeHtml(t('壁纸', 'Wallpaper'))}</span></span>` : ''}
        </span>`;
      })
      .join('')}</div>`;
  }

  return `
    <div class="theme-preview-section" data-agy-theme-preview-detail="1">
      <div class="theme-preview-section-head">
        <span style="display:inline-flex;align-items:center;gap:6px">${icon('palette', 13)} ${escapeHtml(t('原生主题色板预览', 'Native Theme Palettes'))} (${items.length})</span>
        <span class="muted" style="font-size:10.8px;font-weight:500">${escapeHtml(t('安装后在 Plugins > Installed 点击 Apply 应用', 'Click Apply in Plugins > Installed after install'))}</span>
      </div>
      <div class="theme-preview-grid">
        ${items
          .map((item) => {
            const modeLabel = item.mode === 'light' ? t('浅色', 'Light') : t('深色', 'Dark');
            return `
              <div class="theme-detail-card">
                <div class="theme-detail-canvas" style="--sw-bg:${item.seeds.background};--sw-card:${item.seeds.card};--sw-fg:${item.seeds.foreground};--sw-primary:${item.seeds.primary}">
                  <span class="theme-detail-sample-card">${escapeHtml(item.label)}</span>
                  <span class="theme-detail-accent-pill" aria-hidden="true"></span>
                </div>
                <div class="theme-detail-meta">
                  <span class="theme-detail-name" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span>
                  <span style="display:inline-flex;align-items:center;gap:5px;flex-shrink:0">
                    ${item.hasWallpapers ? `<span class="theme-swatch-wp">${icon('image', 9)}<span>${escapeHtml(t('壁纸', 'Wallpaper'))}</span></span>` : ''}
                    <span class="muted" style="display:inline-flex;align-items:center;gap:3px">${icon(item.mode === 'light' ? 'sun' : 'moon', 10)}<span>${escapeHtml(modeLabel)}</span></span>
                  </span>
                </div>
                <div class="theme-detail-dots" aria-label="${escapeHtml(t('色板种子', 'Palette seeds'))}">
                  <span class="theme-swatch-dot" style="background:${item.seeds.background}" title="background: ${item.seeds.background}"></span>
                  <span class="theme-swatch-dot" style="background:${item.seeds.card}" title="card: ${item.seeds.card}"></span>
                  <span class="theme-swatch-dot" style="background:${item.seeds.primary}" title="primary: ${item.seeds.primary}"></span>
                  <span class="theme-swatch-dot" style="background:${item.seeds.foreground}" title="foreground: ${item.seeds.foreground}"></span>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderBadgesHtml(capabilities = {}, { maxCount = 0 } = {}) {
  const loc = getLocale();
  const badges = Array.isArray(capabilities?.badges) ? capabilities.badges : [];
  if (!badges.length) return '';

  const visible = maxCount > 0 && badges.length > maxCount ? badges.slice(0, maxCount) : badges;
  const hidden = maxCount > 0 && badges.length > maxCount ? badges.slice(maxCount) : [];

  const html = visible
    .map((id) => {
      const spec = getUiBadgeSpec(id);
      const label = cleanBadgeText(id, capabilities);
      const tip = loc === 'en' ? spec.descEn : spec.descZh;
      return `<span class="cap-badge tone-${escapeHtml(spec.tone)}" title="${escapeHtml(tip)}">${badgeIcon(id, 11)}<span>${escapeHtml(label)}</span></span>`;
    })
    .join('');

  if (hidden.length > 0) {
    const hiddenNames = hidden.map((id) => cleanBadgeText(id, capabilities)).join(' · ');
    return `${html}<span class="cap-badge is-more" title="${escapeHtml(hiddenNames)}">+${hidden.length}</span>`;
  }
  return html;
}

function renderFavoriteButtonHtml({ key, displayName = '', sizeClass = '' }) {
  if (!key) return '';
  const fav = isFavoritedKey(key);
  const icoSize = sizeClass === 'is-mini' ? 11 : sizeClass === 'is-drawer' ? 14 : 13;
  const label = fav
    ? t(`取消收藏「${displayName || key}」`, `Remove "${displayName || key}" from Favorites`)
    : t(`收藏「${displayName || key}」`, `Add "${displayName || key}" to Favorites`);
  return `
    <button
      type="button"
      class="fav-btn ${fav ? 'is-favorited' : ''} ${sizeClass}"
      data-action="toggle-favorite"
      data-fav-key="${escapeHtml(key)}"
      data-fav-name="${escapeHtml(displayName || '')}"
      data-stop-card="1"
      aria-pressed="${fav ? 'true' : 'false'}"
      aria-label="${escapeHtml(label)}"
      title="${escapeHtml(label)}"
    >${icon(fav ? 'starFilled' : 'star', icoSize)}</button>
  `;
}

function renderLogoHtml(iconUrl, name, { sizeClass = '', isSelf = false } = {}) {
  const monogram = String(name || 'P').trim().charAt(0).toUpperCase() || 'P';
  const cls = sizeClass ? `plugin-logo ${sizeClass}` : 'plugin-logo';
  const inner = isSelf
    ? BRAND_LOGO_SVG
    : iconUrl
      ? `<span class="plugin-monogram" aria-hidden="true">${escapeHtml(monogram)}</span><img src="${escapeHtml(iconUrl)}" alt="" loading="lazy" decoding="async" onload="if(this.naturalWidth>0)this.classList.add('is-loaded');else this.remove()" onerror="this.remove()" />`
      : `<span class="plugin-monogram" aria-hidden="true">${escapeHtml(monogram)}</span>`;
  return `
    <div class="plugin-logo-wrap">
      <div class="${cls}">
        ${inner}
      </div>
    </div>
  `;
}

function splitCardTitleTail(text) {
  const str = String(text || '');
  if (!str) return { head: '', tail: '' };
  if (typeof Intl?.Segmenter === 'function') {
    const segs = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(str)].map((s) => s.segment);
    const tail = segs.pop() || '';
    return { head: segs.join(''), tail };
  }
  const chars = Array.from(str);
  const tail = chars.pop() || '';
  return { head: chars.join(''), tail };
}

function renderCardTitleHtml(title, repoUrl) {
  const safeTitle = String(title || '').trim() || 'Plugin';
  if (isSafeHttpUrl(repoUrl)) {
    const { head, tail } = splitCardTitleTail(safeTitle);
    return `<a class="card-title-link" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" title="${escapeHtml(t(`打开 GitHub 仓库：${safeTitle}`, `Open GitHub repository: ${safeTitle}`))}">${escapeHtml(head)}<span class="title-ext-tail">${escapeHtml(tail)}<span class="title-ext-ico" aria-hidden="true">${icon('arrowUpRight', 12)}</span></span></a>`;
  }
  return `<span class="card-title-text" title="${escapeHtml(safeTitle)}">${escapeHtml(safeTitle)}</span>`;
}

function normalizeSidecarViewPath(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s || s === '/') return '/';
  if (s.startsWith('?') || s.startsWith('#')) return `/${s}`;
  return `/${s.replace(/^\/+/, '')}`;
}

function buildSidecarPaneUri(dir, folder, viewPath) {
  const cleanDir = String(dir || '').trim();
  const cleanFolder = String(folder || 'pane').trim() || 'pane';
  const normPath = normalizeSidecarViewPath(viewPath);
  const relPath = normPath.replace(/^\/+/, '');
  return `sidecar://${cleanDir}/${cleanFolder}/${relPath}`;
}

function parseSidecarPaneTarget(dir, sidecarPane) {
  if (!sidecarPane) return null;
  let targetDir = String(dir || '').trim();
  let folder = String(sidecarPane.sidecarFolder || '').trim();
  let viewPath = sidecarPane.viewPath || sidecarPane.path || '/';
  const rawUri = String(sidecarPane.uri || '').trim();
  const m = /^sidecar:\/\/([^/?#]+)\/([^/?#]+)((?:[/?#].*)?)$/i.exec(rawUri);
  if (m) {
    if (!targetDir && m[1]) targetDir = m[1];
    if (!folder && m[2]) folder = m[2];
    if (m[3]) viewPath = m[3];
  }
  if (!targetDir) return null;
  const finalFolder = folder || 'pane';
  const normPath = normalizeSidecarViewPath(viewPath);
  return {
    dir: targetDir,
    folder: finalFolder,
    viewPath: normPath,
    title: sidecarPane.title || targetDir,
    uri: buildSidecarPaneUri(targetDir, finalFolder, normPath),
  };
}

function renderOpenPaneButtonHtml({ dir, sidecarPane, enabled, btnClass = 'dock-btn is-pane', label = '' }) {
  // Never render redundant Pane button on AGY Market itself or on disabled plugins; NEVER emit raw sidecar:// <a href>!
  if (!dir || dir === 'agy-market' || !enabled || (!sidecarPane?.uri && !sidecarPane?.sidecarFolder)) return '';
  const target = parseSidecarPaneTarget(dir, sidecarPane);
  if (!target) return '';
  return `<button type="button" class="${btnClass}" data-action="open-pane" data-dir="${escapeHtml(target.dir)}" data-folder="${escapeHtml(target.folder)}" data-path="${escapeHtml(target.viewPath)}" data-title="${escapeHtml(target.title)}" data-uri="${escapeHtml(target.uri)}" data-stop-card="1" title="${escapeHtml(t(`打开「${target.title}」Sidebar 侧边栏`, `Open "${target.title}" Sidebar`))}">${icon('panel', 12)} <span>${escapeHtml(label || t('面板', 'Pane'))}</span></button>`;
}

function renderToggleSliderHtml({ dir, enabled, canToggle, toggleDisabledReason }) {
  if (!dir) return '';
  const reason = String(toggleDisabledReason || '');
  const isSelf = dir === 'agy-market' || reason === 'self';
  const isBusy = state.togglingDir === dir;
  const waiting = !isBusy && isPluginMutationBusy();
  const isLocked = isSelf || canToggle === false || waiting;
  const isOn = isSelf ? true : Boolean(enabled);

  let tooltip = isOn
    ? t('点击移入停放仓并禁用（免改 config.json）', 'Click to park & disable plugin (no config.json edits)')
    : t('点击从停放仓恢复并立即启用', 'Click to restore & enable plugin');
  let labelText = isBusy
    ? t('切换中…', 'Switching…')
    : isOn
      ? t('启用', 'Enabled')
      : t('已禁用', 'Disabled');

  if (isSelf) {
    tooltip = t('当前面板运行中 · 不可在市场面板内停用自身', 'Active panel running — cannot disable self inside pane');
    labelText = t('启用', 'Enabled');
  } else if (reason === 'host-disabled') {
    tooltip = t(
      '已在 Antigravity 宿主「Plugins (Customizations) > Installed」中禁用或正等待宿主审核，请在宿主中启用',
      'Disabled or awaiting host review in Antigravity Plugins (Customizations) > Installed',
    );
    labelText = t('宿主已禁用', 'Host Disabled');
  } else if (reason === 'workspace') {
    tooltip = t(
      '工作区级插件（.agents/plugins）由当前仓库管理；Antigravity v2.43+ 受限模式（Workspace Trust）下暂停运行',
      'Workspace plugin (.agents/plugins) managed by repository; paused in Antigravity v2.43+ Restricted Mode (Workspace Trust)',
    );
    labelText = t('工作区', 'Workspace');
  } else if (reason === 'builtin') {
    tooltip = t('Antigravity 内置插件不可停用', 'Built-in Antigravity plugin');
    labelText = t('内置', 'Built-in');
  } else if (waiting) {
    tooltip = t('当前插件操作完成后即可切换', 'Available when the current plugin operation finishes');
  }

  return `
    <button
      type="button"
      role="switch"
      aria-checked="${isOn ? 'true' : 'false'}"
      aria-label="${escapeHtml(tooltip)}"
      class="prism-toggle ${isOn ? 'is-on' : 'is-off'} ${isLocked ? 'is-locked' : ''} ${isBusy ? 'is-busy' : ''}"
      data-action="toggle-plugin"
      data-dir="${escapeHtml(dir)}"
      data-next-enabled="${isOn ? '0' : '1'}"
      data-stop-card="1"
      ${isLocked || isBusy ? 'disabled aria-disabled="true"' : ''}
    >
      <span class="prism-toggle-track" aria-hidden="true">
        <span class="prism-toggle-thumb">
          ${isBusy ? icon('refresh', 9, 'spin') : isLocked ? icon('lock', 10, 'prism-toggle-lock-ico') : '<span class="prism-toggle-thumb-core"></span>'}
        </span>
      </span>
      <span class="prism-toggle-label">
        <span>${escapeHtml(labelText)}</span>
      </span>
    </button>
  `;
}

function catalogSearchText(p) {
  const cap = p.capabilities || {};
  const labels = (cap.badges || []).flatMap(id => {
    const spec = getUiBadgeSpec(id);
    return [id, spec.zh, spec.en, cleanBadgeText(id, cap)];
  });
  const categories = (p.taxonomy?.categories || []).flatMap(id =>
    [id, CATEGORY_LABELS[id]?.zh, CATEGORY_LABELS[id]?.en]);
  const servers = (cap.mcpServers || []).map(server => typeof server === 'string' ? server : server?.name);
  const themeTerms = (cap.themesPreview || []).flatMap((item) => [item?.id, item?.label, item?.mode, item?.hasWallpapers ? 'wallpaper 壁纸' : '']);
  return [p.displayName, p.canonicalName, p.scopedName, p.id, resolveCatalogDescription(p, 'zh'),
    resolveCatalogDescription(p, 'en'), ...categories, ...(p.taxonomy?.tags || []), ...labels, ...servers,
    ...(cap.mcpRemoteDomains || []), ...themeTerms].filter(Boolean).join(' ').toLowerCase();
}

function pluginRepositoryUrl(plugin) {
  return plugin.repository?.url || plugin.repositoryUrl || plugin.receipt?.repositoryUrl || '';
}

function pluginAuthorName(plugin) {
  const declared = typeof plugin.author === 'string' ? plugin.author : plugin.author?.name;
  if (typeof declared === 'string' && declared.trim()) return declared.trim();
  const owner = plugin.repository?.owner;
  if (typeof owner === 'string' && owner.trim()) return owner.trim();
  return /^https?:\/\/[^/]+\/([^/?#]+)/i.exec(pluginRepositoryUrl(plugin))?.[1] ||
    /^(.+?)__/.exec(plugin.id || plugin.receipt?.id || '')?.[1] || '';
}

function comparePluginAuthors(a, b, locale) {
  const aName = pluginAuthorName(a);
  const bName = pluginAuthorName(b);
  if (Boolean(aName) !== Boolean(bName)) return aName ? -1 : 1;
  const root = p => String(p.repository?.pluginRoot || p.receipt?.pluginRoot || '.');
  return aName.localeCompare(bName, locale, { sensitivity: 'base' }) ||
    String(pluginRepositoryUrl(a)).localeCompare(String(pluginRepositoryUrl(b)), locale) ||
    root(a).localeCompare(root(b), locale) ||
    String(a.id || a.dir || '').localeCompare(String(b.id || b.dir || ''), locale);
}

// Replace only the slots belonging to a shared title. Explicit stars/date sorts keep their primary keys.
function orderCatalogNamesakes(ordered, sortBy, locale) {
  const groups = new Map();
  for (const [slot, plugin] of ordered.entries()) {
    const name = String(plugin.displayName || plugin.canonicalName || plugin.id || '').trim().toLowerCase();
    const priority = sortBy === 'stars' ? Number(plugin.repository?.stars || 0) : sortBy === 'updated' ? plugin.updatedAt || '' : '';
    const key = JSON.stringify([name, priority]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(slot);
  }
  for (const slots of groups.values()) {
    if (slots.length < 2) continue;
    const siblings = slots.map(slot => ordered[slot]).sort((a, b) => comparePluginAuthors(a, b, locale));
    slots.forEach((slot, i) => { ordered[slot] = siblings[i]; });
  }
  return ordered;
}

function getFilteredPlugins() {
  const list = state.serverState?.catalog?.plugins || [];
  const loc = getLocale();
  const q = state.search.trim().toLowerCase();

  const filtered = list.filter((p) => {
    if (state.category !== 'all') {
      const cats = p.taxonomy?.categories || [];
      if (!cats.includes(state.category)) return false;
      if (state.category === 'ui-themes' && state.themeSubFilter !== 'all') {
        const badges = p.capabilities?.badges || [];
        const previews = getThemesPreviewList(p.capabilities);
        const isNativeTheme = badges.includes('native-theme') || previews.length > 0;
        if (state.themeSubFilter === 'native-theme' && !isNativeTheme) return false;
        if (state.themeSubFilter === 'wallpapers' && !previews.some((tItem) => tItem.hasWallpapers)) return false;
      }
    }
    if (!q) return true;
    return catalogSearchText(p).includes(q);
  });

  return orderCatalogNamesakes(sortCatalogPlugins(filtered, { sortBy: state.sortBy, locale: loc }), state.sortBy, loc);
}

function renderRankingMetaPillsHtml(p) {
  const r = p?.ranking;
  const archived = Boolean(
    r?.archived ||
      p?.archived ||
      p?.repository?.archived ||
      p?.status === 'ARCHIVED' ||
      r?.status === 'ARCHIVED',
  );
  const stale =
    !archived &&
    Boolean(
      r?.stale ||
        p?.stale ||
        p?.status === 'STALE_WARNING' ||
        p?.status === 'STALE' ||
        r?.status === 'STALE_WARNING' ||
        r?.status === 'STALE',
    );
  const compatTier = typeof r?.compatTier === 'string' ? r.compatTier.toLowerCase() : '';
  const parts = [];
  if (archived) {
    parts.push(
      `<span class="meta-status-pill is-archived" title="${escapeHtml(t('上游 GitHub 仓库已归档（只读）', 'Upstream GitHub repository is archived'))}">ARCHIVED</span>`,
    );
  } else if (stale) {
    parts.push(
      `<span class="meta-status-pill is-stale" title="${escapeHtml(t('该插件较长时间未有新提交', 'No recent upstream updates'))}">STALE</span>`,
    );
  }
  if (compatTier === 'compatible') {
    parts.push(
      `<span class="meta-status-pill is-compat" title="${escapeHtml(t('多宿主兼容插件（可运行于 Antigravity）', 'Multi-host compatible plugin'))}">${escapeHtml(t('兼容', 'Compat'))}</span>`,
    );
  }
  return parts.join('');
}

function getCategoryCounts() {
  const plugins = state.serverState?.catalog?.plugins || [];
  const counts = { all: plugins.length };
  for (const p of plugins) {
    for (const c of p.taxonomy?.categories || []) {
      counts[c] = (counts[c] || 0) + 1;
    }
  }
  return counts;
}

function renderSkeletonGrid(count = 4) {
  return `
    <div class="cards-grid" aria-busy="true" aria-label="${escapeHtml(t('正在加载插件…', 'Loading plugins…'))}">
      ${Array.from({ length: count })
        .map(
          () => `
          <div class="skel-card">
            <div class="skel-row">
              <div class="skel skel-avatar"></div>
              <div style="flex:1;display:flex;flex-direction:column;gap:7px">
                <div class="skel skel-line" style="width:68%"></div>
                <div class="skel skel-line" style="width:42%"></div>
              </div>
            </div>
            <div class="skel skel-line" style="width:94%"></div>
            <div class="skel skel-line" style="width:76%"></div>
            <div class="skel-row">
              <div class="skel skel-pill"></div>
              <div class="skel skel-pill" style="width:96px"></div>
            </div>
          </div>
        `,
        )
        .join('')}
    </div>
  `;
}

// ==========================================================================
// Prominent Error Alert Banner, Smart Restart Banner & Overview Hero Strip
// ==========================================================================

function renderErrorAlertBanner() {
  const eb = state.errorBanner;
  if (!eb) return '';
  const items = Array.isArray(eb.items) ? eb.items : [];
  const hasRetry = Boolean(eb.retryAction);
  const updateActionLocked = isUpdateActionLocked();

  return `
    <div class="error-alert-banner" role="alert" aria-live="assertive" data-agy-error-banner="1">
      <div class="error-alert-main">
        <div class="error-alert-icon">${icon('alertTriangle', 14)}</div>
        <div class="error-alert-copy">
          <div class="error-alert-title">
            <span>${escapeHtml(eb.title)}</span>
          </div>
          ${
            items.length
              ? `<div class="error-alert-list">
                  ${items
                    .map(
                      (it) => `
                    <div class="error-alert-item">
                      ${it.pluginName ? `<span class="error-plugin-chip">${escapeHtml(it.pluginName)}</span>` : ''}
                      <span class="error-alert-detail">${escapeHtml(it.message)}</span>
                    </div>
                  `,
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>
      </div>
      <div class="error-alert-actions">
        ${
          hasRetry
            ? `<button type="button" class="btn btn-danger-solid btn-sm" data-action="retry-error-banner"${updateActionLocked ? ' disabled aria-disabled="true"' : ''}>
                ${icon('refresh', 12)}
                <span>${escapeHtml(t('重试', 'Retry'))}</span>
              </button>`
            : ''
        }
        <button type="button" class="icon-btn is-square" data-action="dismiss-error-banner" title="${escapeHtml(t('关闭错误提示', 'Dismiss alert'))}">${icon('close', 13)}</button>
      </div>
    </div>
  `;
}

function renderRestartBanner() {
  const rn = state.restartBanner;
  if (!rn) return '';
  const isHostRestart = rn.level === 'host-restart';
  const isNeedsReview = rn.level === 'needs-review';
  const op = rn.operation || 'update';
  const hasPatchTargets = Boolean(rn.requiresPatchScript && op !== 'uninstall');
  const patchTargets = Array.isArray(rn.patchTargets) ? rn.patchTargets : [];
  let bannerTitle = '';
  if (op === 'uninstall') {
    bannerTitle = isHostRestart
      ? t(
          '插件已卸载：请重启 Antigravity 客户端以彻底释放残留状态',
          'Plugin uninstalled: restart Antigravity to release remaining state',
        )
      : t(
          '插件已卸载：建议关闭目标侧边栏或刷新 MCP',
          'Plugin uninstalled: close target Sidebar or refresh MCP',
        );
  } else if (op === 'disable') {
    bannerTitle = isHostRestart
      ? t('插件已停用，请重启反重力', 'Plugin disabled. Restart Antigravity.')
      : t('插件已停用，请关闭对应侧栏或刷新 MCP', 'Plugin disabled. Close its sidebar or refresh MCP.');
  } else if (isNeedsReview) {
    bannerTitle = t(
      '安装已就绪：请在 Plugins (Customizations) > Installed 完成宿主审核并启用',
      'Installed: review and enable in Plugins (Customizations) > Installed',
    );
  } else if (op === 'enable' && hasPatchTargets) {
    bannerTitle = t('插件已启用，请按插件说明应用补丁并重启', 'Plugin enabled. Follow its patch instructions and restart.');
  } else if (hasPatchTargets) {
    bannerTitle =
      op === 'install'
        ? t(
            '安装已完成：请先运行插件自带补丁脚本再重启 Antigravity',
            'Installed: run bundled patch script before restarting Antigravity',
          )
        : t(
            '更新已就绪：请重新运行插件补丁脚本并重启 Antigravity',
            'Update applied: re-run bundled patch script and restart Antigravity',
          );
  } else if (op === 'install') {
    bannerTitle = isHostRestart
      ? t('安装已完成：请重启 Antigravity 客户端以生效', 'Installed: restart Antigravity to take effect')
      : t('安装已完成：建议重开目标侧边栏或刷新 MCP 生效', 'Installed: reopen Sidebar or refresh MCP');
  } else if (op === 'enable') {
    bannerTitle = isHostRestart
      ? t('插件已启用，请重启反重力以生效', 'Plugin enabled. Restart Antigravity to apply.')
      : t('状态已切换：建议重开目标侧边栏或刷新 MCP 生效', 'Status updated: reopen Sidebar or refresh MCP');
  } else {
    bannerTitle = isHostRestart
      ? t('更新已就绪：请重启 Antigravity 客户端以生效', 'Update applied: restart Antigravity to take effect')
      : t('更新已就绪：建议重开目标侧边栏或刷新 MCP 生效', 'Update applied: reopen Sidebar or refresh MCP');
  }
  return `
    <div class="restart-notice-banner ${isHostRestart ? 'is-host-restart' : isNeedsReview ? 'is-needs-review' : 'is-reload-pane'}" role="status" aria-live="polite" data-agy-restart-banner="1">
      <div class="restart-notice-main">
        <div class="restart-notice-icon">${icon(hasPatchTargets ? 'terminal' : isNeedsReview ? 'shield' : isHostRestart ? 'rocket' : 'refresh', 14)}</div>
        <div class="restart-notice-copy">
          <div class="restart-notice-title">
            <span>${escapeHtml(bannerTitle)}</span>
            ${rn.plugins.length ? `<span class="restart-notice-tags">${rn.plugins.map((n) => `<span class="restart-plugin-chip">${escapeHtml(n)}</span>`).join('')}</span>` : ''}
          </div>
          ${isNeedsReview && rn.reasons?.length ? `<div class="muted" style="font-size:11.4px;line-height:1.45">${escapeHtml(rn.reasons[0])}</div>` : ''}
          ${
            hasPatchTargets && patchTargets.length > 0
              ? `<div class="restart-patch-actions">
                  ${patchTargets
                    .map((pt) => {
                      const copyKey = `banner-asar-${pt.dir || pt.id || pt.name}`;
                      const isCopied = state.copiedKey === copyKey;
                      const copyToast = t(
                        `已复制插件目录：${pt.path}（请按文档运行补丁脚本如 node setup.cjs）`,
                        `Copied plugin folder: ${pt.path} (run bundled patch script e.g. node setup.cjs)`,
                      );
                      const copyBtn = pt.path
                        ? `<button type="button" class="btn btn-sm" data-action="copy-text" data-copy-key="${escapeHtml(copyKey)}" data-copy-val="${escapeHtml(pt.path)}" data-copy-toast="${escapeHtml(copyToast)}">
                            ${icon(isCopied ? 'check' : 'copy', 11)}
                            <span>${escapeHtml(
                              isCopied
                                ? t('已复制目录', 'Copied')
                                : patchTargets.length > 1
                                  ? t(`复制 ${pt.name} 目录`, `Copy ${pt.name} Path`)
                                  : t('复制插件目录', 'Copy Plugin Folder'),
                            )}</span>
                          </button>`
                        : '';
                      const docsBtn =
                        pt.dir || pt.id
                          ? `<button type="button" class="btn btn-sm" data-action="open-patch-docs" data-dir="${escapeHtml(pt.dir || '')}" data-id="${escapeHtml(pt.id || '')}">
                              ${icon('book', 11)}
                              <span>${escapeHtml(t('查看补丁文档', 'Patch Docs'))}</span>
                            </button>`
                          : '';
                      return `${copyBtn}${docsBtn}`;
                    })
                    .join('')}
                </div>`
              : ''
          }
        </div>
      </div>
      <div class="self-update-actions">
        <button type="button" class="icon-btn is-square" data-action="dismiss-restart-banner" title="${escapeHtml(t('知道了，收起提示', 'Dismiss notice'))}">${icon('close', 13)}</button>
      </div>
    </div>
  `;
}

function renderNominationBanner() {
  const nb = state.nominationBanner;
  if (!nb || !isSafeHttpUrl(nb.issueUrl)) return '';
  return `
    <div class="nomination-notice-banner" role="region" aria-label="${escapeHtml(t('分享公开插件到社区目录', 'Share public plugin with AGY Market'))}" data-agy-nomination-banner="1">
      <div class="nomination-notice-main">
        <div class="nomination-notice-icon">${icon('sparkle', 14)}</div>
        <div class="nomination-notice-copy">
          <div class="nomination-notice-title">
            <span>${escapeHtml(t('分享此公开插件到 AGY Market？', 'Share this public plugin with AGY Market?'))}</span>
            ${nb.repo ? `<span class="restart-plugin-chip">${escapeHtml(nb.repo)}${nb.pluginRoot && nb.pluginRoot !== '.' ? ` (${escapeHtml(nb.pluginRoot)})` : ''}</span>` : ''}
          </div>
          <div class="nomination-notice-reason">${escapeHtml(
            t(
              '仅预填公开仓库名与插件子目录至 GitHub 提名表单，不包含任何本机路径、用户名或 Token。',
              'Opens a pre-filled GitHub Issue with only owner/repo and pluginRoot — zero user, machine, or token info.',
            ),
          )}</div>
        </div>
      </div>
      <div class="self-update-actions">
        <a class="btn btn-primary btn-sm" href="${escapeHtml(nb.issueUrl)}" target="_blank" rel="noopener noreferrer">
          ${icon('plus', 12)}
          <span>${escapeHtml(t('去 GitHub 分享', 'Share on GitHub'))}</span>
          ${icon('external', 11)}
        </a>
        <button type="button" class="icon-btn is-square" data-action="dismiss-nomination-banner" title="${escapeHtml(t('关闭提示', 'Dismiss'))}">${icon('close', 13)}</button>
      </div>
    </div>
  `;
}

function renderOverviewInstalledDrawer(installed, activeCount) {
  const { byId: catById, byDir: catByDir } = getCatalogMaps();
  const sorted = [...installed].sort((a, b) => {
    const aOn = a.dir === 'agy-market' || Boolean(a.enabled);
    const bOn = b.dir === 'agy-market' || Boolean(b.enabled);
    if (aOn !== bOn) return aOn ? -1 : 1;
    const aSelf = a.dir === 'agy-market';
    const bSelf = b.dir === 'agy-market';
    if (aSelf !== bSelf) return aSelf ? -1 : 1;
    return String(a.displayName || a.dir || '').localeCompare(String(b.displayName || b.dir || ''), undefined, { sensitivity: 'base' });
  });

  const rowsHtml = sorted.length
    ? sorted
        .map((loc) => {
          const isSelf = loc.dir === 'agy-market';
          const catEntry = catalogEntryForInstalled(loc, catById, catByDir);
          const accent = resolveCardAccent(loc, catEntry);
          const displayName = loc.displayName || catEntry?.displayName || loc.dir;
          const isParked = !isSelf && !loc.enabled;
          const canToggle =
            loc.canToggle !== undefined
              ? loc.canToggle
              : loc.scope === 'global' && !isSelf && !loc.hostDisabled;
          const toggleDisabledReason =
            loc.toggleDisabledReason ||
            (isSelf ? 'self' : loc.hostDisabled ? 'host-disabled' : loc.scope !== 'global' ? loc.scope : '');
          const verText = loc.version && loc.version !== '0.0.0' && loc.version !== '?' ? formatV(loc.version) : '';
          const rawCats = catEntry?.taxonomy?.categories || loc?.taxonomy?.categories || [];
          const fallbackBadges = catEntry?.capabilities?.badges || loc?.capabilities?.badges || [];
          const resolvedCats = rawCats.length
            ? rawCats
            : fallbackBadges.includes('host-enhancement')
              ? ['ui-themes']
              : fallbackBadges.includes('mcp-stdio') || fallbackBadges.includes('mcp-remote')
                ? ['mcp-integrations']
                : fallbackBadges.includes('sidecar-ui')
                  ? ['developer-tools']
                  : fallbackBadges.includes('declarative-only')
                    ? ['skills-workflows']
                    : ['other'];
          const typeTagsHtml = renderCategoryTagsHtml(resolvedCats, { maxCount: 2, clickable: false });
          const paneBtnHtml = renderOpenPaneButtonHtml({
            dir: loc.dir,
            sidecarPane: loc.sidecarPane,
            enabled: loc.enabled,
          });

          return `
            <div class="overview-plugin-item ${isParked ? 'is-parked' : ''}" style="--card-accent:${accent.a1};--card-accent-2:${accent.a2}">
              <div class="overview-plugin-main" ${localDetailAttrs(loc)}>
                ${renderLogoHtml(catEntry?.media?.iconUrl, displayName, { sizeClass: 'is-xs', isSelf })}
                <div class="overview-plugin-text">
                  <span class="overview-plugin-name">${escapeHtml(displayName)}</span>
                  ${verText ? `<span class="overview-plugin-ver">${escapeHtml(verText)}</span>` : ''}
                </div>
                ${typeTagsHtml ? `<div class="overview-plugin-types">${typeTagsHtml}</div>` : ''}
              </div>
              <div class="overview-plugin-actions">
                ${paneBtnHtml}
                ${renderToggleSliderHtml({
                  dir: loc.dir,
                  enabled: loc.enabled,
                  canToggle,
                  toggleDisabledReason,
                })}
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="overview-installed-empty">${escapeHtml(t('当前尚未检测到已安装的本地插件。', 'No installed local plugins detected yet.'))}</div>`;

  return `
    <div class="overview-installed-drawer" aria-label="${escapeHtml(t('当前已有插件', 'Installed plugins'))}">
      <div class="overview-installed-list">
        ${rowsHtml}
      </div>
    </div>
  `;
}

function renderAuroraHeroStrip() {
  const catalogCount = state.serverState?.catalog?.plugins?.length || 0;
  const installed = state.serverState?.installed || [];
  const activeCount = installed.filter((x) => x.enabled).length;
  const updatesCount = getEffectiveUpdateItems().length;
  const summary = getConflictsSummary();
  const conflictTone = summary.critical > 0 ? 'tone-danger' : summary.total > 0 ? 'tone-warn' : 'tone-emerald';
  const conflictVal =
    summary.total === 0
      ? t('无冲突', '0 conflicts')
      : t(`${summary.total} 项冲突`, `${summary.total} Issue${summary.total > 1 ? 's' : ''}`);
  const expanded = Boolean(state.heroPluginsExpanded);

  return `
    <section class="aurora-hero" aria-label="${escapeHtml(t('工作区概览', 'Workspace Overview'))}">
      <div class="overview-strip">
        <div class="overview-items">
          <button type="button" class="overview-item tone-indigo" data-action="tab" data-tab="discover">
            <span class="overview-dot"></span>
            <span class="overview-label">${escapeHtml(t('已收录', 'Catalog'))}</span>
            <span class="overview-val">${catalogCount}</span>
          </button>
          <button type="button" class="overview-item tone-emerald" data-action="tab" data-tab="installed">
            <span class="overview-dot"></span>
            <span class="overview-label">${escapeHtml(t('运行中', 'Running'))}</span>
            <span class="overview-val">${activeCount} / ${installed.length}</span>
          </button>
          <button type="button" class="overview-item ${updatesCount > 0 ? 'tone-sky' : ''}" data-action="tab" data-tab="installed">
            <span class="overview-dot"></span>
            <span class="overview-label">${escapeHtml(t('可更新', 'Updates'))}</span>
            <span class="overview-val">${updatesCount}</span>
          </button>
          <button type="button" class="overview-item ${conflictTone}" data-action="tab" data-tab="conflicts">
            <span class="overview-dot"></span>
            <span class="overview-label">${escapeHtml(t('本地冲突', 'Conflicts'))}</span>
            <span class="overview-val">${escapeHtml(conflictVal)}</span>
          </button>
        </div>
        <button
          type="button"
          class="hero-collapse-btn${expanded ? ' is-expanded' : ''}"
          data-action="toggle-hero-plugins"
          aria-expanded="${expanded ? 'true' : 'false'}"
          aria-label="${escapeHtml(expanded ? t('收起当前已有插件列表', 'Hide installed plugins') : t('展开当前已有插件列表', 'Show installed plugins'))}"
        >
          ${icon(expanded ? 'chevronUp' : 'chevronDown', 13)}
        </button>
      </div>
      ${expanded ? renderOverviewInstalledDrawer(installed, activeCount) : ''}
    </section>
  `;
}

// ==========================================================================
// Favorites Resolution, Collapsible Pinned Favorites Shelf & Favorites Tab
// ==========================================================================

function matchesFavoriteSource(key, repositoryUrl, pluginRoot) {
  const saved = state.serverState?.prefs?.favoriteSources?.[key];
  if (!saved?.repositoryUrl) return true;
  const normalize = url => String(url || '').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
  return normalize(saved.repositoryUrl) === normalize(repositoryUrl) && (!saved.pluginRoot || saved.pluginRoot === (pluginRoot || '.'));
}

function resolveFavoriteEntries() {
  const { byId: catById, byDir: catByDir } = getCatalogMaps();
  const installedByDir = getInstalledByDirMap();
  const resolved = [];
  const seen = new Set();

  for (const rawKey of state.favorites) {
    const key = String(rawKey || '').trim();
    if (!key || seen.has(key)) continue;

    const savedOnly = key.startsWith('saved:') || key.startsWith('local:');
    const catalog = catById.get(key);
    if (!key.startsWith('copy:') && !savedOnly && catalog &&
        matchesFavoriteSource(key, catalog.repository?.url, catalog.repository?.pluginRoot)) {
      seen.add(key);
      const plugin = catById.get(key);
      const st = plugin.installStatus || {};
      const localItem = st.installedDir ? installedByDir.get(st.installedDir) || null : null;
      resolved.push({ key, kind: 'catalog', plugin, localItem });
      continue;
    }

    const installed = state.serverState?.installed || [];
    const fallbackLoc = key.startsWith('copy:') ? installed.find(x => x.favoriteKey === key)
      : savedOnly ? null
      : installed.find(x => x.scope === 'global' && (x.receipt?.id === key || x.dir === key) &&
        matchesFavoriteSource(key, x.receipt?.repositoryUrl || x.repositoryUrl, x.receipt?.pluginRoot || x.repositoryRoot));
    if (fallbackLoc) {
      seen.add(key);
      const catEntry = catalogEntryForInstalled(fallbackLoc, catById, catByDir);
      if (catEntry && !key.startsWith('copy:')) {
        resolved.push({ key, kind: 'catalog', plugin: catEntry, localItem: fallbackLoc });
      } else {
        resolved.push({ key, kind: 'local', loc: fallbackLoc, catEntry });
      }
    } else {
      const sources = state.serverState?.prefs?.favoriteSources || {};
      const source = Object.hasOwn(sources, key) ? sources[key] : {};
      resolved.push({ key, kind: 'saved', source, displayName: source.displayName || key.replace(/^local:/, '') });
    }
  }

  return resolved;
}

function favoriteDisplayName(entry) {
  return entry.displayName || entry.plugin?.displayName || entry.plugin?.canonicalName || entry.loc?.displayName || entry.loc?.dir || entry.key;
}

function renderSavedFavorite(entry) {
  const { key, source, displayName } = entry;
  const accent = CATEGORY_ACCENTS.other;
  const monogram = String(displayName || 'P').trim().charAt(0).toUpperCase() || 'P';
  return `<article class="plugin-card saved-favorite" style="--card-accent:${accent.a1};--card-accent-2:${accent.a2}">
    <div class="card-head">
      <div class="plugin-logo-wrap"><div class="plugin-logo"><span class="plugin-monogram" aria-hidden="true">${escapeHtml(monogram)}</span></div></div>
      <div class="card-title-wrap">
        <div class="card-title-row">
          <span class="card-title-text" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
          <div class="card-title-right">
            ${renderFavoriteButtonHtml({ key, displayName })}
          </div>
        </div>
        <div class="card-meta">
          <span class="card-slug" title="${escapeHtml(source.repositoryUrl || key)}">${escapeHtml(source.repositoryUrl || t('当前目录中找不到此插件', 'Unavailable in the current catalog'))}</span>
        </div>
      </div>
    </div>
    <div class="card-dock">
      <div class="dock-left"></div>
      <div class="dock-right">
        ${source.repositoryUrl ? `<button type="button" class="btn btn-primary btn-sm" data-action="inspect-favorite" data-key="${escapeHtml(key)}">${escapeHtml(t('预检安装', 'Review install'))}</button>` : ''}
      </div>
    </div>
  </article>`;
}

function renderFavoritesShelf() {
  const favEntries = resolveFavoriteEntries();
  if (favEntries.length === 0) return '';

  const { byId: updById, byDir: updByDir } = getUpdateMaps();

  if (state.favoritesShelfCollapsed) {
    return `
      <section class="fav-shelf is-collapsed" aria-label="${escapeHtml(t('我的收藏栏', 'My Favorites'))}">
        <div class="fav-shelf-head">
          <div class="fav-shelf-title-group">
            <span class="fav-shelf-star">${icon('starFilled', 13)}</span>
            <span class="fav-shelf-title">${escapeHtml(t('我的收藏栏', 'My Favorites'))}</span>
            <span class="fav-shelf-count">${favEntries.length}</span>
            <div class="fav-shelf-compact-chips">
              ${favEntries
                .slice(0, 5)
                .map((entry) => {
                  const name = favoriteDisplayName(entry);
                  const detailAttr = entry.kind === 'saved' ? 'data-action="tab" data-tab="favorites"'
                    : entry.kind === 'catalog' ? `data-action="detail" data-id="${escapeHtml(entry.plugin.id)}"`
                    : localDetailAttrs(entry.loc);
                  return `<button type="button" class="fav-mini-pill" ${detailAttr} title="${escapeHtml(name)}">${escapeHtml(name)}</button>`;
                })
                .join('')}
            </div>
          </div>
          <div class="fav-shelf-actions">
            <button type="button" class="ghost-link" data-action="tab" data-tab="favorites">${escapeHtml(t('全部收藏 ›', 'All ›'))}</button>
            <button type="button" class="hero-collapse-btn" data-action="toggle-favs-shelf" title="${escapeHtml(t('展开收藏栏', 'Expand favorites shelf'))}">
              ${icon('chevronDown', 12)} <span>${escapeHtml(t('展开', 'Expand'))}</span>
            </button>
          </div>
        </div>
      </section>
    `;
  }

  return `
    <section class="fav-shelf" aria-label="${escapeHtml(t('我的收藏栏', 'My Favorites'))}">
      <div class="fav-shelf-head">
        <div class="fav-shelf-title-group">
          <span class="fav-shelf-star">${icon('starFilled', 13)}</span>
          <span class="fav-shelf-title">${escapeHtml(t('我的收藏栏', 'My Favorites'))}</span>
          <span class="fav-shelf-count">${favEntries.length}</span>
        </div>
        <div class="fav-shelf-actions">
          <button type="button" class="ghost-link" data-action="tab" data-tab="favorites">${escapeHtml(t('管理全部 ›', 'Manage All ›'))}</button>
          <button type="button" class="hero-collapse-btn" data-action="toggle-favs-shelf" title="${escapeHtml(t('收起收藏栏', 'Collapse favorites shelf'))}">
            ${icon('chevronUp', 12)} <span>${escapeHtml(t('收起', 'Compact'))}</span>
          </button>
        </div>
      </div>

      <div class="fav-shelf-grid">
        ${favEntries
          .map((entry) => {
            if (entry.kind === 'saved') return renderSavedFavorite(entry);
            const isCat = entry.kind === 'catalog';
            const p = isCat ? entry.plugin : entry.catEntry;
            const loc = isCat ? entry.localItem : entry.loc;
            const displayName = (isCat ? p.displayName || p.canonicalName : loc.displayName || loc.dir) || entry.key;
            const version = loc?.version || p?.version || '0.0.0';
            const dir = loc?.dir || p?.installStatus?.installedDir || '';
            const isSelf = isSelfPluginIdentity(p, loc);
            const isEnabled = Boolean(loc ? loc.enabled : p?.installStatus?.enabled);
            const sidecarPane = loc?.sidecarPane || p?.installStatus?.sidecarPane || null;
            const upd = loc ? findUpdateForLocal(loc, updById, updByDir) : null;
            const hasUpdate = Boolean(upd || (loc && hasStaleSafeCatalogUpdate(p, loc)));
            const isSelfUpdate = Boolean(upd?.isSelf || isSelf);
            const isDirectGhUpdate = Boolean(upd && isDirectGithubUpdateItem(upd));
            const busyKey = p?.id || upd?.id || loc?.receipt?.id || dir;
            const isBusy = Boolean(
              (busyKey && state.busyId === busyKey) ||
                (dir && state.busyId === dir) ||
                (isSelf && state.selfUpdateBusy) ||
                (state.batchUpdating &&
                  ((busyKey && state.batchTargetIds.includes(busyKey)) || (dir && state.batchTargetIds.includes(dir)))),
            );
            const lockAttr = isUpdateActionLocked() ? ' disabled aria-disabled="true"' : '';
            const repoUrl = p?.repository?.url || loc?.repositoryUrl || loc?.receipt?.repositoryUrl || '';
            const accent = resolveCardAccent(loc || p, p);
            const iconUrl = p?.media?.iconUrl || '';
            const monogram = String(displayName).trim().charAt(0).toUpperCase() || 'P';

            let quickActionHtml = '';
            if (loc && isEnabled && sidecarPane?.uri && !isSelf) {
              quickActionHtml = renderOpenPaneButtonHtml({
                dir,
                sidecarPane,
                enabled: true,
                btnClass: 'dock-btn is-pane',
                label: t('面板', 'Pane'),
              });
            } else if (isBusy) {
              quickActionHtml = `<button type="button" class="btn btn-primary btn-sm" disabled aria-disabled="true" data-stop-card="1">${icon('refresh', 11, 'spin')} ${escapeHtml(t('处理中…', 'Working…'))}</button>`;
            } else if (hasUpdate && isSelfUpdate) {
              quickActionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="self-update" data-update-channel="${escapeHtml(upd?.updateChannel || '')}" data-target-version="${escapeHtml(upd?.latestVersion || p?.version || '')}" data-target-ref="${escapeHtml(upd?.targetRef || '')}" data-stop-card="1"${lockAttr}>${icon('update', 11)} ${escapeHtml(t('更新', 'Update'))}</button>`;
            } else if (hasUpdate && isDirectGhUpdate) {
              const targetId = upd?.id || p?.id || loc?.receipt?.id || dir;
              quickActionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="update-plugin-direct" data-id="${escapeHtml(targetId)}" data-dir="${escapeHtml(upd?.dir || dir)}" data-name="${escapeHtml(displayName)}" data-source="${escapeHtml(upd?.source || '')}" data-update-channel="${escapeHtml(upd?.updateChannel || '')}" data-target-ref="${escapeHtml(upd?.targetRef || '')}" data-update-kind="${escapeHtml(upd?.updateKind || '')}" data-track-branch="${escapeHtml(upd?.trackBranch || '')}" data-repo-url="${escapeHtml(upd?.repositoryUrl || repoUrl)}" data-stop-card="1"${lockAttr}>${icon('update', 11)} ${escapeHtml(t('更新', 'Update'))}</button>`;
            } else if (hasUpdate && p) {
              quickActionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="install" data-id="${escapeHtml(p.id)}" data-dir="${escapeHtml(upd?.dir || dir)}" data-stop-card="1"${lockAttr}>${icon('update', 11)} ${escapeHtml(t('更新', 'Update'))}</button>`;
            } else if (hasUpdate && loc) {
              const targetId = upd?.id || loc.receipt?.id || loc.dir;
              quickActionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="update-plugin-direct" data-id="${escapeHtml(targetId)}" data-dir="${escapeHtml(loc.dir)}" data-name="${escapeHtml(displayName)}" data-source="${escapeHtml(upd?.source || '')}" data-update-channel="${escapeHtml(upd?.updateChannel || '')}" data-target-ref="${escapeHtml(upd?.targetRef || '')}" data-update-kind="${escapeHtml(upd?.updateKind || '')}" data-track-branch="${escapeHtml(upd?.trackBranch || '')}" data-repo-url="${escapeHtml(upd?.repositoryUrl || repoUrl)}" data-stop-card="1"${lockAttr}>${icon('update', 11)} ${escapeHtml(t('更新', 'Update'))}</button>`;
            } else if (!loc && p) {
              quickActionHtml = `<button type="button" class="btn btn-primary btn-sm" data-action="install" data-id="${escapeHtml(p.id)}" data-stop-card="1"${lockAttr}>${icon('download', 11)} ${escapeHtml(t('安装', 'Install'))}</button>`;
            }

            const detailAttrs = isCat
              ? `data-action="detail" data-id="${escapeHtml(p.id)}"`
              : localDetailAttrs(loc);

            const updateShortLabel =
              upd?.updateKind === 'commit' && upd?.latestCommitSha
                ? `↑ ${upd.latestCommitSha}`
                : `↑ ${formatV(upd?.latestVersion || p?.version || '')}`;

            return `
              <div class="fav-shelf-item" style="--card-accent:${accent.a1};--card-accent-2:${accent.a2}" ${detailAttrs}>
                <div class="fav-shelf-item-left">
                  <div class="fav-mini-logo">
                    ${
                      isSelf
                        ? BRAND_LOGO_SVG
                        : iconUrl
                          ? `<span class="plugin-monogram" aria-hidden="true">${escapeHtml(monogram)}</span><img src="${escapeHtml(iconUrl)}" alt="" loading="lazy" decoding="async" onload="if(this.naturalWidth>0)this.classList.add('is-loaded');else this.remove()" onerror="this.remove()" />`
                          : `<span class="plugin-monogram" aria-hidden="true">${escapeHtml(monogram)}</span>`
                    }
                  </div>
                  <div class="fav-shelf-copy">
                    <span class="fav-shelf-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>
                    <span class="fav-shelf-meta">
                      <span>${escapeHtml(formatV(version))}</span>
                      ${hasUpdate ? `<span style="color:var(--m-sky);font-weight:700">${escapeHtml(updateShortLabel)}</span>` : loc ? `<span style="color:${isEnabled ? 'var(--m-ok)' : 'var(--m-muted)'}">${escapeHtml(isEnabled ? t('已启用', 'Active') : t('已停用', 'Parked'))}</span>` : ''}
                    </span>
                  </div>
                </div>
                <div class="fav-shelf-item-right">
                  ${quickActionHtml}
                  ${renderFavoriteButtonHtml({ key: entry.key, displayName, sizeClass: 'is-mini' })}
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    </section>
  `;
}

// ==========================================================================
// Discover Card & Discover View
// ==========================================================================

function renderPluginCard(p, updateById, installedByDir, updateByDir = null) {
  const loc = getLocale();
  const desc = resolveCatalogDescription(p, loc);
  const st = p.installStatus || {};
  const localItem = st.installedDir ? installedByDir.get(st.installedDir) || null : null;
  const isSelf = isSelfPluginIdentity(p);
  const resolvedUpdByDir = updateByDir || getUpdateMaps().byDir;
  const effectiveLoc =
    localItem ||
    (st.installed && !state.serverState && (!st.scope || st.scope === 'global')
      ? {
          dir: st.installedDir || (isSelf ? 'agy-market' : ''),
          scope: st.scope || 'global',
          version: st.installedVersion || '',
          receipt: { id: p.id },
        }
      : null);
  const upd = effectiveLoc ? findUpdateForLocal(effectiveLoc, updateById, resolvedUpdByDir) : null;
  const hasAnyUpdate = Boolean(upd || (st.installed && hasStaleSafeCatalogUpdate(p, effectiveLoc)));
  const isSelfUpdate = Boolean(upd?.isSelf || isSelf);
  const isDirectGhUpdate = Boolean(upd && isDirectGithubUpdateItem(upd));
  const isCommitUpdate = Boolean(upd && upd.updateKind === 'commit' && upd.latestCommitSha);
  const isBusy = Boolean(
    state.busyId === p.id ||
      (st.installedDir && state.busyId === st.installedDir) ||
      (isSelf && state.selfUpdateBusy) ||
      (state.batchUpdating &&
        (state.batchTargetIds.includes(p.id) || (st.installedDir && state.batchTargetIds.includes(st.installedDir)))),
  );
  const effectiveSlug = p.forceScopedInstall ? p.scopedName : p.canonicalName;
  const repoUrl = p.repository?.url || '';
  const discussUrl = deriveDiscussionsUrl(repoUrl);
  const relUpdated = formatRelativeTime(p.updatedAt);
  const accent = resolveCardAccent(p);
  const isEnabled = st.installed ? Boolean(localItem ? localItem.enabled : st.enabled) : false;
  const isParked = Boolean(st.installed && !isEnabled);
  const canToggle = localItem ? localItem.canToggle : st.canToggle;
  const toggleDisabledReason = localItem ? localItem.toggleDisabledReason : st.toggleDisabledReason;
  const favKey = String(p.id || '');
  const displayName = p.displayName || p.canonicalName;

  let versionChip = renderCardVersion(p.version);
  if (upd && st.installed) {
    const fromVer = localItem?.version || upd.installedVersion || st.installedVersion || '?';
    versionChip = isCommitUpdate
      ? renderCardVersion(fromVer, '', ` (${upd.installedCommitSha || String(localItem?.receipt?.commitSha || '').slice(0, 7) || 'HEAD'} → ${upd.latestCommitSha})`)
      : renderCardVersion(fromVer, upd.latestVersion);
  } else if (hasAnyUpdate && st.installed) {
    const fromVer = localItem?.version || st.installedVersion || '?';
    versionChip = renderCardVersion(fromVer, p.version);
  }

  const lockAttr = isUpdateActionLocked() ? ' disabled aria-disabled="true"' : '';
  let actionBtn = '';
  if (isBusy) {
    actionBtn = `<button type="button" class="btn btn-primary btn-sm" disabled aria-disabled="true">${icon('refresh', 12, 'spin')} ${escapeHtml(t('处理中…', 'Working…'))}</button>`;
  } else if (hasAnyUpdate) {
    const targetV = upd?.latestVersion || p.version;
    const updLabel = isCommitUpdate
      ? t(`更新 ${upd.latestCommitSha}`, `Update ${upd.latestCommitSha}`)
      : t(`更新 ${formatV(targetV)}`, `Update ${formatV(targetV)}`);
    if (isSelfUpdate) {
      actionBtn = `<button type="button" class="btn btn-update-outline btn-sm" data-action="self-update" data-update-channel="${escapeHtml(upd?.updateChannel || '')}" data-target-version="${escapeHtml(targetV)}" data-target-ref="${escapeHtml(upd?.targetRef || '')}" data-stop-card="1"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    } else if (isDirectGhUpdate) {
      actionBtn = `<button type="button" class="btn btn-update-outline btn-sm" data-action="update-plugin-direct" data-id="${escapeHtml(upd.id || p.id)}" data-dir="${escapeHtml(upd.dir || st.installedDir || p.canonicalName)}" data-name="${escapeHtml(displayName)}" data-source="${escapeHtml(upd.source || '')}" data-update-channel="${escapeHtml(upd.updateChannel || '')}" data-target-ref="${escapeHtml(upd.targetRef || '')}" data-update-kind="${escapeHtml(upd.updateKind || '')}" data-track-branch="${escapeHtml(upd.trackBranch || '')}" data-repo-url="${escapeHtml(upd.repositoryUrl || repoUrl)}" data-stop-card="1"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    } else {
      actionBtn = `<button type="button" class="btn btn-update-outline btn-sm" data-action="install" data-id="${escapeHtml(p.id)}" data-dir="${escapeHtml(upd?.dir || st.installedDir || '')}" data-stop-card="1"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    }
  } else if (st.installed) {
    actionBtn = `<button type="button" class="btn btn-installed btn-sm" data-action="detail" data-id="${escapeHtml(p.id)}">${icon('check', 12)} ${escapeHtml(t('详情', 'Details'))}</button>`;
  } else {
    actionBtn = `<button type="button" class="btn btn-primary btn-sm" data-action="install" data-id="${escapeHtml(p.id)}"${lockAttr}>${icon('download', 12)} ${escapeHtml(t('安装', 'Install'))}</button>`;
  }

  const dockLeftHtml = st.installed
    ? renderToggleSliderHtml({
        dir: st.installedDir || p.canonicalName,
        enabled: isEnabled,
        canToggle,
        toggleDisabledReason: isSelf ? 'self' : toggleDisabledReason,
      })
    : `
      ${discussUrl ? `<a class="dock-btn" href="${escapeHtml(discussUrl)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" title="${escapeHtml(t('打开 GitHub Discussions 社区讨论', 'Open GitHub Discussions'))}">${icon('message', 12)} <span>${escapeHtml(t('讨论', 'Discuss'))}</span></a>` : ''}
      ${isSafeHttpUrl(repoUrl) ? `<a class="dock-btn" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" title="${escapeHtml(t('查看 GitHub 源码仓库', 'View GitHub Repository'))}">${icon('external', 11)} <span>GitHub</span></a>` : ''}
    `;

  const paneBtnHtml = st.installed
    ? renderOpenPaneButtonHtml({
        dir: st.installedDir || p.canonicalName,
        sidecarPane: localItem?.sidecarPane || st.sidecarPane,
        enabled: isEnabled,
      })
    : '';

  const catTagsHtml = renderCategoryTagsHtml(p.taxonomy?.categories, { maxCount: 2, clickable: true });

  return `
    <article class="plugin-card ${hasAnyUpdate ? 'has-update' : ''} ${isParked ? 'is-parked' : ''}" style="--card-accent:${accent.a1};--card-accent-2:${accent.a2}">
      <div class="card-head" data-action="detail" data-id="${escapeHtml(p.id)}">
        ${renderLogoHtml(p.media?.iconUrl, displayName, { isSelf })}
        <div class="card-title-wrap">
          <div class="card-title-row">
            ${renderCardTitleHtml(displayName, repoUrl)}
            <div class="card-title-right">
              ${versionChip}
              ${renderFavoriteButtonHtml({ key: favKey, displayName })}
            </div>
          </div>
          <div class="card-meta">
            <span class="card-slug" title="${escapeHtml(effectiveSlug)}">${escapeHtml(effectiveSlug)}</span>
            <span class="meta-sep">·</span>
            <span class="meta-star" title="GitHub Stars">${icon('star', 11)} ${Number(p.repository?.stars || 0)}</span>
            ${relUpdated ? `<span class="meta-sep">·</span><span style="white-space:nowrap">${escapeHtml(relUpdated)}</span>` : ''}
            ${upd?.changelog ? `<span class="meta-sep">·</span><button type="button" class="notes-link" data-action="detail" data-id="${escapeHtml(p.id)}" data-detail-tab="changelog">${escapeHtml(t('更新内容 ›', 'Notes ›'))}</button>` : ''}
            ${p.forceScopedInstall ? `<span class="track-tag" title="Track 2 Experimental Topic">Track 2</span>` : ''}
            ${renderRankingMetaPillsHtml(p)}
          </div>
        </div>
      </div>

      <p class="card-desc" data-action="detail" data-id="${escapeHtml(p.id)}">${escapeHtml(desc)}</p>

      ${renderThemeSwatchStripHtml(p.capabilities, { compact: true })}

      <div class="badge-row" data-action="detail" data-id="${escapeHtml(p.id)}" data-detail-tab="capabilities">
        ${catTagsHtml}
        ${renderBadgesHtml(p.capabilities, { maxCount: 3 })}
      </div>

      <div class="card-dock">
        <div class="dock-left">
          ${dockLeftHtml}
        </div>
        <div class="dock-right">
          ${paneBtnHtml}
          ${st.installed && discussUrl ? `<a class="dock-btn" href="${escapeHtml(discussUrl)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" title="GitHub Discussions">${icon('message', 12)}</a>` : ''}
          ${actionBtn}
        </div>
      </div>
    </article>
  `;
}

function renderSelfUpdateBanner() {
  const su = state.updates.selfUpdate;
  if (!su || !isSelfBannerVisible()) return '';
  const selfLoc = getGlobalInstalledByDirMap().get('agy-market') || null;
  const fromV = selfLoc?.version || state.serverState?.plugin?.version || su.installedVersion || '?';
  const toV = su.latestVersion || '?';
  const fromClean = stripV(fromV);
  const toClean = stripV(toV);
  if (!fromClean || !toClean || fromClean === '?' || toClean === '?' || !isNewerVersion(toClean, fromClean)) {
    return '';
  }
  const updateActionLocked = isUpdateActionLocked();

  return `
    <div class="self-update-banner" data-agy-market-self-offer role="region" aria-label="${escapeHtml(t('插件市场更新提示', 'AGY Market Self-Update'))}">
      <div class="self-update-main">
        <div class="self-update-icon">${icon('sparkle', 14)}</div>
        <div class="self-update-text">
          <span class="self-update-title">${escapeHtml(t('AGY Market 有新版本可用', 'AGY Market update available'))}</span>
          <span class="version-delta">${escapeHtml(formatV(fromV))} → ${escapeHtml(formatV(toV))}</span>
        </div>
      </div>
      <div class="self-update-actions">
        ${su.changelog ? `<button type="button" class="btn btn-sm" data-action="open-self-changelog">${icon('history', 12)} ${escapeHtml(t('更新日志', 'Notes'))}</button>` : ''}
        <button type="button" class="btn btn-primary btn-sm" data-action="self-update" data-update-channel="${escapeHtml(su.updateChannel || '')}" data-target-version="${escapeHtml(su.latestVersion || '')}" data-target-ref="${escapeHtml(su.targetRef || '')}"${updateActionLocked ? ' disabled aria-disabled="true"' : ''}>
          ${state.selfUpdateBusy ? icon('refresh', 12, 'spin') : icon('update', 12)}
          ${escapeHtml(state.selfUpdateBusy ? t('正在更新…', 'Updating…') : t('立即更新市场', 'Update Market'))}
        </button>
        <button type="button" class="icon-btn is-square" data-action="dismiss-self-banner" title="${escapeHtml(t('暂时收起', 'Dismiss'))}">${icon('close', 13)}</button>
      </div>
    </div>
  `;
}

function getDiscoverFilterKey(prefs = state.serverState?.prefs || {}) {
  return [state.search, state.category, state.themeSubFilter, state.sortBy, Boolean(prefs.enableExperimentalTrack2)].join('\u0001');
}

function renderLoadMoreHtml(shown, total) {
  if (shown >= total) return '';
  const remaining = Math.max(0, total - shown);
  const nextBatch = Math.min(DISCOVER_PAGE_SIZE, remaining);
  return `<div class="load-more-wrap" id="load-more-wrap">
    <div id="load-more-sentinel" class="load-more-sentinel" aria-hidden="true"></div>
    <div class="load-more-meta">${escapeHtml(t(`已显示 ${shown} / ${total} 个插件`, `Showing ${shown} of ${total} plugins`))}</div>
    <button type="button" class="btn btn-sm load-more-btn" data-action="load-more">${escapeHtml(t(`加载更多（+${nextBatch}）`, `Load more (+${nextBatch})`))}</button>
  </div>`;
}

/** Append the next Discover page of up to 48 cards without rebuilding existing cards. */
function loadMorePlugins() {
  if (state.activeTab !== 'discover') return;
  const prefs = state.serverState?.prefs || {};
  const loc = getLocale();
  const pluginsRef = state.serverState?.catalog?.plugins || null;
  const cacheKey = `${getDiscoverFilterKey(prefs)}\u0001${loc}`;
  const plugins =
    lastFiltered.key === cacheKey &&
    lastFiltered.pluginsRef === pluginsRef &&
    lastFiltered.totalLen === (pluginsRef?.length || 0) &&
    Array.isArray(lastFiltered.plugins)
      ? lastFiltered.plugins
      : getFilteredPlugins();

  const next = plugins.slice(state.visibleLimit, state.visibleLimit + DISCOVER_PAGE_SIZE);
  if (!next.length) {
    const wrap = document.getElementById?.('load-more-wrap');
    if (wrap && typeof wrap.remove === 'function') wrap.remove();
    return;
  }

  const grid = document.getElementById?.('discover-grid');
  if (grid && typeof grid.insertAdjacentHTML === 'function') {
    const { byId: updById, byDir: updByDir } = getUpdateMaps();
    const installedByDir = getInstalledByDirMap();
    grid.insertAdjacentHTML('beforeend', next.map((p) => renderPluginCard(p, updById, installedByDir, updByDir)).join(''));
    state.visibleLimit = Math.min(plugins.length, state.visibleLimit + next.length);
    const wrap = document.getElementById?.('load-more-wrap');
    if (wrap) {
      wrap.outerHTML = renderLoadMoreHtml(state.visibleLimit, plugins.length);
    }
    setupLoadMoreObserver();
  } else {
    state.visibleLimit = Math.min(plugins.length, state.visibleLimit + next.length);
    render();
  }
}

function setupLoadMoreObserver() {
  if (loadMoreObserver) {
    loadMoreObserver.disconnect();
    loadMoreObserver = null;
  }
  if (state.activeTab !== 'discover') return;
  const sentinel = document.getElementById?.('load-more-sentinel');
  if (!sentinel || typeof IntersectionObserver !== 'function') return;
  loadMoreObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        loadMorePlugins();
      }
    },
    { root: null, rootMargin: '400px 0px' },
  );
  loadMoreObserver.observe(sentinel);
}

function syncHeaderNavOverflow() {
  const wrap = document.getElementById?.('header-nav-wrap');
  const strip = document.getElementById?.('header-nav-strip');
  if (!wrap || !strip || !wrap.classList) return;
  const scrollWidth = Number(strip.scrollWidth || 0);
  const wrapWidth = Number(wrap.clientWidth || 0);
  const wasOverflow = wrap.classList.contains('has-overflow');
  // Hysteresis prevents flicker at exact zoom boundaries: turn on if items exceed wrap width,
  // turn off only once items cleanly fit the full wrap width again.
  const canScroll = wasOverflow ? scrollWidth > wrapWidth - 2 : scrollWidth > wrapWidth + 2;
  wrap.classList.toggle('has-overflow', canScroll);
  const clientWidth = Number(strip.clientWidth || 0);
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  if (!canScroll && strip.scrollLeft > 0) {
    strip.scrollLeft = 0;
    state.headerNavScrollLeft = 0;
  }
  const scrollLeft = Number(strip.scrollLeft || 0);
  const canLeft = canScroll && scrollLeft > 2;
  const canRight = canScroll && maxScroll > 2 && scrollLeft < maxScroll - 2;
  wrap.classList.toggle('can-scroll-left', canLeft);
  wrap.classList.toggle('can-scroll-right', canRight);
}

function setupHeaderNavScrollControls() {
  if (headerNavResizeObserver) {
    headerNavResizeObserver.disconnect();
    headerNavResizeObserver = null;
  }
  const wrap = document.getElementById?.('header-nav-wrap');
  const strip = document.getElementById?.('header-nav-strip');
  if (!strip) return;
  syncHeaderNavOverflow();
  if (state.headerNavScrollLeft > 0) {
    strip.scrollLeft = state.headerNavScrollLeft;
    syncHeaderNavOverflow();
  }
  if (typeof strip.addEventListener === 'function') {
    strip.addEventListener(
      'scroll',
      () => {
        state.headerNavScrollLeft = strip.scrollLeft || 0;
        syncHeaderNavOverflow();
      },
      { passive: true },
    );
  }
  if (typeof ResizeObserver === 'function') {
    headerNavResizeObserver = new ResizeObserver(() => {
      syncHeaderNavOverflow();
    });
    headerNavResizeObserver.observe(strip);
    if (wrap) headerNavResizeObserver.observe(wrap);
  }
}

function syncChipStripOverflow() {
  const wrap = document.getElementById?.('discover-chip-wrap');
  const strip = document.getElementById?.('discover-chip-strip');
  if (!wrap || !strip || !wrap.classList) return;
  const scrollWidth = Number(strip.scrollWidth || 0);
  // Reserve both controls only when the categories exceed the whole row.
  // Using the narrower scrollport here would keep the gutters after resizing.
  const canScroll = scrollWidth > wrap.clientWidth + 2;
  wrap.classList.toggle('has-overflow', canScroll);
  const clientWidth = Number(strip.clientWidth || 0);
  const scrollLeft = Number(strip.scrollLeft || 0);
  const canLeft = canScroll && scrollLeft > 2;
  const canRight = canScroll && scrollLeft + clientWidth < scrollWidth - 2;
  wrap.classList.toggle('can-scroll-left', canLeft);
  wrap.classList.toggle('can-scroll-right', canRight);
}

function setupDiscoverChipStripControls() {
  if (chipStripResizeObserver) {
    chipStripResizeObserver.disconnect();
    chipStripResizeObserver = null;
  }
  if (state.activeTab !== 'discover') return;
  const strip = document.getElementById?.('discover-chip-strip');
  if (!strip) return;
  syncChipStripOverflow();
  if (state.chipStripScrollLeft > 0) {
    strip.scrollLeft = state.chipStripScrollLeft;
    syncChipStripOverflow();
  }
  if (typeof strip.addEventListener === 'function') {
    strip.addEventListener(
      'scroll',
      () => {
        state.chipStripScrollLeft = strip.scrollLeft || 0;
        syncChipStripOverflow();
      },
      { passive: true },
    );
  }
  if (typeof ResizeObserver === 'function') {
    chipStripResizeObserver = new ResizeObserver(() => {
      syncChipStripOverflow();
    });
    chipStripResizeObserver.observe(strip);
  }
}

function renderDiscoverView() {
  const prefs = state.serverState?.prefs || {};
  const loc = getLocale();
  const plugins = getFilteredPlugins();
  const catCounts = getCategoryCounts();
  const { byId: updById, byDir: updByDir } = getUpdateMaps();
  const installedByDir = getInstalledByDirMap();
  const installableUpds = getInstallableUpdates();
  const updateActionLocked = isUpdateActionLocked();

  const filterKey = getDiscoverFilterKey(prefs);
  if (filterKey !== state.discoverFilterKey) {
    state.discoverFilterKey = filterKey;
    state.visibleLimit = DISCOVER_PAGE_SIZE;
  }
  const pluginsRef = state.serverState?.catalog?.plugins || null;
  lastFiltered = {
    key: `${filterKey}\u0001${loc}`,
    pluginsRef,
    totalLen: pluginsRef?.length || 0,
    plugins,
  };
  const shownPlugins = plugins.slice(0, state.visibleLimit);

  const coreOrder = [
    'all',
    'monitoring-quota',
    'context-cache',
    'ui-themes',
    'agents-reasoning',
    'developer-tools',
    'mcp-integrations',
    'skills-workflows',
    'productivity',
  ];
  const allKnownKeys = [...new Set([...Object.keys(CATEGORY_LABELS), ...Object.keys(catCounts)])];
  const chipKeys = allKnownKeys.filter(
    (k) => k === 'all' || k === state.category || (catCounts[k] || 0) > 0 || (plugins.length === 0 && coreOrder.includes(k)),
  );

  return `
    ${renderAuroraHeroStrip()}

    <div class="filter-bar">
      <div class="filter-row-top">
        <div class="search-box">
          ${icon('search', 14, 'search-ico')}
          <input
            id="market-search-input"
            class="search-input"
            type="text"
            autocomplete="off"
            placeholder="${escapeHtml(t('搜索插件名称、能力、MCP 或标签…', 'Search plugins, capabilities, MCP, or tags…'))}"
            value="${escapeHtml(state.search)}"
          />
          ${
            state.search
              ? `<button type="button" class="search-clear" data-action="clear-search" title="${escapeHtml(t('清空搜索', 'Clear search'))}">${icon('close', 11)}</button>`
              : `<span class="search-kbd" aria-hidden="true">/</span>`
          }
        </div>

        <select id="market-sort-select" class="select-input" aria-label="${escapeHtml(t('排序方式', 'Sort by'))}">
          <option value="recommended" ${state.sortBy === 'recommended' ? 'selected' : ''}>${escapeHtml(t('综合推荐', 'Recommended'))}</option>
          <option value="stars" ${state.sortBy === 'stars' ? 'selected' : ''}>${escapeHtml(t('按星标排序', 'Most Stars'))}</option>
          <option value="updated" ${state.sortBy === 'updated' ? 'selected' : ''}>${escapeHtml(t('最近更新', 'Recently Updated'))}</option>
          <option value="name" ${state.sortBy === 'name' ? 'selected' : ''}>${escapeHtml(t('按名称排序', 'Name A–Z'))}</option>
        </select>

        <label class="track2-pill ${prefs.enableExperimentalTrack2 ? 'enabled' : ''}${state.prefsSaving ? ' is-saving' : ''}" aria-busy="${state.prefsSaving ? 'true' : 'false'}" title="${escapeHtml(t('开启 GitHub Topic 自动发现 (Track 2)，自动采用 <owner>--<slug> 隔离命名', 'Enable experimental GitHub topic discovery (Track 2) with automatic scoped isolation'))}">
          <input id="track2-checkbox" type="checkbox" ${prefs.enableExperimentalTrack2 ? 'checked' : ''}${state.prefsSaving ? ' disabled aria-disabled="true"' : ''} />
          <span class="switch-track" aria-hidden="true"></span>
          <span class="track2-ico" aria-hidden="true">${state.prefsSaving ? icon('refresh', 12, 'spin') : icon('flask', 12)}</span>
          <span>Track 2</span>
          ${state.prefsSaving ? `<span class="track2-saving-text" role="status">${escapeHtml(t('切换中…', 'Switching…'))}</span>` : ''}
        </label>
      </div>

      <div class="chip-strip-wrap" id="discover-chip-wrap">
        <button type="button" class="chip-scroll-btn is-prev" data-action="scroll-chips" data-dir="-1" aria-label="${escapeHtml(t('向左滚动标签', 'Scroll categories left'))}">${icon('chevronLeft', 14)}</button>
        <div class="chip-strip" id="discover-chip-strip" role="tablist" aria-label="${escapeHtml(t('插件分类', 'Categories'))}">
          ${chipKeys
            .map((key) => {
              const label = CATEGORY_LABELS[key]?.[loc] || CATEGORY_LABELS[key]?.zh || key;
              const n = catCounts[key] || 0;
              return `<button type="button" class="cat-chip ${state.category === key ? 'active' : ''}" data-action="category" data-category="${escapeHtml(key)}">${escapeHtml(label)}${n > 0 ? `<span class="cat-chip-n">${n}</span>` : ''}</button>`;
            })
            .join('')}
        </div>
        <button type="button" class="chip-scroll-btn is-next" data-action="scroll-chips" data-dir="1" aria-label="${escapeHtml(t('向右滚动标签', 'Scroll categories right'))}">${icon('chevronRight', 14)}</button>
      </div>
    </div>

    <div class="main-scroll">
      ${renderCatalogWarnings()}
      ${
        state.category === 'ui-themes'
          ? (() => {
              const allUiThemes = (state.serverState?.catalog?.plugins || []).filter((p) =>
                (p.taxonomy?.categories || []).includes('ui-themes'),
              );
              const nativeThemeCount = allUiThemes.filter(
                (p) => (p.capabilities?.badges || []).includes('native-theme') || getThemesPreviewList(p.capabilities).length > 0,
              ).length;
              const wpThemeCount = allUiThemes.filter((p) =>
                getThemesPreviewList(p.capabilities).some((tItem) => tItem.hasWallpapers),
              ).length;
              return `<div class="theme-filter-strip" data-agy-theme-filter-strip="1">
                <div class="theme-filter-pills" role="group" aria-label="${escapeHtml(t('原生主题筛选', 'Native theme filters'))}">
                  <button type="button" class="theme-filter-pill ${state.themeSubFilter === 'all' ? 'active' : ''}" data-action="theme-subfilter" data-subfilter="all">
                    <span>${escapeHtml(t('全部美化', 'All Themes & UI'))}</span>
                    <span class="cat-chip-n">${allUiThemes.length}</span>
                  </button>
                  <button type="button" class="theme-filter-pill ${state.themeSubFilter === 'native-theme' ? 'active' : ''}" data-action="theme-subfilter" data-subfilter="native-theme">
                    ${icon('palette', 11)}
                    <span>${escapeHtml(t('原生主题', 'Native Themes'))}</span>
                    <span class="cat-chip-n">${nativeThemeCount}</span>
                  </button>
                  <button type="button" class="theme-filter-pill ${state.themeSubFilter === 'wallpapers' ? 'active' : ''}" data-action="theme-subfilter" data-subfilter="wallpapers">
                    ${icon('image', 11)}
                    <span>${escapeHtml(t('含壁纸', 'With Wallpapers'))}</span>
                    <span class="cat-chip-n">${wpThemeCount}</span>
                  </button>
                </div>
                <span class="theme-filter-tip">${escapeHtml(t('原生主题安装后在 Plugins > Installed 点击 Apply 即可切换，无需 CDP', 'Native themes apply via Plugins > Installed → Apply (zero CDP)'))}</span>
              </div>`;
            })()
          : ''
      }
      ${state.catalogError ? `<div class="empty-state" role="status">
        <div class="empty-title">${escapeHtml(t('目录加载失败', 'Could not load the catalog'))}</div>
        <div class="empty-sub">${escapeHtml(state.catalogError)}</div>
        <button type="button" class="btn btn-sm" data-action="retry-catalog"${state.loading ? ' disabled' : ''}>${escapeHtml(t('重新加载目录', 'Retry catalog'))}</button>
      </div>` : ''}

      ${
        state.batchUpdating || installableUpds.length > 0
          ? `<div class="quick-update-strip">
              <div class="quick-update-left">
                ${icon('update', 14)}
                <span>${escapeHtml(
                  state.batchUpdating && installableUpds.length === 0
                    ? t('正在批量更新已安装插件…', 'Updating installed plugins…')
                    : t(`有 ${installableUpds.length} 个已安装插件可立即更新`, `${installableUpds.length} installed plugin update(s) ready`),
                )}</span>
              </div>
              <div class="quick-update-actions">
                <button type="button" class="btn btn-sm" data-action="tab" data-tab="installed">${escapeHtml(t('查看详情', 'Review'))}</button>
                <button type="button" class="btn btn-update btn-sm" data-action="update-all"${updateActionLocked ? ' disabled aria-disabled="true"' : ''}>
                  ${state.batchUpdating ? icon('refresh', 12, 'spin') : icon('update', 12)}
                  ${escapeHtml(state.batchUpdating ? t('正在一键更新…', 'Updating All…') : t('一键更新', 'Update All'))}
                </button>
              </div>
            </div>`
          : ''
      }

      ${
        state.loading && !plugins.length
          ? renderSkeletonGrid(4)
          : plugins.length
            ? `<div class="cards-grid" id="discover-grid">${shownPlugins.map((p) => renderPluginCard(p, updById, installedByDir, updByDir)).join('')}</div>${renderLoadMoreHtml(shownPlugins.length, plugins.length)}`
            : (() => {
                if (state.catalogError) return '';
                const prefillUrl = extractGithubPrefillUrl(state.search);
                const prefillAttr = prefillUrl ? ` data-prefill-url="${escapeHtml(prefillUrl)}"` : '';
                const hasActiveFilter = Boolean(state.search || state.category !== 'all');
                return `<div class="empty-state">
                  <div class="empty-icon">${icon('search', 20)}</div>
                  <div class="empty-title">${escapeHtml(t('当前筛选条件下暂无插件', 'No matching plugins found'))}</div>
                  <div class="empty-sub">${escapeHtml(
                    hasActiveFilter
                      ? t(
                          '尝试更换搜索关键词、重置分类筛选，或直接粘贴 GitHub 仓库链接添加未收录插件。',
                          'Try another query, reset filters, or add an unlisted plugin directly via its GitHub URL.',
                        )
                      : t(
                          '可在「源与设置」配置自定义目录源，或点击右上角「链接添加」直接通过 GitHub 链接安装插件。',
                          'Configure a custom feed in Sources, or click "Add URL" in the top bar to install via GitHub URL.',
                        ),
                  )}</div>
                  <div class="empty-actions">
                    ${
                      hasActiveFilter
                        ? `<button type="button" class="btn btn-sm" data-action="reset-filters">${escapeHtml(t('重置筛选条件', 'Reset Filters'))}</button>`
                        : ''
                    }
                    <button type="button" class="btn btn-primary btn-sm" data-action="open-github-url-modal"${prefillAttr}>
                      ${icon('link', 12)}
                      <span>${escapeHtml(
                        prefillUrl
                          ? t('解析并添加此 GitHub 链接', 'Add This GitHub URL')
                          : t('通过 GitHub 链接添加', 'Add via GitHub URL'),
                      )}</span>
                    </button>
                  </div>
                </div>`;
              })()
      }
    </div>
  `;
}

// ==========================================================================
// Favorites Tab View (`★ 收藏`)
// ==========================================================================

function renderFavoritesView() {
  const loc = getLocale();
  const allFavs = resolveFavoriteEntries();
  const { byId: updById, byDir: updByDir } = getUpdateMaps();
  const { byId: catById, byDir: catByDir } = getCatalogMaps();
  const installedByDir = getInstalledByDirMap();
  const q = state.favoritesSearch.trim().toLowerCase();

  let filtered = allFavs.filter((entry) => {
    if (!q) return true;
    if (entry.kind === 'saved') return [entry.displayName, entry.key, entry.source.repositoryUrl].join(' ').toLowerCase().includes(q);
    if (entry.kind === 'catalog') {
      const p = entry.plugin;
      return catalogSearchText(p).includes(q);
    }
    const l = entry.loc;
    const desc = resolveInstalledDescription(l, entry.catEntry);
    const hay = `${l.displayName || ''} ${l.name || ''} ${l.dir || ''} ${desc} ${l.description || ''}`.toLowerCase();
    return hay.includes(q);
  });

  if (state.favoritesSortBy === 'stars') {
    filtered = [...filtered].sort((a, b) => {
      const sa = Number(a.plugin?.repository?.stars || a.catEntry?.repository?.stars || 0);
      const sb = Number(b.plugin?.repository?.stars || b.catEntry?.repository?.stars || 0);
      return sb - sa;
    });
  } else if (state.favoritesSortBy === 'name') {
    filtered = [...filtered].sort((a, b) => {
      return favoriteDisplayName(a).localeCompare(favoriteDisplayName(b), loc) ||
        comparePluginAuthors(a.plugin || a.loc || a.source, b.plugin || b.loc || b.source, loc);
    });
  }

  return `
    ${renderAuroraHeroStrip()}

    <div class="filter-bar">
      <div class="filter-row-top">
        <div class="search-box">
          ${icon('search', 14, 'search-ico')}
          <input
            id="favorites-search-input"
            class="search-input"
            type="text"
            autocomplete="off"
            placeholder="${escapeHtml(t('搜索已收藏插件名称、简介或标签…', 'Search favorited plugins by name, description, or tags…'))}"
            value="${escapeHtml(state.favoritesSearch)}"
          />
          ${
            state.favoritesSearch
              ? `<button type="button" class="search-clear" data-action="clear-favorites-search" title="${escapeHtml(t('清空搜索', 'Clear search'))}">${icon('close', 11)}</button>`
              : `<span class="search-kbd" aria-hidden="true">/</span>`
          }
        </div>

        <select id="favorites-sort-select" class="select-input" aria-label="${escapeHtml(t('排序方式', 'Sort by'))}">
          <option value="added" ${state.favoritesSortBy === 'added' ? 'selected' : ''}>${escapeHtml(t('按收藏顺序', 'Recently Starred'))}</option>
          <option value="stars" ${state.favoritesSortBy === 'stars' ? 'selected' : ''}>${escapeHtml(t('按星标排序', 'Most Stars'))}</option>
          <option value="name" ${state.favoritesSortBy === 'name' ? 'selected' : ''}>${escapeHtml(t('按名称排序', 'Name A–Z'))}</option>
        </select>
      </div>
    </div>

    <div class="main-scroll">
      ${
        allFavs.length === 0
          ? `<div class="empty-state">
              <div class="empty-icon" style="background:var(--m-warn-soft);border-color:var(--m-warn-border);color:var(--m-warn)">${icon('starFilled', 22)}</div>
              <div class="empty-title">${escapeHtml(t('还没有收藏的插件', 'No favorited plugins yet'))}</div>
              <div class="empty-sub">${escapeHtml(t('点击任意插件卡片或详情页右上角的 ☆ 即可收藏，随时在此集中查看与管理。', 'Click ☆ on any plugin card or detail drawer to star it and manage your favorites here.'))}</div>
              <button type="button" class="btn btn-primary btn-sm" data-action="tab" data-tab="discover">${icon('compass', 12)} ${escapeHtml(t('去探索插件市场', 'Browse Discover'))}</button>
            </div>`
          : filtered.length === 0
            ? `<div class="empty-state">
                <div class="empty-icon">${icon('search', 20)}</div>
                <div class="empty-title">${escapeHtml(t('未找到匹配的收藏插件', 'No matching favorites'))}</div>
                <div class="empty-sub">${escapeHtml(t('尝试更换关键词或清空搜索条件。', 'Try a different keyword or clear the search input.'))}</div>
                <button type="button" class="btn btn-sm" data-action="clear-favorites-search">${escapeHtml(t('清空搜索', 'Clear Search'))}</button>
              </div>`
            : `<div class="cards-grid">
                ${filtered
                  .map((entry) =>
                    entry.kind === 'saved' ? renderSavedFavorite(entry) : entry.kind === 'catalog'
                      ? renderPluginCard(entry.plugin, updById, installedByDir, updByDir)
                      : renderInstalledCard(entry.loc, updById, updByDir, catById, catByDir),
                  )
                  .join('')}
              </div>`
      }
    </div>
  `;
}

// ==========================================================================
// Installed View (Localized Descriptions + Tactile Toggle Sliders + Zero Dead Links)
// ==========================================================================

function renderBatchResultsPanel() {
  if (!Array.isArray(state.batchResults) || state.batchResults.length === 0) return '';
  const updateActionLocked = isUpdateActionLocked();
  const { byId: catById, byDir: catByDir } = getCatalogMaps();
  const globalByDir = getGlobalInstalledByDirMap();
  const autoClose = state.batchResultsAutoClose;
  const allSucceeded = state.batchResults.every((r) => Boolean(r && r.ok));
  let hintHtml = '';
  if (allSucceeded && autoClose?.paused) {
    hintHtml = `<span class="batch-results-hint is-paused">${escapeHtml(t('已暂停自动关闭', 'Auto-close paused'))}</span>`;
  } else if (allSucceeded && autoClose?.active) {
    const secs = Math.max(1, Math.round((autoClose.delayMs || BATCH_RESULTS_AUTO_CLOSE_MS) / 1000));
    hintHtml = `<span class="batch-results-hint">${escapeHtml(t(`已全部更新 · ${secs} 秒后自动关闭`, `All updated · auto-closes in ${secs}s`))}</span>`;
  }
  return `
    <div class="batch-results" role="region" aria-label="${escapeHtml(t('本次批量更新结果', 'Batch Update Results'))}">
      <div class="batch-results-head">
        <div class="batch-results-title-wrap">
          <span class="batch-results-title">${escapeHtml(t('本次批量更新结果', 'Batch Update Results'))}</span>
          ${hintHtml}
        </div>
        <button
          type="button"
          class="batch-close-btn"
          data-action="clear-batch-results"
          title="${escapeHtml(t('关闭批量更新结果', 'Close batch update results'))}"
          aria-label="${escapeHtml(t('关闭', 'Close'))}"
        >${icon('close', 12)} <span>${escapeHtml(t('关闭', 'Close'))}</span></button>
      </div>
      ${state.batchResults
        .map((r) => {
          const isEscalated = r.status === 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED';
          const toneCls = r.ok ? 'is-ok' : isEscalated ? 'is-warn' : 'is-err';
          const ico = r.ok
            ? `<span style="color:var(--m-ok)">${icon('checkCircle', 14)}</span>`
            : isEscalated
              ? `<span style="color:var(--m-warn)">${icon('shieldAlert', 14)}</span>`
              : `<span style="color:var(--m-danger)">${icon('alertCircle', 14)}</span>`;
          const statusMsg = r.ok
            ? r.alreadyUpToDate || r.status === 'ALREADY_UP_TO_DATE'
              ? t(`已是最新版本 (${formatV(r.version)})`, `Already up to date (${formatV(r.version)})`)
              : t(`已更新至 ${formatV(r.version)}`, `Updated to ${formatV(r.version)}`)
            : isEscalated
              ? t('新增能力权限，等待确认', 'Capability escalation requires confirmation')
              : r.error || r.status || t('更新失败', 'Update failed');

          const dir = r.installedDir || r.dir || '';
          const rLoc = dir ? globalByDir.get(dir) || null : null;
          const rCat = rLoc ? catalogEntryForInstalled(rLoc, catById, catByDir) : catById.get(r.id);
          const rNeedsPatch = Boolean(
            r.ok &&
              !r.alreadyUpToDate &&
              r.status !== 'ALREADY_UP_TO_DATE' &&
              hasAppAsarCapability(r, r.activation, rCat, rLoc),
          );
          const openPaneBtn =
            r.ok && r.sidecarPane?.uri && dir !== 'agy-market'
              ? renderOpenPaneButtonHtml({
                  dir,
                  sidecarPane: r.sidecarPane,
                  enabled: !r.parkedByMarket,
                  btnClass: 'dock-btn is-pane',
                  label: t('打开面板', 'Open'),
                })
              : '';

          return `
            <div class="batch-row ${toneCls}">
              <div class="batch-row-left">
                ${ico}
                <span class="batch-row-name">${escapeHtml(r.displayName || dir || r.id)}</span>
                <span class="batch-row-msg" title="${escapeHtml(statusMsg)}">${escapeHtml(statusMsg)}</span>
              </div>
              <div class="batch-row-right">
                ${
                  r.ok && rNeedsPatch
                    ? `<span class="batch-act-pill is-host-restart">${icon('terminal', 10)} ${escapeHtml(t('需重跑补丁脚本并重启', 'Re-run Patch & Restart'))}</span>`
                    : r.ok && r.restartRequired
                      ? `<span class="batch-act-pill is-host-restart">${icon('rocket', 10)} ${escapeHtml(t('请重启客户端', 'Restart App'))}</span>`
                      : r.ok && r.reloadRequired
                        ? `<span class="batch-act-pill is-reload-pane">${icon('refresh', 10)} ${escapeHtml(t('建议重开侧边栏', 'Reopen Sidebar'))}</span>`
                        : ''
                }
                ${openPaneBtn}
                ${!r.ok && !isEscalated ? `<button type="button" class="btn btn-sm" data-action="retry-batch-one" data-id="${escapeHtml(dir || r.id)}"${updateActionLocked ? ' disabled aria-disabled="true"' : ''}>${escapeHtml(t('重试', 'Retry'))}</button>` : ''}
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderLatestPill(detail = false) {
  const previous = Boolean(state.updates.error);
  const label = previous ? t('上次检查为最新', 'Up to date at last check')
    : detail ? t('已是最新版本', 'Up to Date') : t('最新', 'Latest');
  const title = previous ? t('本次检查失败，显示上次确认结果', 'This check failed. Showing the last confirmed result.')
    : t('已检查为最新版本', 'Up to date');
  return `<span class="state-pill is-latest" title="${escapeHtml(title)}">${icon('check', detail ? 12 : 11)} <span>${escapeHtml(label)}</span></span>`;
}

function noUpdatesMessage() {
  return state.updates.uncheckedDirs?.length
    ? t(`未发现可用更新，另有 ${state.updates.uncheckedDirs.length} 个插件未能完成检查`, `No updates found. Could not check ${state.updates.uncheckedDirs.length} plugin(s).`)
    : t('全部已安装插件均已是最新版本', 'All installed plugins are already up to date');
}

function installedUpdateNotice(loc) {
  if (loc?.successorDir) {
    return t(`旧副本 · 更新由 ${loc.successorDir} 接管`, `Legacy copy · Updates managed by ${loc.successorDir}`);
  }
  if (loc?.inferredRepository && !loc.receipt) {
    return t('未声明可验证的更新源', 'No verified update source declared');
  }
  if (state.updates.unavailableDirs?.includes(loc?.dir)) {
    return t('暂时无法检查上游版本', 'Upstream version check unavailable');
  }
  if (loc?.repositoryRoot === null || (loc?.dir && state.updates.uncheckedDirs?.includes(loc.dir))) {
    return t('无法确认插件的仓库目录', 'Unable to verify the plugin directory in its repository');
  }
  return '';
}

function renderInstalledUpdateNotice(notice, dir) {
  if (state.updates.unavailableDirs?.includes(dir)) {
    return '';
  }
  return `<span class="state-pill is-external update-notice">${escapeHtml(notice)}</span>`;
}

function renderInstalledCard(loc, updById, updByDir, catById, catByDir) {
  const isSelf = loc.dir === 'agy-market';
  const upd = findUpdateForLocal(loc, updById, updByDir);
  const catEntry = catalogEntryForInstalled(loc, catById, catByDir);
  const isGithubUrlTrack = loc.receipt?.track === 'github-url';
  const isSelfUpdate = Boolean(upd?.isSelf || isSelf);
  const isDirectGhUpdate = Boolean(upd && isDirectGithubUpdateItem(upd));
  const isCommitUpdate = Boolean(upd && upd.updateKind === 'commit' && upd.latestCommitSha);
  const busyKey = catEntry?.id || upd?.id || loc.receipt?.id || loc.dir;
  const isBusy = Boolean(
    state.busyId === busyKey ||
      state.busyId === loc.dir ||
      (isSelf && state.selfUpdateBusy) ||
      (state.batchUpdating && (state.batchTargetIds.includes(busyKey) || state.batchTargetIds.includes(loc.dir))),
  );
  const repoUrl = catEntry?.repository?.url || loc.repositoryUrl || loc.receipt?.repositoryUrl || '';
  const discussUrl = deriveDiscussionsUrl(repoUrl);
  const badgesObj = mergeInstalledCapabilities(loc, catEntry);
  const accent = resolveCardAccent(loc, catEntry);
  const localizedDesc = resolveInstalledDescription(loc, catEntry);
  const isParked = !loc.enabled;
  const displayName = loc.displayName || catEntry?.displayName || loc.dir;
  const favKey = getLocalFavoriteKey(loc, catEntry);
  const scopeInfo = getScopeDisplay(loc.scope);

  const canToggle =
    loc.canToggle !== undefined
      ? loc.canToggle
      : loc.scope === 'global' && !isSelf && !loc.hostDisabled;
  const toggleDisabledReason =
    loc.toggleDisabledReason ||
    (isSelf ? 'self' : loc.hostDisabled ? 'host-disabled' : loc.scope !== 'global' ? loc.scope : '');
  const canUninstall = loc.canUninstall !== false && loc.scope === 'global' && loc.dir !== 'agy-market';
  const isGitManaged = Boolean(loc.isGitManaged);
  const isUnversionedExternal = Boolean(!loc.receipt && loc.hasDeclaredVersion === false);
  const isExternalUnmanaged = isGitManaged || isUnversionedExternal;
  const hasRemoteSource =
    loc.scope === 'global' &&
    !isExternalUnmanaged &&
    (loc.dir === 'agy-market' || Boolean(catEntry) || Boolean(loc.repositoryUrl || loc.receipt?.repositoryUrl));
  const isConfirmedLatest = hasRemoteSource && isPluginConfirmedLatest(loc, upd);

  const updateActionLocked = isUpdateActionLocked();
  const lockAttr = updateActionLocked ? ' disabled aria-disabled="true"' : '';

  let actionHtml = '';
  const notice = installedUpdateNotice(loc);
  if (notice) {
    actionHtml = renderInstalledUpdateNotice(notice, loc.dir);
  } else if (isBusy) {
    const busyLabel = upd || state.batchUpdating ? t('更新中…', 'Updating…') : t('检查中…', 'Checking…');
    actionHtml = `<button type="button" class="btn btn-primary btn-sm" disabled aria-disabled="true">${icon('refresh', 12, 'spin')} ${escapeHtml(busyLabel)}</button>`;
  } else if (isExternalUnmanaged) {
    const extLabel = isGitManaged ? t('Git 原生', 'Git Native') : t('无版本号', 'Unversioned');
    const extTip = isGitManaged
      ? t(
          '通过 Git 原生克隆安装（含 .git 目录且无 AGY Market 安装凭据），由外部 Git 自行管理更新，不纳入市场自动更新',
          'Managed outside AGY Market via native Git clone (.git present without market receipt); excluded from AGY Market updates',
        )
      : t(
          '未通过 AGY Market 安装且 plugin.json 未声明版本号，由外部维护并已跳过自动更新检测以避免误判',
          'Managed outside AGY Market with no declared version in plugin.json; automatic update checks are skipped',
        );
    actionHtml = `<span class="state-pill is-external ${isGitManaged ? 'is-git-native' : 'is-unversioned'}" title="${escapeHtml(extTip)}">${icon(isGitManaged ? 'lock' : 'info', 10)} <span>${escapeHtml(extLabel)}</span></span>`;
  } else if (upd) {
    const updLabel = isCommitUpdate
      ? t(`更新 ${upd.latestCommitSha}`, `Update ${upd.latestCommitSha}`)
      : t(`更新 ${formatV(upd.latestVersion)}`, `Update ${formatV(upd.latestVersion)}`);
    if (isSelfUpdate) {
      actionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="self-update" data-update-channel="${escapeHtml(upd.updateChannel || '')}" data-target-version="${escapeHtml(upd.latestVersion || '')}" data-target-ref="${escapeHtml(upd.targetRef || '')}" data-stop-card="1"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    } else if (isDirectGhUpdate) {
      const updTargetId = upd.id || catEntry?.id || loc.receipt?.id || loc.dir;
      actionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="update-plugin-direct" data-id="${escapeHtml(updTargetId)}" data-dir="${escapeHtml(upd.dir || loc.dir)}" data-name="${escapeHtml(displayName)}" data-source="${escapeHtml(upd.source || '')}" data-update-channel="${escapeHtml(upd.updateChannel || '')}" data-target-ref="${escapeHtml(upd.targetRef || '')}" data-update-kind="${escapeHtml(upd.updateKind || '')}" data-track-branch="${escapeHtml(upd.trackBranch || '')}" data-repo-url="${escapeHtml(upd.repositoryUrl || repoUrl)}" data-stop-card="1"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    } else if (catEntry) {
      actionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="install" data-id="${escapeHtml(catEntry.id)}" data-dir="${escapeHtml(loc.dir)}" data-stop-card="1"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    } else {
      const updTargetId = upd.id || loc.receipt?.id || loc.dir;
      actionHtml = `<button type="button" class="btn btn-update-outline btn-sm" data-action="update-plugin-direct" data-id="${escapeHtml(updTargetId)}" data-dir="${escapeHtml(upd.dir || loc.dir)}" data-name="${escapeHtml(displayName)}" data-source="${escapeHtml(upd.source || '')}" data-update-channel="${escapeHtml(upd.updateChannel || '')}" data-target-ref="${escapeHtml(upd.targetRef || '')}" data-update-kind="${escapeHtml(upd.updateKind || '')}" data-track-branch="${escapeHtml(upd.trackBranch || '')}" data-repo-url="${escapeHtml(upd.repositoryUrl || repoUrl)}" data-stop-card="1"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    }
  } else if (hasRemoteSource && isConfirmedLatest) {
    actionHtml = renderLatestPill();
  } else if (hasRemoteSource && state.updates.loading) {
    actionHtml = `<button type="button" class="dock-btn is-update" data-action="sync-installed-plugin" data-dir="${escapeHtml(loc.dir)}" data-id="${escapeHtml(catEntry?.id || loc.receipt?.id || loc.dir)}" data-name="${escapeHtml(displayName)}" data-stop-card="1" disabled aria-disabled="true" aria-busy="true" title="${escapeHtml(t('正在检测插件更新，请稍候…', 'Checking for plugin updates…'))}">${icon('refresh', 11, 'spin')} <span>${escapeHtml(t('检测中…', 'Checking…'))}</span></button>`;
  } else if (hasRemoteSource) {
    actionHtml = `<button type="button" class="dock-btn is-update" data-action="sync-installed-plugin" data-dir="${escapeHtml(loc.dir)}" data-id="${escapeHtml(catEntry?.id || loc.receipt?.id || loc.dir)}" data-name="${escapeHtml(displayName)}" data-stop-card="1"${lockAttr} title="${escapeHtml(t('检查并从此插件源同步最新版本', 'Check and sync latest build in Sidebar'))}">${icon('update', 12)} <span>${escapeHtml(t('更新', 'Update'))}</span></button>`;
  } else {
    const noSourceTitle =
      loc.scope === 'workspace'
        ? t('工作区级插件由当前仓库管理', 'Workspace plugin managed by current repository')
        : loc.scope === 'builtin'
          ? t('内置插件由 Antigravity 宿主统一维护', 'Built-in plugin managed by Antigravity host')
          : t('纯本地插件，未关联目录或 GitHub 仓库更新源', 'Local-only plugin with no catalog or GitHub repository update source');
    actionHtml = `<span class="state-pill is-local" title="${escapeHtml(noSourceTitle)}">${escapeHtml(loc.scope === 'workspace' ? t('工作区', 'Workspace') : loc.scope === 'builtin' ? t('内置', 'Built-in') : t('本地', 'Local'))}</span>`;
  }

  const uninstallBtnHtml = canUninstall
    ? `<button type="button" class="dock-btn is-danger" data-action="prompt-uninstall" data-dir="${escapeHtml(loc.dir)}" data-name="${escapeHtml(displayName)}" data-version="${escapeHtml(loc.version || '')}" data-fav-key="${escapeHtml(favKey)}" data-stop-card="1"${lockAttr} title="${escapeHtml(t('卸载此插件', 'Uninstall plugin'))}">${icon('trash', 12)} <span>${escapeHtml(t('卸载', 'Uninstall'))}</span></button>`
    : '';

  const paneBtnHtml = renderOpenPaneButtonHtml({
    dir: loc.dir,
    sidecarPane: loc.sidecarPane,
    enabled: loc.enabled,
  });

  const versionBadgeHtml = upd
    ? isCommitUpdate
      ? renderCardVersion(loc.version, '', ` (${upd.installedCommitSha || String(loc.receipt?.commitSha || '').slice(0, 7) || 'HEAD'} → ${upd.latestCommitSha})`)
      : renderCardVersion(loc.version, upd.latestVersion)
    : isUnversionedExternal && (!loc.version || loc.version === '0.0.0' || loc.version === '?')
      ? `<span class="version-tag is-unversioned-tag">${escapeHtml(t('无版本号', 'Unversioned'))}</span>`
      : renderCardVersion(loc.version);

  return `
    <article class="plugin-card ${upd ? 'has-update' : ''} ${isParked ? 'is-parked' : ''}" style="--card-accent:${accent.a1};--card-accent-2:${accent.a2}">
      <div class="card-head" ${localDetailAttrs(loc)}>
        ${renderLogoHtml(catEntry?.media?.iconUrl, displayName, { isSelf })}
        <div class="card-title-wrap">
          <div class="card-title-row">
            ${renderCardTitleHtml(displayName, repoUrl)}
            <div class="card-title-right">
              ${versionBadgeHtml}
              ${renderFavoriteButtonHtml({ key: favKey, displayName })}
            </div>
          </div>
          <div class="card-meta">
            <span class="card-slug" title="${escapeHtml(loc.dir)}">${escapeHtml(loc.dir)}</span>
            <span class="meta-sep">·</span>
            ${
              isSelf
                ? `<span class="self-running-pill">${icon('sparkle', 10)} ${escapeHtml(t('当前面板', 'Active Pane'))}</span>`
                : loc.parkedByMarket
                  ? `<span class="state-pill is-parked-tag">${escapeHtml(t('停放仓待机', 'Parked'))}</span>`
                  : `<span class="state-pill ${loc.enabled ? 'is-enabled' : 'is-disabled'}">${escapeHtml(loc.enabled ? t('已启用', 'Enabled') : t('已停用', 'Disabled'))}</span>`
            }
            ${isGithubUrlTrack ? `<span class="track-tag is-github-url" title="${escapeHtml(t('通过 GitHub 链接安装', 'Installed via GitHub URL'))}">GitHub URL</span>` : ''}
            ${upd?.changelog ? `<span class="meta-sep">·</span><button type="button" class="notes-link" ${localDetailAttrs(loc)} data-detail-tab="changelog">${escapeHtml(t('更新内容 ›', 'Notes ›'))}</button>` : `<span class="meta-sep">·</span><span class="meta-scope" title="${escapeHtml(scopeInfo.tooltip)}">${escapeHtml(scopeInfo.label)}</span>`}
          </div>
        </div>
      </div>

      <p class="card-desc" ${localDetailAttrs(loc)}>${escapeHtml(localizedDesc)}</p>

      ${renderThemeSwatchStripHtml(badgesObj, { compact: true })}

      <div class="badge-row" ${localDetailAttrs(loc)} data-detail-tab="capabilities">
        ${badgesObj?.badges?.length ? renderBadgesHtml(badgesObj, { maxCount: 3 }) : ''}
      </div>

      <div class="card-dock">
        <div class="dock-left">
          ${renderToggleSliderHtml({
            dir: loc.dir,
            enabled: loc.enabled,
            canToggle,
            toggleDisabledReason,
          })}
        </div>
        <div class="dock-right">
          ${paneBtnHtml}
          ${discussUrl ? `<a class="dock-btn" href="${escapeHtml(discussUrl)}" target="_blank" rel="noopener noreferrer" data-stop-card="1" title="GitHub Discussions">${icon('message', 12)} <span>${escapeHtml(t('讨论', 'Discuss'))}</span></a>` : ''}
          ${uninstallBtnHtml}
          ${actionHtml}
        </div>
      </div>
    </article>
  `;
}

function renderInstalledView() {
  const installed = state.serverState?.installed || [];
  const { byId: updById, byDir: updByDir } = getUpdateMaps();
  const { byId: catById, byDir: catByDir } = getCatalogMaps();
  const allUpdates = getEffectiveUpdateItems();
  const installableUpds = getInstallableUpdates();
  const updateActionLocked = isUpdateActionLocked();
  const activeCount = installed.filter((x) => x.enabled).length;
  const disabledCount = installed.filter((x) => !x.enabled).length;
  const updatableCount = installed.filter((loc) => {
    const upd = findUpdateForLocal(loc, updById, updByDir);
    const catEntry = catalogEntryForInstalled(loc, catById, catByDir);
    return Boolean(upd || hasStaleSafeCatalogUpdate(catEntry, loc));
  }).length;

  const checkedLabel = state.updates.loading
    ? t('正在检查远程更新…', 'Checking remote updates…')
    : state.updates.error
      ? t(`更新检查失败：${state.updates.error}`, `Update check failed: ${state.updates.error}`)
      : state.updates.checkedAt
        ? t(`上次检查：${formatRelativeTime(state.updates.checkedAt)}`, `Last checked ${formatRelativeTime(state.updates.checkedAt)}`)
        : t('尚未检查更新', 'Updates have not been checked yet');

  // 3-tier automatic ordering: enabled -> updatable -> alphabetical
  const sortedInstalled = [...installed].sort((a, b) => {
    const aOn = a.enabled ? 1 : 0;
    const bOn = b.enabled ? 1 : 0;
    if (bOn !== aOn) return bOn - aOn;
    const ua = findUpdateForLocal(a, updById, updByDir);
    const ub = findUpdateForLocal(b, updById, updByDir);
    const sa = ua ? (ua.installable !== false ? 2 : 1) : 0;
    const sb = ub ? (ub.installable !== false ? 2 : 1) : 0;
    if (sb !== sa) return sb - sa;
    return String(a.displayName || a.dir).localeCompare(String(b.displayName || b.dir)) || comparePluginAuthors(a, b, getLocale());
  });

  const q = state.installedSearch.trim().toLowerCase();
  const filteredInstalled = sortedInstalled.filter((loc) => {
    const upd = findUpdateForLocal(loc, updById, updByDir);
    const catEntry = catalogEntryForInstalled(loc, catById, catByDir);
    const hasUpd = Boolean(upd || hasStaleSafeCatalogUpdate(catEntry, loc));

    if (state.installedFilter === 'enabled' && !loc.enabled) return false;
    if (state.installedFilter === 'disabled' && loc.enabled) return false;
    if (state.installedFilter === 'updatable' && !hasUpd) return false;

    if (!q) return true;
    const localizedDesc = resolveInstalledDescription(loc, catEntry);
    const catDescObj = catEntry && typeof catEntry.description === 'object' ? catEntry.description : null;
    const mergedCap = mergeInstalledCapabilities(loc, catEntry);
    const badges = (mergedCap.badges || []).join(' ');
    const trackHint = loc.receipt?.track === 'github-url' ? 'github url' : loc.receipt?.track || '';
    const scopeSearchTerms = getScopeDisplay(loc.scope).searchTerms;
    const hay = `${loc.displayName || ''} ${catEntry?.displayName || ''} ${loc.name || ''} ${loc.dir || ''} ${localizedDesc} ${loc.description || ''} ${catDescObj?.zh || ''} ${catDescObj?.en || ''} ${loc.scope || ''} ${scopeSearchTerms} ${trackHint} ${loc.receipt?.pluginRoot || ''} ${badges}`.toLowerCase();
    return hay.includes(q);
  });

  const filterChips = [
    { key: 'all', label: t('全部', 'All'), count: installed.length, extraCls: '' },
    { key: 'enabled', label: t('已启用', 'Enabled'), count: activeCount, extraCls: 'is-enabled-filter' },
    { key: 'disabled', label: t('已禁用', 'Disabled'), count: disabledCount, extraCls: 'is-disabled-filter' },
    { key: 'updatable', label: t('可更新', 'Updatable'), count: updatableCount, extraCls: 'is-updatable-filter' },
  ];

  return `
    ${renderAuroraHeroStrip()}

    <div class="filter-bar">
      <div class="filter-row-top">
        <div class="search-box">
          ${icon('search', 14, 'search-ico')}
          <input
            id="installed-search-input"
            class="search-input"
            type="text"
            autocomplete="off"
            placeholder="${escapeHtml(t('搜索已安装插件名称、目录名或简介…', 'Search installed plugins by name, directory, or description…'))}"
            value="${escapeHtml(state.installedSearch)}"
          />
          ${
            state.installedSearch
              ? `<button type="button" class="search-clear" data-action="clear-installed-search" title="${escapeHtml(t('清空搜索', 'Clear search'))}">${icon('close', 11)}</button>`
              : `<span class="search-kbd" aria-hidden="true">/</span>`
          }
        </div>
      </div>

      <div class="chip-strip" role="tablist" aria-label="${escapeHtml(t('已安装状态筛选', 'Installed status filters'))}">
        ${filterChips
          .map(
            (chip) => `
            <button
              type="button"
              class="status-chip ${chip.extraCls} ${state.installedFilter === chip.key ? 'active' : ''}"
              data-action="installed-filter"
              data-filter="${chip.key}"
            >${escapeHtml(chip.label)}<span class="cat-chip-n">${chip.count}</span></button>
          `,
          )
          .join('')}
      </div>
    </div>

    <div class="main-scroll">
      <section class="updates-command-bar ${allUpdates.length > 0 ? 'has-updates' : ''}">
        <div class="updates-command-top">
          <div class="updates-summary">
            <div class="updates-summary-title">
              ${allUpdates.length > 0 ? `<span style="color:var(--m-sky)">${icon('update', 15)}</span>` : `<span style="color:var(--m-ok)">${icon('checkCircle', 15)}</span>`}
              <span>${escapeHtml(
                state.updates.loading && !state.updates.checkedAt
                  ? t('正在检测插件更新…', 'Checking for plugin updates…')
                  : allUpdates.length > 0
                    ? t(`发现 ${allUpdates.length} 个插件更新`, `${allUpdates.length} plugin update(s) available`)
                    : t(`已安装 ${installed.length} 个插件（${activeCount} 运行中${disabledCount > 0 ? ` · ${disabledCount} 已停用` : ''}）`, `${installed.length} installed (${activeCount} active${disabledCount > 0 ? ` · ${disabledCount} disabled` : ''})`),
              )}</span>
            </div>
            <div class="updates-summary-sub">
              <span>${escapeHtml(checkedLabel)}</span>
            </div>
          </div>

          <div class="updates-command-actions">
            <button type="button" class="btn btn-sm" data-action="check-updates"${updateActionLocked ? ' disabled aria-disabled="true"' : ''}>
              ${icon('refresh', 12, state.updates.loading ? 'spin' : '')}
              ${escapeHtml(t('检查更新', 'Check Now'))}
            </button>
            ${
              state.batchUpdating || installableUpds.length > 0
                ? `<button type="button" class="btn btn-update btn-sm" data-action="update-all"${updateActionLocked ? ' disabled aria-disabled="true"' : ''}>
                    ${state.batchUpdating ? icon('refresh', 12, 'spin') : icon('update', 12)}
                    ${escapeHtml(
                      state.batchUpdating
                        ? state.batchTargetIds.length > 0
                          ? t(`正在一键更新 (${state.batchTargetIds.length})…`, `Updating All (${state.batchTargetIds.length})…`)
                          : t('正在一键更新…', 'Updating All…')
                        : t(`一键更新 (${installableUpds.length})`, `Update All (${installableUpds.length})`),
                    )}
                  </button>`
                : ''
            }
          </div>
        </div>

        ${state.batchUpdating || state.updates.loading ? `<div class="progress-track"><div class="progress-fill"></div></div>` : ''}

        ${renderBatchResultsPanel()}
      </section>

      ${
        state.loading && installed.length === 0
          ? renderSkeletonGrid(3)
          : installed.length === 0
            ? `<div class="empty-state">
                <div class="empty-icon">${icon('package', 20)}</div>
                <div class="empty-title">${escapeHtml(t('尚未检测到已安装的插件', 'No local plugins detected yet'))}</div>
                <div class="empty-sub">${escapeHtml(t('前往「探索」标签浏览并一键安装社区插件。', 'Browse the Discover tab to install community plugins with one click.'))}</div>
                <button type="button" class="btn btn-primary btn-sm" data-action="tab" data-tab="discover">${escapeHtml(t('探索插件市场', 'Explore Market'))}</button>
              </div>`
            : filteredInstalled.length === 0
              ? `<div class="empty-state">
                  <div class="empty-icon">${icon('search', 20)}</div>
                  <div class="empty-title">${escapeHtml(t('当前筛选条件下暂无已安装插件', 'No installed plugins match your filter'))}</div>
                  <div class="empty-sub">${escapeHtml(t('尝试更换搜索关键词或切换上方状态筛选胶囊。', 'Try another search query or reset the status filter pill above.'))}</div>
                  <button type="button" class="btn btn-sm" data-action="reset-installed-filters">${escapeHtml(t('重置筛选条件', 'Reset Filters'))}</button>
                </div>`
              : `<div class="cards-grid">
                  ${filteredInstalled.map((loc) => renderInstalledCard(loc, updById, updByDir, catById, catByDir)).join('')}
                </div>`
      }
    </div>
  `;
}

// ==========================================================================
// 4th Top Tab: Conflicts & Diagnostics (`冲突与诊断`)
// ==========================================================================

function renderConflictCard(item) {
  const loc = getLocale();
  const sev = item.severity === 'critical' ? 'critical' : item.severity === 'info' ? 'info' : 'warning';
  const layerMeta = CONFLICT_LAYER_META[item.type] || { zh: item.type || '冲突检测', en: item.type || 'Conflict' };
  const sevLabel =
    sev === 'critical'
      ? t('严重', 'Critical')
      : sev === 'warning'
        ? t('警告', 'Warning')
        : t('提示', 'Notice');

  const title = (loc === 'en' ? item.titleEn : item.titleZh) || item.titleZh || item.titleEn || layerMeta[loc];
  const summary = (loc === 'en' ? item.summaryEn : item.summaryZh) || item.summaryZh || item.summaryEn || '';
  const detail = (loc === 'en' ? item.detailEn : item.detailZh) || '';

  const shadowed = Array.isArray(item.shadowed) ? item.shadowed : [];
  const affectedPlugins = Array.isArray(item.affectedPlugins) ? item.affectedPlugins : [];
  const extraPaths = Array.isArray(item.paths) ? item.paths : [];
  const fix = item.fixAction || null;
  const fixKey = fix ? `${fix.type}:${fix.targetDir}` : '';
  const isFixing = fixKey && state.fixingKey === fixKey;

  const defaultFixLabel =
    fix?.type === 'materialize-symlink'
      ? t('转为实体目录', 'Materialize Directory')
      : t('隔离重命名修复', 'Isolate & Rename');
  const fixLabel = (loc === 'en' ? fix?.labelEn : fix?.labelZh) || defaultFixLabel;

  const isIgnored = Boolean(item?.ignored);
  const isIgnoring = Boolean(item?.id && state.ignoringConflictId === item.id);

  return `
    <article class="conflict-card sev-${sev}${isIgnored ? ' is-ignored' : ''}">
      <div class="conflict-card-head">
        <div class="conflict-card-title-group">
          <div class="conflict-card-badges">
            <span class="sev-pill sev-${sev}">
              ${icon(sev === 'critical' ? 'shieldAlert' : sev === 'warning' ? 'alertCircle' : 'info', 11)}
              <span>${escapeHtml(sevLabel)}</span>
            </span>
            <span class="layer-tag">${escapeHtml(loc === 'en' ? layerMeta.en : layerMeta.zh)}</span>
          </div>
          <div class="conflict-card-title-line">
            <h3 class="conflict-card-title">${escapeHtml(title)}</h3>
            ${isIgnored ? `<span class="ignored-badge">${escapeHtml(t('已忽略', 'Ignored'))}</span>` : ''}
          </div>
        </div>
        <div class="conflict-card-actions">
          ${
            !isIgnored && fix
              ? `<button
                  type="button"
                  class="btn btn-fix btn-sm"
                  data-action="fix-conflict"
                  data-fix-type="${escapeHtml(fix.type)}"
                  data-target-dir="${escapeHtml(fix.targetDir || '')}"
                  data-suggested-dir="${escapeHtml(fix.suggestedDir || '')}"
                  ${isPluginMutationBusy() || isIgnoring ? 'disabled' : ''}
                >
                  ${icon(isFixing ? 'refresh' : 'wrench', 12, isFixing ? 'spin' : '')}
                  <span>${escapeHtml(isFixing ? t('修复中…', 'Fixing…') : fixLabel)}</span>
                </button>`
              : ''
          }
          ${
            item.id
              ? isIgnored
                ? `<button
                    type="button"
                    class="btn btn-sm btn-unignore-conflict"
                    data-action="unignore-conflict"
                    data-conflict-id="${escapeHtml(item.id)}"
                    ${isIgnoring ? 'disabled' : ''}
                  >
                    ${isIgnoring ? icon('refresh', 12, 'spin') : ''}
                    <span>${escapeHtml(isIgnoring ? t('处理中…', 'Saving…') : t('取消忽略', 'Unignore'))}</span>
                  </button>`
                : `<button
                    type="button"
                    class="btn btn-sm btn-ignore-conflict"
                    data-action="ignore-conflict"
                    data-conflict-id="${escapeHtml(item.id)}"
                    ${isFixing || isIgnoring ? 'disabled' : ''}
                  >
                    ${isIgnoring ? icon('refresh', 12, 'spin') : ''}
                    <span>${escapeHtml(isIgnoring ? t('处理中…', 'Saving…') : t('忽略', 'Ignore'))}</span>
                  </button>`
              : ''
          }
        </div>
      </div>

      ${summary ? `<p class="conflict-card-desc">${escapeHtml(summary)}</p>` : ''}
      ${detail ? `<p class="conflict-card-desc muted" style="font-size:11.4px">${escapeHtml(detail)}</p>` : ''}

      ${
        item.winner || shadowed.length > 0 || affectedPlugins.length > 0 || extraPaths.length > 0
          ? `<div class="conflict-compare">
              ${
                item.winner
                  ? `<div class="conflict-path-box is-winner">
                      <span class="conflict-box-label">${icon('checkCircle', 12)} ${escapeHtml(t('优先加载', 'Active'))}</span>
                      <div class="conflict-path-line">
                        <strong>${escapeHtml(item.winner.dir || item.winner.name || '')}</strong>
                        ${
                          item.winner.scope
                            ? (() => {
                                const sc = getScopeDisplay(item.winner.scope);
                                return `<span class="scope-chip" title="${escapeHtml(sc.tooltip)}">${escapeHtml(sc.label)}</span>`;
                              })()
                            : ''
                        }
                      </div>
                      ${item.winner.path ? `<div class="conflict-path-line muted">${escapeHtml(item.winner.path)}</div>` : ''}
                    </div>`
                  : ''
              }
              ${
                shadowed.length > 0
                  ? `<div class="conflict-path-box ${sev === 'critical' ? 'is-shadowed' : 'is-warn-box'}">
                      <span class="conflict-box-label">${icon('alertCircle', 12)} ${escapeHtml(t('被忽略或受影响', 'Ignored / Affected'))}</span>
                      ${shadowed
                        .map(
                          (s) => `
                          <div class="conflict-path-line">
                            <strong>${escapeHtml(s.dir || s.name || '')}</strong>
                            ${
                              s.scope
                                ? (() => {
                                    const sc = getScopeDisplay(s.scope);
                                    return `<span class="scope-chip" title="${escapeHtml(sc.tooltip)}">${escapeHtml(sc.label)}</span>`;
                                  })()
                                : ''
                            }
                            ${s.path ? `<span class="muted">${escapeHtml(s.path)}</span>` : ''}
                          </div>
                        `,
                        )
                        .join('')}
                    </div>`
                  : ''
              }
              ${
                affectedPlugins.length > 0
                  ? `<div class="conflict-path-box conflict-affected-box ${sev === 'critical' ? 'is-shadowed' : sev === 'warning' ? 'is-warn-box' : 'is-info-box'}">
                      <span class="conflict-box-label">${icon('layers', 12)} ${escapeHtml(t('涉及插件', 'Affected Plugins'))}</span>
                      ${affectedPlugins
                        .map(
                          (ap) => `
                          <div class="conflict-path-line">
                            <strong>${escapeHtml(ap.dir || ap.name || '')}</strong>
                            ${
                              ap.scope
                                ? (() => {
                                    const sc = getScopeDisplay(ap.scope);
                                    return `<span class="scope-chip" title="${escapeHtml(sc.tooltip)}">${escapeHtml(sc.label)}</span>`;
                                  })()
                                : ''
                            }
                            ${ap.path ? `<span class="muted">${escapeHtml(ap.path)}</span>` : ''}
                          </div>
                        `,
                        )
                        .join('')}
                    </div>`
                  : ''
              }
              ${
                extraPaths.length > 0 && !item.winner && shadowed.length === 0 && affectedPlugins.length === 0
                  ? `<div class="conflict-path-box ${sev === 'critical' ? 'is-shadowed' : 'is-warn-box'}">
                      <span class="conflict-box-label">${icon('folder', 12)} ${escapeHtml(t('涉及路径', 'Affected Paths'))}</span>
                      ${extraPaths.map((p) => `<div class="conflict-path-line">${escapeHtml(p)}</div>`).join('')}
                    </div>`
                  : ''
              }
            </div>`
          : ''
      }
    </article>
  `;
}

function renderConflictsView() {
  const report = state.conflicts.data;
  const items = Array.isArray(report?.items) ? report.items : [];
  const summary = getConflictsSummary();
  const activeItems = items.filter((it) => !it?.ignored);
  const ignoredItems = items.filter((it) => Boolean(it?.ignored));
  const ignoredCount = Math.max(0, Number(summary.ignoredCount || ignoredItems.length || 0));
  const visibleItems = state.showIgnoredConflicts ? [...activeItems, ...ignoredItems] : activeItems;
  const allIgnored = items.length > 0 && activeItems.length === 0 && !state.showIgnoredConflicts;
  const heroToneCls = summary.critical > 0 ? 'has-critical' : summary.total > 0 ? 'has-warnings' : '';
  const checkedText = report?.checkedAt
    ? t(`上次扫描：${formatRelativeTime(report.checkedAt)}`, `Scanned ${formatRelativeTime(report.checkedAt)}`)
    : t('尚未扫描', 'Not scanned yet');

  return `
    <div class="main-scroll">
      <section class="conflict-hero ${heroToneCls}">
        <div class="conflict-hero-copy">
          <h2 class="conflict-hero-title">
            ${
              summary.total === 0
                ? `${icon('shieldCheck', 16)} ${escapeHtml(ignoredCount ? t(`已忽略全部 ${ignoredCount} 项冲突`, `All ${ignoredCount} conflicts are ignored`) : t('未检测到插件冲突', 'No plugin conflicts detected'))}`
                : summary.critical > 0
                  ? `${icon('shieldAlert', 16)} ${escapeHtml(t(`发现 ${summary.critical} 项严重冲突，可能影响插件或 MCP 加载`, `${summary.critical} critical conflict(s) may affect plugin or MCP loading`))}`
                  : `${icon('alertCircle', 16)} ${escapeHtml(t(`发现 ${summary.total} 项警告或提示`, `${summary.total} warning(s) or notice(s) found`))}`
            }
          </h2>
          <div class="conflict-kpi-row">
            <span class="conflict-kpi-pill ${summary.critical > 0 ? 'is-critical' : ''}">${escapeHtml(t(`严重 ${summary.critical}`, `Critical ${summary.critical}`))}</span>
            <span class="conflict-kpi-pill ${summary.warning > 0 ? 'is-warning' : ''}">${escapeHtml(t(`警告 ${summary.warning}`, `Warnings ${summary.warning}`))}</span>
            <span class="conflict-kpi-pill ${summary.info > 0 ? 'is-info' : ''}">${escapeHtml(t(`提示 ${summary.info}`, `Info ${summary.info}`))}</span>
            <span class="conflict-kpi-pill is-ok">${escapeHtml(t(`正常 ${summary.healthyCount}`, `OK ${summary.healthyCount}`))}</span>
          </div>
        </div>

        <div class="conflict-hero-actions">
          <div class="conflict-hero-action-row">
            <label
              class="ignored-toggle-pill ${state.showIgnoredConflicts ? 'enabled' : ''} ${ignoredCount > 0 ? 'has-ignored' : 'is-empty'}"
              title="${escapeHtml(
                ignoredCount > 0
                  ? t(`切换显示 ${ignoredCount} 项已忽略的冲突`, `Toggle visibility of ${ignoredCount} ignored conflict(s)`)
                  : t('暂无已忽略项；可在下方冲突卡片点击「忽略」隐藏暂不处理的提示', 'No ignored conflicts yet; click Ignore on a conflict card below to hide it'),
              )}"
            >
              <input id="show-ignored-conflicts-checkbox" type="checkbox" ${state.showIgnoredConflicts ? 'checked' : ''} />
              <span class="switch-track" aria-hidden="true"></span>
              <span class="ignored-toggle-label">${escapeHtml(t('显示已忽略', 'Show Ignored'))} <span class="ignored-toggle-count">(${ignoredCount})</span></span>
            </label>
            <button type="button" class="btn btn-primary btn-sm" data-action="refresh-conflicts" ${state.conflicts.loading ? 'disabled' : ''}>
              ${icon('refresh', 12, state.conflicts.loading ? 'spin' : '')}
              <span>${escapeHtml(state.conflicts.loading ? t('扫描中…', 'Scanning…') : t('重新扫描', 'Rescan'))}</span>
            </button>
          </div>
          <span class="muted" style="font-size:11px">${escapeHtml(checkedText)}</span>
        </div>
      </section>

      ${
        state.conflicts.loading && !state.conflicts.loaded
          ? renderSkeletonGrid(2)
          : state.conflicts.error
            ? `<div class="notice-strip">
                <span>${icon('alertCircle', 13)} ${escapeHtml(state.conflicts.error)}</span>
                <button type="button" class="btn btn-sm" data-action="refresh-conflicts">${escapeHtml(t('重试', 'Retry'))}</button>
              </div>`
            : visibleItems.length > 0
              ? `<div class="conflict-list">${visibleItems.map((it) => renderConflictCard(it)).join('')}</div>`
              : allIgnored
                ? `<div class="empty-state" style="border-color:var(--m-ok-border)">
                     <div class="empty-icon" style="background:var(--m-ok-soft);border-color:var(--m-ok-border);color:var(--m-ok)">${icon('shieldCheck', 22)}</div>
                     <div class="empty-title">${escapeHtml(t(`所有 ${ignoredItems.length} 项检测到的冲突均已忽略`, `All ${ignoredItems.length} detected conflict(s) are ignored`))}</div>
                   </div>`
                : `<div class="empty-state" style="border-color:var(--m-ok-border)">
                     <div class="empty-icon" style="background:var(--m-ok-soft);border-color:var(--m-ok-border);color:var(--m-ok)">${icon('shieldCheck', 22)}</div>
                     <div class="empty-title">${escapeHtml(t('未检测到插件冲突', 'No plugin conflicts detected'))}</div>
                     <div class="empty-sub">${escapeHtml(t('当前未发现同名插件、符号链接、MCP 服务名或技能重名冲突。', 'No duplicate plugin names, symlinks, MCP collisions, or duplicate skills found.'))}</div>
                   </div>`
      }
    </div>
  `;
}

// ==========================================================================
// Sources & Settings View
// ==========================================================================

function renderCatalogWarnings() {
  const warnings = state.serverState?.catalog?.warnings;
  if (!Array.isArray(warnings) || !warnings.length) return '';
  return `<details class="field-hint feed-warning"><summary>${escapeHtml(t('目录同步提示', 'Catalog sync notices'))} (${warnings.length})</summary>
    <ul>${warnings.map(text => `<li>${escapeHtml(text)}</li>`).join('')}</ul></details>`;
}

function renderSourcesView() {
  const prefs = state.serverState?.prefs || {};
  const cat = state.serverState?.catalog || {};
  const customLines = (prefs.customFeeds || []).join('\n');
  const hasToken = Boolean(prefs.hasGithubToken);
  const updateActionLocked = isUpdateActionLocked();
  const lockAttr = updateActionLocked ? ' disabled aria-disabled="true"' : '';
  const saveLockAttr = updateActionLocked || state.prefsSaving ? ' disabled aria-disabled="true"' : '';

  return `
    <div class="main-scroll">
      <form id="sources-form" class="settings-panel">
        <div class="field-card field-card-wide">
          <div class="field-head">
            <div class="field-label">${icon('globe', 14)} ${escapeHtml(t('目录源与同步状态', 'Catalog Source & Sync Status'))}</div>
            <button type="button" class="btn btn-sm" data-action="refresh"${lockAttr}>
              ${icon('refresh', 12, state.loading || state.updates.loading ? 'spin' : '')}
              ${escapeHtml(t('立即同步', 'Sync Now'))}
            </button>
          </div>
          ${renderCatalogWarnings()}
          <div class="telemetry-grid">
            <div class="telemetry-cell">
              <span class="telemetry-k">${escapeHtml(t('当前通道', 'Transport'))}</span>
              <span class="telemetry-v" title="${escapeHtml(cat.channelUsed || 'n/a')}">${escapeHtml(cat.channelUsed || 'n/a')}</span>
            </div>
            <div class="telemetry-cell">
              <span class="telemetry-k">${escapeHtml(t('目录版本', 'Catalog Version'))}</span>
              <span class="telemetry-v">${escapeHtml(cat.catalogVersion || 'n/a')}</span>
            </div>
            <div class="telemetry-cell">
              <span class="telemetry-k">${escapeHtml(t('客户端版本', 'Client Version'))}</span>
              <span class="telemetry-v">${escapeHtml(formatV(state.serverState?.plugin?.version || PLUGIN_VERSION))}</span>
            </div>
            <div class="telemetry-cell">
              <span class="telemetry-k">${escapeHtml(t('更新检查', 'Update Check'))}</span>
              <span class="telemetry-v">${escapeHtml(state.updates.checkedAt ? formatRelativeTime(state.updates.checkedAt) : t('等待中', 'Pending'))}</span>
            </div>
          </div>
        </div>

        <div class="field-card">
          <div class="field-head">
            <label class="field-label" for="github-token-input">${icon('key', 14)} ${escapeHtml(t('GitHub Personal Access Token（可选）', 'GitHub Personal Access Token (Optional)'))}</label>
            <span class="state-pill ${hasToken ? 'is-enabled' : 'is-disabled'}">
              ${hasToken ? icon('lock', 10) : ''} ${escapeHtml(hasToken ? t('已安全保存', 'Saved Locally') : t('未配置', 'Not Set'))}
            </span>
          </div>
          <p class="field-hint">${escapeHtml(t('仅保存在本机插件数据目录中，绝不回显或打印日志。配置后可解锁插件详情内联 GitHub Discussions 列表，并将更新检测额度从每小时 60 次提升至 5,000 次。', 'Stored locally only and never echoed or logged. Unlocks inline GitHub Discussions threads in plugin details and raises update-check rate limits from 60/hr to 5,000/hr.'))}</p>
          <div class="token-row">
            <input
              id="github-token-input"
              class="text-input"
              type="password"
              autocomplete="off"
              placeholder="${escapeHtml(hasToken ? t('已保存 Token（留空则保持不变，输入新值可替换）', 'Token saved (leave blank to keep, or enter new token)') : 'ghp_... / github_pat_...')}"
            />
            ${
              hasToken
                ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-action="clear-github-token"${saveLockAttr}>${escapeHtml(t('清除 Token', 'Clear'))}</button>`
                : ''
            }
          </div>
        </div>

        <div class="field-card">
          <label class="field-label" for="net-mode-select">${icon('layers', 14)} ${escapeHtml(t('目录镜像与国内网络模式', 'Catalog Mirror & Network Mode'))}</label>
          <p class="field-hint">${escapeHtml(t('自动模式下优先通过 ETag 304 请求 GitHub Pages，超时 (>3.5s) 自动回退至 npmmirror / 腾讯云 @agy-market/catalog 纯 JSON 镜像包。', 'Auto mode queries GitHub Pages with ETag 304 and falls back to @agy-market/catalog on npmmirror / Tencent mirror on timeout.'))}</p>
          <select id="net-mode-select" class="select-input">
            <option value="auto" ${prefs.networkMode === 'auto' ? 'selected' : ''}>${escapeHtml(t('自动切换 (GitHub Pages -> 国内镜像兜底)', 'Auto (GitHub Pages -> China Mirror Fallback)'))}</option>
            <option value="china-mirror" ${prefs.networkMode === 'china-mirror' ? 'selected' : ''}>${escapeHtml(t('国内镜像优先 (npmmirror / 腾讯云)', 'China Mirror Priority (npmmirror / Tencent)'))}</option>
            <option value="direct" ${prefs.networkMode === 'direct' ? 'selected' : ''}>${escapeHtml(t('仅直连主源 (Direct Only)', 'Direct Primary Only'))}</option>
          </select>
        </div>

        <div class="field-card">
          <label class="field-label" for="mirror-prefix-input">${icon('shield', 14)} ${escapeHtml(t('GitHub Release 下载加速前缀 (SHA-256 校验)', 'GitHub Release Download Mirror Prefix (SHA-256 Verified)'))}</label>
          <p class="field-hint">${escapeHtml(t('可选。填写下载代理前缀后，所有 .tar.gz 解压前仍会校验目录中的 SHA-256 摘要。', 'Optional download proxy prefix. Every archive is still verified against catalog SHA-256 before extraction.'))}</p>
          <input id="mirror-prefix-input" class="text-input" type="text" placeholder="https://mirror.example.com/" value="${escapeHtml(prefs.githubReleaseMirrorPrefix || '')}" />
        </div>

        <div class="field-card">
          <label class="field-label" for="primary-url-input">${escapeHtml(t('主目录源地址 (Primary Catalog Base URL)', 'Primary Catalog Base URL'))}</label>
          <input id="primary-url-input" class="text-input" type="url" value="${escapeHtml(prefs.primaryCatalogUrl || '')}" />
        </div>

        <div class="field-card">
          <label class="field-label" for="custom-feeds-textarea">${escapeHtml(t('自定义 / 团队私有静态源 (每行一个 index.json URL)', 'Custom / Team Static Feeds (one index.json URL per line)'))}</label>
          <textarea id="custom-feeds-textarea" class="text-input" rows="3" placeholder="https://plugins.internal.example/index.json">${escapeHtml(customLines)}</textarea>
          ${(cat.failedCustomFeeds || []).map(({ url, status }) =>
            `<p class="field-hint feed-warning" role="status">${escapeHtml(t('未能加载', 'Could not load'))} ${escapeHtml(url)}${status ? ` (HTTP ${escapeHtml(status)})` : ''}</p>`
          ).join('')}
        </div>

        <div class="settings-actions-row">
          <button type="submit" class="btn btn-primary"${saveLockAttr}>${icon('check', 13)} ${escapeHtml(t('保存并重新同步目录', 'Save & Revalidate Catalog'))}</button>
        </div>
      </form>
    </div>
  `;
}

// ==========================================================================
// Slide-Over Detail Drawer (Clickable GitHub Title + Live Toggle + Remove Files + Localized README)
// ==========================================================================

function renderDiscussTabContent(plugin) {
  const entry = state.discussionsCache[detailSourceKey(plugin)];
  const fallbackUrl = deriveDiscussionsUrl(plugin.repository?.url);
  const data = entry?.data;
  const openUrl = isSafeHttpUrl(data?.url) ? data.url : fallbackUrl;
  const newUrl = isSafeHttpUrl(data?.newDiscussionUrl) ? data.newDiscussionUrl : (openUrl ? `${openUrl}/new/choose` : '');

  const topActions = `
    <div class="discuss-header">
      <div style="display:flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px">
        ${icon('message', 14)}
        <span>GitHub Discussions</span>
      </div>
      <div class="discuss-actions">
        <button type="button" class="btn btn-sm" data-action="refresh-discussions" data-id="${escapeHtml(plugin.id)}" ${entry?.loading ? 'disabled' : ''}>
          ${icon('refresh', 12, entry?.loading ? 'spin' : '')}
        </button>
        ${openUrl && !data?.disabled ? `<a class="btn btn-sm" href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('打开 GitHub', 'Open GitHub'))} ${icon('external', 11)}</a>` : ''}
        ${newUrl && !data?.disabled ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(newUrl)}" target="_blank" rel="noopener noreferrer">${icon('plus', 12)} ${escapeHtml(t('发起讨论', 'New Discussion'))}</a>` : ''}
      </div>
    </div>
  `;

  if (!entry || entry.loading) {
    return `
      ${topActions}
      <div class="discuss-list">
        ${Array.from({ length: 3 })
          .map(
            () => `<div class="skel-card" style="padding:11px 12px;gap:8px">
              <div class="skel skel-line" style="width:72%"></div>
              <div class="skel skel-line" style="width:44%"></div>
            </div>`,
          )
          .join('')}
      </div>
    `;
  }

  if (entry.error && !data?.items?.length) {
    return `
      ${topActions}
      <div class="discuss-info-box">
        <div style="font-weight:650;color:var(--m-danger)">${escapeHtml(t('讨论加载失败', 'Failed to load discussions'))}</div>
        <div class="muted" style="font-size:11.8px">${escapeHtml(entry.error)}</div>
      </div>
    `;
  }

  const items = data?.items || [];
  const warning = entry.error || data?.warning;
  const warningHtml = warning ? `<div class="discuss-info-box" role="status">
    <strong>${escapeHtml(data.tokenRejected ? t('GitHub Token 已失效或被拒绝', 'GitHub rejected the saved token')
      : items.length ? t('刷新失败，正在显示缓存讨论', 'Refresh failed. Showing cached discussions')
      : t('暂时无法加载讨论', 'Discussions are unavailable'))}</strong>
    <span>${escapeHtml(warning)}</span>
    ${data.needsToken ? `<button class="btn btn-sm" data-action="goto-token">${escapeHtml(t('配置 Token', 'Configure token'))}</button>` : ''}
  </div>` : '';
  if (warningHtml && !items.length && !data.disabled) return topActions + warningHtml;

  if (data?.disabled) {
    return `
      ${topActions}
      ${warningHtml}
      <div class="discuss-info-box">
        <div style="font-weight:650">${escapeHtml(t('该仓库暂未启用 GitHub Discussions', 'GitHub Discussions is disabled for this repository'))}</div>
        <div class="muted" style="font-size:11.8px">${escapeHtml(t('你可以前往仓库主页或 Issues 提交反馈与建议。', 'You can visit the repository homepage or Issues to report bugs and share feedback.'))}</div>
        ${isSafeHttpUrl(plugin.repository?.url) ? `<div><a class="btn btn-sm" href="${escapeHtml(plugin.repository.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('访问仓库主页', 'Open Repository'))} ${icon('external', 11)}</a></div>` : ''}
      </div>
    `;
  }

  if (items.length > 0) {
    return `
      ${topActions}
      ${warningHtml}
      <div class="discuss-list">
        ${items
          .map(
            (item) => `
            <a class="discuss-item" ${isSafeHttpUrl(item.url) ? `href="${escapeHtml(item.url)}"` : ''} target="_blank" rel="noopener noreferrer">
              <div class="discuss-item-title">
                <span>${escapeHtml(item.title || t('无标题讨论', 'Untitled discussion'))}</span>
                ${icon('arrowUpRight', 13)}
              </div>
              <div class="discuss-item-meta">
                ${item.category ? `<span class="discuss-cat-pill">${escapeHtml(item.category)}</span>` : ''}
                ${item.author ? `<span>@${escapeHtml(item.author)}</span>` : ''}
                <span>${icon('message', 11)} ${Number(item.comments || 0)}</span>
                ${item.updatedAt ? `<span>· ${escapeHtml(formatRelativeTime(item.updatedAt))}</span>` : ''}
              </div>
            </a>
          `,
          )
          .join('')}
      </div>
    `;
  }

  if (data?.needsToken) {
    return `
      ${topActions}
      <div class="discuss-info-box">
        <div style="font-weight:650">${escapeHtml(t('在面板内预览讨论需要配置 GitHub Token', 'Add a GitHub Token to preview discussions inline'))}</div>
        <div class="muted" style="font-size:11.8px;line-height:1.55">${escapeHtml(t('GitHub Discussions 列表接口仅通过 GraphQL 开放且要求鉴权。你仍可直接点击上方按钮前往 GitHub 浏览与发帖，或在「源与设置」填写只读 Token 解锁内联列表。', 'GitHub Discussions queries require an authenticated GraphQL request. You can open GitHub directly above, or configure an optional read-only token in Sources & Settings.'))}</div>
        <div style="display:flex;flex-wrap:wrap;gap:7px">
          <button type="button" class="btn btn-primary btn-sm" data-action="goto-token">${icon('key', 12)} ${escapeHtml(t('前往配置 Token', 'Configure Token'))}</button>
          ${openUrl ? `<a class="btn btn-sm" href="${escapeHtml(openUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('在 GitHub 浏览讨论', 'Browse on GitHub'))} ${icon('external', 11)}</a>` : ''}
        </div>
      </div>
    `;
  }

  return `
    ${topActions}
    <div class="discuss-info-box">
      <div style="font-weight:650">${escapeHtml(t('暂无社区讨论话题', 'No discussions yet'))}</div>
      <div class="muted" style="font-size:11.8px">${escapeHtml(t('成为第一个围绕此插件分享使用心得或提出建议的开发者吧。', 'Be the first to start a conversation, share tips, or ask a question about this plugin.'))}</div>
      ${newUrl ? `<div><a class="btn btn-primary btn-sm" href="${escapeHtml(newUrl)}" target="_blank" rel="noopener noreferrer">${icon('plus', 12)} ${escapeHtml(t('发起新讨论', 'Start a Discussion'))}</a></div>` : ''}
    </div>
  `;
}

function renderDetailDrawer() {
  const p = state.detailPlugin;
  if (!p) return '';
  const { byId: updById, byDir: updByDir } = getUpdateMaps();
  const installedByDir = getInstalledByDirMap();
  const st = p.installStatus || {};
  const localItem = p._localSelection ? findSelectedLocal(p._localSelection) : st.installedDir ? installedByDir.get(st.installedDir) || null : null;
  const installedDir = st.installedDir || localItem?.dir || '';
  const isSelf = isSelfPluginIdentity(p, localItem);
  const effectiveLoc =
    localItem ||
    (st.installed && !state.serverState && (!st.scope || st.scope === 'global')
      ? {
          dir: installedDir || (isSelf ? 'agy-market' : ''),
          scope: st.scope || 'global',
          version: st.installedVersion || '',
          receipt: { id: p.id },
        }
      : null);
  const isGitManaged = Boolean(localItem?.isGitManaged ?? st.isGitManaged);
  const hasReceipt = Boolean(localItem?.receipt ?? st.hasReceipt);
  const hasDeclaredVersionVal = localItem ? localItem.hasDeclaredVersion : st.hasDeclaredVersion;
  const isUnversionedExternal = Boolean(!hasReceipt && hasDeclaredVersionVal === false);
  const isExternalUnmanaged = isGitManaged || isUnversionedExternal;
  const isAsarPlugin = Boolean(
    st.installed && hasAppAsarCapability(p, localItem, st, localItem?.activation, st.activation),
  );
  const localPluginFolderPath = installedDir ? resolvePluginLocalDirPath(installedDir, localItem) : '';
  const upd = effectiveLoc && !isExternalUnmanaged ? findUpdateForLocal(effectiveLoc, updById, updByDir) : null;
  const hasAnyUpdate = Boolean(
    !isExternalUnmanaged && (upd || (st.installed && hasStaleSafeCatalogUpdate(p, effectiveLoc))),
  );
  const isSelfUpdate = Boolean(upd?.isSelf || isSelf);
  const isDirectGhUpdate = Boolean(upd && isDirectGithubUpdateItem(upd));
  const isGithubUrlLocal = Boolean(
    p._localOnly && (localItem?.receipt?.track === 'github-url' || p._track === 'github-url'),
  );
  const directTargetId = upd?.id || localItem?.receipt?.id || p.id || installedDir;
  const isCommitUpdate = Boolean(upd && upd.updateKind === 'commit' && upd.latestCommitSha);
  const isBusy = Boolean(
    state.busyId === p.id ||
      (installedDir && state.busyId === installedDir) ||
      (directTargetId && state.busyId === directTargetId) ||
      (isSelf && state.selfUpdateBusy) ||
      (state.batchUpdating &&
        ((p.id && state.batchTargetIds.includes(p.id)) ||
          (installedDir && state.batchTargetIds.includes(installedDir)) ||
          (directTargetId && state.batchTargetIds.includes(directTargetId)))),
  );
  const updateActionLocked = isUpdateActionLocked();
  const lockAttr = updateActionLocked ? ' disabled aria-disabled="true"' : '';
  const repoUrl = p.repository?.url || localItem?.repositoryUrl || localItem?.receipt?.repositoryUrl || '';
  const pluginRoot = p.repository?.pluginRoot || localItem?.receipt?.pluginRoot || '.';
  const discussUrl = deriveDiscussionsUrl(repoUrl);
  const loc = getLocale();
  const accent = resolveCardAccent(p);
  const isEnabled = st.installed ? Boolean(localItem ? localItem.enabled : st.enabled) : false;
  const localScope = localItem?.scope || st.scope || 'global';
  const canUninstall = Boolean(
    st.installed &&
      installedDir &&
      !isSelf &&
      localScope === 'global' &&
      localItem?.canUninstall !== false &&
      st.canUninstall !== false,
  );
  const hasRemoteSource =
    localScope === 'global' && !isExternalUnmanaged && (isSelf || !p._localOnly || Boolean(repoUrl));
  const isConfirmedLatest = Boolean(
    st.installed &&
      !hasAnyUpdate &&
      hasRemoteSource &&
      isPluginConfirmedLatest(
        localItem || { dir: installedDir || (isSelf ? 'agy-market' : ''), scope: localScope, version: st.installedVersion || '' },
        upd,
      ),
  );
  const displayName = p.displayName || p.canonicalName;
  const favKey = p._localSelection ? getLocalFavoriteKey(localItem, p._localOnly ? null : p) : String(p.id || '');

  let primaryBtn = '';
  const notice = installedUpdateNotice(localItem);
  if (notice) {
    primaryBtn = renderInstalledUpdateNotice(notice, installedDir);
  } else if (isBusy) {
    primaryBtn = `<button type="button" class="btn btn-primary btn-sm" disabled aria-disabled="true">${icon('refresh', 12, 'spin')} ${escapeHtml(t('处理中…', 'Working…'))}</button>`;
  } else if (hasAnyUpdate) {
    const targetV = upd?.latestVersion || p.version;
    const updLabel = isCommitUpdate
      ? t(`更新至 ${upd.latestCommitSha}`, `Update to ${upd.latestCommitSha}`)
      : t(`更新至 ${formatV(targetV)}`, `Update to ${formatV(targetV)}`);
    if (isSelfUpdate) {
      primaryBtn = `<button type="button" class="btn btn-update btn-sm" data-action="self-update" data-update-channel="${escapeHtml(upd?.updateChannel || '')}" data-target-version="${escapeHtml(targetV)}" data-target-ref="${escapeHtml(upd?.targetRef || '')}"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    } else if (isDirectGhUpdate || p._localOnly) {
      primaryBtn = `<button type="button" class="btn btn-update btn-sm" data-action="update-plugin-direct" data-id="${escapeHtml(directTargetId)}" data-dir="${escapeHtml(upd?.dir || installedDir)}" data-name="${escapeHtml(displayName)}" data-source="${escapeHtml(upd?.source || '')}" data-update-channel="${escapeHtml(upd?.updateChannel || '')}" data-target-ref="${escapeHtml(upd?.targetRef || '')}" data-update-kind="${escapeHtml(upd?.updateKind || '')}" data-track-branch="${escapeHtml(upd?.trackBranch || '')}" data-repo-url="${escapeHtml(upd?.repositoryUrl || repoUrl)}"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    } else {
      primaryBtn = `<button type="button" class="btn btn-update btn-sm" data-action="install" data-id="${escapeHtml(p.id)}" data-dir="${escapeHtml(installedDir)}"${lockAttr}>${icon('update', 12)} ${escapeHtml(updLabel)}</button>`;
    }
  } else if (st.installed) {
    if (isExternalUnmanaged) {
      const extLabel = isGitManaged ? t('Git 原生', 'Git Native') : t('无版本号', 'Unversioned');
      const extTip = isGitManaged
        ? t(
            '检测到 .git 目录且无 AGY Market 安装凭据，由外部 Git 管理更新，不纳入 AGY Market 自动更新或重新同步',
            'Managed outside AGY Market via native Git (.git detected without market receipt); excluded from AGY Market updates and re-sync',
          )
        : t(
            '未通过 AGY Market 安装且 plugin.json 未声明版本号，已屏蔽自动更新以避免误判',
            'Unmanaged plugin with no declared version in plugin.json; excluded from AGY Market update checks',
          );
      primaryBtn = `<span class="state-pill is-external ${isGitManaged ? 'is-git-native' : 'is-unversioned'}" title="${escapeHtml(extTip)}">${icon(isGitManaged ? 'lock' : 'info', 11)} <span>${escapeHtml(extLabel)}</span></span>`;
    } else if (isConfirmedLatest) {
      const latestPillHtml = renderLatestPill(true);
      if (isSelf) {
        primaryBtn = latestPillHtml;
      } else if (p._localOnly) {
        primaryBtn = `${latestPillHtml}<button type="button" class="btn btn-sm" data-action="update-plugin-direct" data-id="${escapeHtml(directTargetId)}" data-dir="${escapeHtml(installedDir)}" data-name="${escapeHtml(displayName)}" data-repo-url="${escapeHtml(repoUrl)}" data-force-resync="1"${lockAttr} title="${escapeHtml(t('重新拉取并覆盖同步插件文件', 'Re-sync plugin files from GitHub'))}">${icon('refresh', 12)} ${escapeHtml(t('重新同步', 'Re-sync'))}</button>`;
      } else {
        primaryBtn = `${latestPillHtml}<button type="button" class="btn btn-sm" data-action="install" data-id="${escapeHtml(p.id)}" data-dir="${escapeHtml(installedDir)}" data-force-resync="1"${lockAttr} title="${escapeHtml(t('重新拉取并覆盖同步插件文件', 'Re-sync plugin files'))}">${icon('refresh', 12)} ${escapeHtml(t('重新同步', 'Re-sync'))}</button>`;
      }
    } else if (hasRemoteSource && state.updates.loading) {
      primaryBtn = `<button type="button" class="btn btn-sm" data-action="sync-installed-plugin" data-dir="${escapeHtml(installedDir || (isSelf ? 'agy-market' : ''))}" data-id="${escapeHtml(directTargetId)}" data-name="${escapeHtml(displayName)}" disabled aria-disabled="true" aria-busy="true" title="${escapeHtml(t('正在检测插件更新，请稍候…', 'Checking for plugin updates…'))}">${icon('refresh', 12, 'spin')} ${escapeHtml(t('检测中…', 'Checking…'))}</button>`;
    } else if (hasRemoteSource) {
      primaryBtn = `<button type="button" class="btn btn-sm" data-action="sync-installed-plugin" data-dir="${escapeHtml(installedDir || (isSelf ? 'agy-market' : ''))}" data-id="${escapeHtml(directTargetId)}" data-name="${escapeHtml(displayName)}"${lockAttr}>${icon('update', 12)} ${escapeHtml(t('检查更新', 'Check Update'))}</button>`;
    } else {
      const noSourceLabel =
        localScope === 'workspace'
          ? t('工作区', 'Workspace')
          : localScope === 'builtin'
            ? t('内置', 'Built-in')
            : t('本地', 'Local');
      primaryBtn = `<span class="state-pill is-local">${escapeHtml(noSourceLabel)}</span>`;
    }
  } else {
    primaryBtn = `<button type="button" class="btn btn-primary btn-sm" data-action="install" data-id="${escapeHtml(p.id)}"${lockAttr}>${icon('download', 12)} ${escapeHtml(t('立即安装并启用', 'Install Now'))}</button>`;
  }

  const drawerPaneBtn = st.installed
    ? renderOpenPaneButtonHtml({
        dir: installedDir,
        sidecarPane: localItem?.sidecarPane || st.sidecarPane,
        enabled: isEnabled,
        btnClass: 'btn btn-sm',
        label: t('打开面板', 'Open Pane'),
      })
    : '';

  const drawerToggleHtml = st.installed
    ? `<div class="drawer-toggle-box">${renderToggleSliderHtml({
        dir: installedDir,
        enabled: isEnabled,
        canToggle: localItem ? localItem.canToggle : st.canToggle,
        toggleDisabledReason: isSelf ? 'self' : localItem ? localItem.toggleDisabledReason : st.toggleDisabledReason,
      })}</div>`
    : '';

  const drawerTitleHtml = isSafeHttpUrl(repoUrl)
    ? `<a class="drawer-title-link" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(t('在新窗口打开 GitHub 仓库', 'Open GitHub repository'))}"><span>${escapeHtml(p.displayName || p.canonicalName)}</span>${icon('arrowUpRight', 14)}</a>`
    : escapeHtml(p.displayName || p.canonicalName);

  let bodyHtml = '';
  if (state.detailTab === 'overview') {
    const langTag =
      state.detailReadme && !state.detailReadmeLoading
        ? `<div class="readme-lang-bar">
            <span class="readme-lang-pill">${icon('book', 12)} ${escapeHtml(
              state.detailReadmeIsZh
                ? t('简体中文说明文档', 'Simplified Chinese README')
                : t('English 原文文档', 'English README'),
            )}</span>
            <span>${escapeHtml(loc === 'zh' ? 'README.zh-CN.md / README.md' : 'README.en.md / README.md')}</span>
          </div>`
        : '';

    const drawerCatTagsHtml = renderCategoryTagsHtml(p.taxonomy?.categories, { maxCount: 0, clickable: false });
    const drawerThemesHtml = renderThemeSwatchStripHtml(p.capabilities, { compact: false });
    const hasNativeThemeBadge = Boolean(
      (p.capabilities?.badges || []).includes('native-theme') || getThemesPreviewList(p.capabilities).length > 0,
    );
    const drawerReviewReasons = Array.isArray(p.capabilities?.reviewReasons) ? p.capabilities.reviewReasons : [];
    const themeApplyTipHtml = hasNativeThemeBadge
      ? `<div class="theme-apply-tip-box" data-agy-theme-apply-tip="1">
          <div class="theme-apply-tip-head">${icon('palette', 13)}<span>${escapeHtml(t('应用原生主题指引', 'Applying Native Themes'))}</span></div>
          <div>${escapeHtml(
            t(
              '安装或更新不会自动覆盖你当前的外观预设。请前往 Antigravity 左侧栏 Plugins (Customizations) > Installed 打开本插件并点击主题卡片上的 Apply（或在 Settings > Appearance > Preset 随时切换或还原 Default）。',
              'Installing does not auto-switch your active preset. Open Plugins (Customizations) > Installed and click Apply on the theme card (or switch anytime under Settings > Appearance > Preset).',
            ),
          )}</div>
        </div>`
      : '';
    const reviewGateTipHtml = drawerReviewReasons.length > 0
      ? `<div class="review-gate-box" data-agy-review-gate-tip="1">
          <div class="review-gate-head">${icon('shield', 13)}<span>${escapeHtml(t('Antigravity 宿主审核 / 配置提示', 'Antigravity Host Review & Setup Note'))}</span></div>
          <div>${escapeHtml(
            t(
              `本插件声明了 ${formatReviewReasonList(drawerReviewReasons, 'zh')}。安装后 Antigravity 会将其暂留待审核状态，请前往 Plugins (Customizations) > Installed（${installedDir ? `customization://${installedDir}` : 'customization://<dir>'}）填写参数或确认权限后启用。`,
              `Declares ${formatReviewReasonList(drawerReviewReasons, 'en')}. Antigravity holds it for host setup/review after install — open Plugins (Customizations) > Installed (${installedDir ? `customization://${installedDir}` : 'customization://<dir>'}) to review and enable it.`,
            ),
          )}</div>
        </div>`
      : '';
    const asarGuideHtml = isAsarPlugin
      ? (() => {
          const patchGuide = buildAsarPatchGuidanceText('install');
          const guideCopy = loc === 'en' ? patchGuide.en : patchGuide.zh;
          const copyKey = `drawer-asar-${installedDir || p.id}`;
          const isCopied = state.copiedKey === copyKey;
          const copyToast = t(
            `已复制插件目录：${localPluginFolderPath}（请进入目录按文档运行补丁脚本如 node setup.cjs）`,
            `Copied plugin folder: ${localPluginFolderPath} (open folder and run bundled patch script e.g. node setup.cjs)`,
          );
          return `
            <div class="asar-patch-guide-box" data-agy-asar-guide="1">
              <div class="asar-patch-guide-head">
                ${icon('terminal', 13)}
                <span>${escapeHtml(t(`${ASAR_LABEL} 补丁脚本说明`, `${ASAR_LABEL} Patch Script Guide`))}</span>
              </div>
              <p class="asar-patch-guide-text">${escapeHtml(guideCopy)}</p>
              ${
                localPluginFolderPath
                  ? `<div class="asar-patch-guide-actions">
                      <code class="mono asar-patch-path" title="${escapeHtml(localPluginFolderPath)}">${escapeHtml(localPluginFolderPath)}</code>
                      <button type="button" class="btn btn-sm" data-action="copy-text" data-copy-key="${escapeHtml(copyKey)}" data-copy-val="${escapeHtml(localPluginFolderPath)}" data-copy-toast="${escapeHtml(copyToast)}">
                        ${icon(isCopied ? 'check' : 'copy', 11)}
                        <span>${escapeHtml(isCopied ? t('已复制路径', 'Copied') : t('复制插件目录', 'Copy Folder Path'))}</span>
                      </button>
                    </div>`
                  : ''
              }
            </div>
          `;
        })()
      : '';
    const archiveSizeText = formatBytesCompact(p.distribution?.sizeBytes);
    const installedVersion = localItem?.version || st.installedVersion;
    const versions = [
      ...(installedVersion ? [[t('已安装版本', 'Installed version'), installedVersion]] : []),
      ...(p.version && p.version !== installedVersion ? [[t('目录版本', 'Catalog version'), p.version]] : []),
    ];
    bodyHtml = `
      <div class="badge-row">
        ${drawerCatTagsHtml}
        ${renderBadgesHtml(p.capabilities)}
      </div>
      ${drawerThemesHtml}
      ${themeApplyTipHtml}
      ${reviewGateTipHtml}
      ${asarGuideHtml}
      ${langTag}
      <div class="md-body">
        ${
          state.detailReadmeLoading
            ? `<div class="skel-card" style="gap:9px">
                <div class="skel skel-line" style="width:45%;height:14px"></div>
                <div class="skel skel-line" style="width:92%"></div>
                <div class="skel skel-line" style="width:86%"></div>
                <div class="skel skel-line" style="width:68%"></div>
              </div>`
            : state.detailReadmeError
              ? `<p role="status">${escapeHtml(state.detailReadmeError)} <button type="button" class="btn btn-sm" data-action="retry-readme">${escapeHtml(t('重试', 'Retry'))}</button></p>`
              : renderSafeMarkdown(state.detailReadme, t('暂无 README 文档。', 'No README provided.'))
        }
      </div>
      <div class="meta-kv">
        <span class="muted">ID / Slug</span>
        <span class="mono">${escapeHtml(p.id)} (${escapeHtml(p.forceScopedInstall ? p.scopedName : p.canonicalName)})</span>
        ${versions.map(([label, version]) => `<span class="muted">${escapeHtml(label)}</span>
          <span class="meta-kv-val"><span class="mono">${escapeHtml(formatV(version))}</span>
            <button type="button" class="icon-btn btn-sm" data-action="copy-text" data-copy-key="version-${escapeHtml(version)}"
              data-copy-val="${escapeHtml(version)}" title="${escapeHtml(t('复制完整版本号', 'Copy full version'))}">${icon(state.copiedKey === 'version-' + version ? 'check' : 'copy', 11)}</button>
          </span>`).join('')}
        ${
          Array.isArray(p.taxonomy?.categories) && p.taxonomy.categories.length > 0
            ? `<span class="muted">${escapeHtml(t('分类', 'Categories'))}</span>
               <span>${escapeHtml(p.taxonomy.categories.map((c) => formatCategoryLabel(c, loc)).join(' · '))}</span>`
            : ''
        }
        ${
          isSafeHttpUrl(repoUrl)
            ? `<span class="muted">Repository</span>
               <span><a class="md-link" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repoUrl)}</a></span>`
            : ''
        }
        ${
          pluginRoot && pluginRoot !== '.'
            ? `<span class="muted">${escapeHtml(t('子目录', 'Subpath'))}</span>
               <span class="mono">${escapeHtml(pluginRoot)}</span>`
            : ''
        }
        ${
          p.gitTag || p.commitSha
            ? `<span class="muted">Tag / Commit</span>
               <span class="mono">${escapeHtml(p.gitTag || (p.commitSha ? 'commit' : 'n/a'))}${p.commitSha ? ` · ${escapeHtml(String(p.commitSha).slice(0, 12))}` : ''}</span>`
            : ''
        }
        ${
          archiveSizeText
            ? `<span class="muted">${escapeHtml(t('归档大小', 'Archive Size'))}</span>
               <span class="mono">${escapeHtml(archiveSizeText)}</span>`
            : ''
        }
        ${
          p.distribution?.sha256
            ? `<span class="muted">SHA-256</span>
               <span class="meta-kv-val">
                 <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(p.distribution.sha256)}</span>
                 <button type="button" class="icon-btn btn-sm" data-action="copy-text" data-copy-key="sha-${escapeHtml(p.id)}" data-copy-val="${escapeHtml(p.distribution.sha256)}" title="${escapeHtml(t('复制完整 SHA-256', 'Copy SHA-256'))}">
                   ${icon(state.copiedKey === `sha-${p.id}` ? 'check' : 'copy', 11)}
                 </button>
               </span>`
            : ''
        }
      </div>
    `;
  } else if (state.detailTab === 'changelog') {
    const changelogFromVer = localItem?.version || upd?.installedVersion || st.installedVersion || '?';
    const changelogTitle = upd
      ? isCommitUpdate
        ? `${formatV(changelogFromVer)} (${upd.installedCommitSha || String(localItem?.receipt?.commitSha || p.commitSha || '').slice(0, 7) || 'HEAD'} → ${upd.latestCommitSha})`
        : `${formatV(changelogFromVer)} → ${formatV(upd.latestVersion)}`
      : '';
    bodyHtml = upd
      ? `
        <div class="changelog-banner">
          <div style="display:flex;flex-direction:column;gap:3px">
            <div style="font-weight:700;font-size:12.5px">${escapeHtml(changelogTitle)}</div>
            <div class="muted" style="font-size:11.2px">${escapeHtml(
              upd.updateChannel === 'github-upstream'
                ? t('来源：GitHub 上游直连更新（Sidebar 内拉取并校验 SHA-256）', 'Source: GitHub upstream direct update (fetched & SHA-256 verified in Sidebar)')
                : upd.updateChannel === 'github-url' || isGithubUrlLocal
                  ? t('来源：GitHub 仓库直连更新（本地 SHA-256 校验）', 'Source: GitHub repository direct update (local SHA-256 verified)')
                  : t('来源：已验证目录（SHA-256 已校验）', 'Source: Verified Catalog (SHA-256 verified)'),
            )}</div>
          </div>
          ${isSafeHttpUrl(upd.releaseUrl) ? `<a class="btn btn-sm" href="${escapeHtml(upd.releaseUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(isCommitUpdate ? t('查看对比', 'Compare') : 'Release')} ${icon('external', 11)}</a>` : ''}
        </div>
        <div class="md-body">
          ${renderSafeMarkdown(upd.changelog, t('上游未附带详细的更新日志说明。', 'No release notes were provided for this version.'))}
        </div>
      `
      : `<div class="empty-state">
          <div class="empty-icon">${icon('history', 20)}</div>
          <div class="empty-title">${escapeHtml(notice || (isConfirmedLatest ? t('上次检查为最新', 'Up to date at last check') : t('暂无更新日志', 'No release notes available')))}</div>
          <div class="empty-sub">${escapeHtml(st.installed ? t(`已安装版本 ${formatV(st.installedVersion || localItem?.version)}`, `Installed version ${formatV(st.installedVersion || localItem?.version)}`) : t(`目录版本 ${formatV(p.version)} · 尚未安装`, `Catalog version ${formatV(p.version)} · Not installed`))}</div>
          ${isSafeHttpUrl(repoUrl) ? `<a class="btn btn-sm" href="${escapeHtml(repoUrl.replace(/\/+$/, ''))}/releases" target="_blank" rel="noopener noreferrer">${escapeHtml(t('查看 GitHub Releases', 'View GitHub Releases'))} ${icon('external', 11)}</a>` : ''}
        </div>`;
  } else if (state.detailTab === 'capabilities') {
    const cap = p.capabilities || {};
    const badges = Array.isArray(cap.badges) ? cap.badges : [];
    bodyHtml = `
      <div class="cap-detail-list">
        ${
          badges.length
            ? badges
                .map((id) => {
                  const spec = getUiBadgeSpec(id);
                  const label = cleanBadgeText(id, cap);
                  const baseDesc = loc === 'en' ? spec.descEn : spec.descZh;
                  const desc =
                    id === 'host-enhancement' && hasAppAsarCapability(p, cap, localItem, st)
                      ? `${baseDesc} ${loc === 'en' ? buildAsarPatchGuidanceText('install').en : buildAsarPatchGuidanceText('install').zh}`
                      : baseDesc;
                  return `
                    <div class="cap-detail-card">
                      <div><span class="cap-badge tone-${escapeHtml(spec.tone)}">${badgeIcon(id, 11)}<span>${escapeHtml(label)}</span></span></div>
                      <p class="cap-detail-desc">${escapeHtml(desc)}</p>
                    </div>
                  `;
                })
                .join('')
            : `<p class="muted">${escapeHtml(t('暂无静态能力声明数据。', 'No static capability metadata available.'))}</p>`
        }
      </div>
      <div class="meta-kv">
        <span class="muted">${escapeHtml(t('常驻规则估算', 'Global Rules'))}</span>
        <span class="mono">~${Number(cap.rulesEstimatedTokens || 0)} tokens</span>
        <span class="muted">MCP Servers</span>
        <span class="mono">${escapeHtml((cap.mcpServers || []).join(', ') || '—')}</span>
        <span class="muted">Remote Domains</span>
        <span class="mono">${escapeHtml((cap.mcpRemoteDomains || []).join(', ') || '—')}</span>
        <span class="muted">Hook Events</span>
        <span class="mono">${escapeHtml((cap.hookEvents || []).join(', ') || '—')}</span>
        <span class="muted">Host Enhance</span>
        <span class="mono">${escapeHtml((cap.hostEnhancementKind || []).join(', ') || '—')}</span>
        ${
          Array.isArray(cap.reviewReasons) && cap.reviewReasons.length > 0
            ? `<span class="muted">${escapeHtml(t('宿主审核项', 'Host Review'))}</span>
               <span>${escapeHtml(formatReviewReasonList(cap.reviewReasons, loc))}</span>`
            : ''
        }
        ${
          getThemesPreviewList(cap).length > 0
            ? `<span class="muted">${escapeHtml(t('原生主题', 'Native Themes'))}</span>
               <span class="mono">${escapeHtml(getThemesPreviewList(cap).map((x) => `${x.label} (${x.mode})`).join(', '))}</span>`
            : ''
        }
      </div>
    `;
  } else if (state.detailTab === 'discuss') {
    bodyHtml = renderDiscussTabContent(p);
  }

  return `
    <div class="drawer-backdrop" data-action="close-modal">
      <aside class="drawer-panel" style="--card-accent:${accent.a1};--card-accent-2:${accent.a2}" role="dialog" aria-modal="true" aria-label="${escapeHtml(p.displayName || p.canonicalName)}" data-stop-modal="1">
        <div class="drawer-hero">
          <div class="drawer-hero-top">
            ${renderLogoHtml(p.media?.iconUrl, p.displayName || p.canonicalName, { sizeClass: 'is-lg', isSelf })}
            <div class="drawer-hero-info">
              <h2 class="drawer-title">${drawerTitleHtml}</h2>
              <div class="drawer-subtitle">
                <span class="mono">${escapeHtml(p.forceScopedInstall ? p.scopedName : p.canonicalName)}</span>
                ${
                  upd
                    ? (() => {
                        const drawerFromVer = localItem?.version || upd.installedVersion || st.installedVersion || '?';
                        return isCommitUpdate
                          ? `<span class="version-delta">${escapeHtml(formatV(drawerFromVer))} (${escapeHtml(upd.installedCommitSha || String(localItem?.receipt?.commitSha || p.commitSha || '').slice(0, 7) || 'HEAD')} → ${escapeHtml(upd.latestCommitSha)})</span>`
                          : `<span class="version-delta">${escapeHtml(formatV(drawerFromVer))} → ${escapeHtml(formatV(upd.latestVersion))}</span>`;
                      })()
                    : hasAnyUpdate && st.installed
                      ? `<span class="version-delta">${escapeHtml(formatV(localItem?.version || st.installedVersion || '?'))} → ${escapeHtml(formatV(p.version))}</span>`
                      : isUnversionedExternal &&
                          (!localItem?.version || localItem.version === '0.0.0' || localItem.version === '?')
                        ? `<span class="version-tag is-unversioned-tag">${escapeHtml(t('无版本号', 'Unversioned'))}</span>`
                        : `<span class="version-tag">${escapeHtml(formatV(localItem?.version || p.version))}</span>`
                }
                ${isGithubUrlLocal ? `<span class="track-tag is-github-url">GitHub URL</span>` : ''}
                ${Number(p.repository?.stars || 0) > 0 ? `<span class="meta-star">${icon('star', 11)} ${Number(p.repository.stars)}</span>` : ''}
              </div>
            </div>
            <div class="drawer-header-actions">
              ${renderFavoriteButtonHtml({ key: favKey, displayName, sizeClass: 'is-drawer' })}
              <button type="button" class="icon-btn is-square" data-action="close-modal" title="${escapeHtml(t('关闭 (Esc)', 'Close (Esc)'))}">${icon('close', 14)}</button>
            </div>
          </div>

          <div class="drawer-cta-bar">
            ${drawerToggleHtml}
            ${primaryBtn}
            ${drawerPaneBtn}
            ${isSafeHttpUrl(repoUrl) ? `<a class="btn btn-sm" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub ${icon('external', 11)}</a>` : ''}
            ${discussUrl ? `<a class="btn btn-sm" href="${escapeHtml(discussUrl)}" target="_blank" rel="noopener noreferrer">${icon('message', 12)} ${escapeHtml(t('讨论区', 'Discussions'))}</a>` : ''}
            ${
              canUninstall
                ? `<button type="button" class="btn btn-danger-ghost btn-sm" data-action="prompt-uninstall" data-dir="${escapeHtml(installedDir)}" data-name="${escapeHtml(p.displayName || installedDir)}" data-version="${escapeHtml(st.installedVersion || p.version || '')}" data-fav-key="${escapeHtml(favKey)}"${lockAttr}>
                    ${icon('trash', 12)} ${escapeHtml(t('卸载插件', 'Uninstall'))}
                  </button>`
                : ''
            }
          </div>
        </div>

        <nav class="drawer-tabs" role="tablist">
          <button type="button" class="drawer-tab ${state.detailTab === 'overview' ? 'active' : ''}" data-action="detail-tab" data-tab="overview">
            ${icon('book', 12)} ${escapeHtml(t('概览', 'Overview'))}
          </button>
          <button type="button" class="drawer-tab ${state.detailTab === 'changelog' ? 'active' : ''}" data-action="detail-tab" data-tab="changelog">
            ${icon('history', 12)} ${escapeHtml(t('更新日志', 'Changelog'))}
            ${upd ? '<span class="status-dot is-pulse"></span>' : ''}
          </button>
          <button type="button" class="drawer-tab ${state.detailTab === 'capabilities' ? 'active' : ''}" data-action="detail-tab" data-tab="capabilities">
            ${icon('shield', 12)} ${escapeHtml(t('能力声明', 'Capabilities'))}
          </button>
          <button type="button" class="drawer-tab ${state.detailTab === 'discuss' ? 'active' : ''}" data-action="detail-tab" data-tab="discuss">
            ${icon('message', 12)} ${escapeHtml(t('讨论', 'Discuss'))}
          </button>
        </nav>

        <div class="drawer-body" id="market-drawer-body">
          ${bodyHtml}
        </div>
      </aside>
    </div>
  `;
}

// ==========================================================================
// Modals & Reconnect Overlay
// ==========================================================================

function renderGithubUrlModal() {
  const m = state.githubUrlModal;
  if (!m) return '';
  const isBusyPhase = m.phase === 'inspecting' || m.phase === 'installing';
  const loc = getLocale();

  let bodyHtml = '';
  let footerHtml = '';

  if (m.phase === 'input') {
    bodyHtml = `
      <p class="muted" style="margin:0;line-height:1.55">${escapeHtml(
        t(
          '粘贴公开 GitHub 插件仓库、子目录或归档链接，系统将先下载并计算 SHA-256、执行本地静态预检，确认后再安装。',
          'Paste a public GitHub repository, subpath, or tarball URL. AGY Market will download the archive, verify SHA-256, and run local static checks before installing.',
        ),
      )}</p>
      <div class="gh-url-input-row">
        <input
          id="github-url-input"
          class="text-input gh-url-input"
          type="text"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          placeholder="https://github.com/owner/repo"
          value="${escapeHtml(m.url || '')}"
        />
      </div>
      ${
        m.error
          ? `<div class="gh-inline-error" role="alert">${icon('alertTriangle', 14)}<span>${escapeHtml(m.error)}</span></div>`
          : ''
      }
      <div class="gh-url-formats">
        <div class="gh-url-formats-title">${escapeHtml(t('支持的链接格式', 'Supported URL formats'))}</div>
        <div class="gh-url-format-row">
          <span>${escapeHtml(t('仓库主页', 'Repository'))}:</span>
          <code>https://github.com/&lt;owner&gt;/&lt;repo&gt;</code>
        </div>
        <div class="gh-url-format-row">
          <span>${escapeHtml(t('分支或 Monorepo 子目录', 'Branch / Monorepo Subpath'))}:</span>
          <code>.../tree/&lt;branch&gt;/&lt;subpath&gt;</code>
        </div>
        <div class="gh-url-format-row">
          <span>${escapeHtml(t('指定 Release 标签', 'Release Tag'))}:</span>
          <code>.../releases/tag/&lt;tag&gt;</code>
        </div>
        <div class="gh-url-format-row">
          <span>${escapeHtml(t('归档直链', 'Tarball URL'))}:</span>
          <code>.../releases/download/&lt;tag&gt;/&lt;file&gt;.tar.gz</code>
        </div>
      </div>
    `;
    footerHtml = `
      <button type="button" class="btn btn-sm" data-action="close-modal">${escapeHtml(t('取消', 'Cancel'))}</button>
      <button type="button" id="gh-inspect-submit-btn" class="btn btn-primary btn-sm" data-action="inspect-github-url" ${!String(m.url || '').trim() ? 'disabled' : ''}>
        ${icon('search', 12)}
        <span>${escapeHtml(t('解析预检', 'Inspect'))}</span>
      </button>
    `;
  } else if (m.phase === 'inspecting') {
    bodyHtml = `
      <div class="gh-progress-box">
        <div class="reconnect-orb">${icon('refresh', 20, 'spin')}</div>
        <div class="gh-progress-title">${escapeHtml(t('正在获取归档并执行本地静态检查…', 'Fetching archive and running local static checks…'))}</div>
        <div class="gh-progress-url" title="${escapeHtml(m.url || '')}">${escapeHtml(m.url || '')}</div>
        <div class="progress-track"><div class="progress-fill"></div></div>
        <div class="muted" style="font-size:11.4px;line-height:1.5">${escapeHtml(
          t(
            '正在下载压缩包、计算 SHA-256 摘要并扫描 plugin.json 与能力声明，请稍候。',
            'Downloading tarball, computing SHA-256 digest, and inspecting plugin.json & capabilities…',
          ),
        )}</div>
      </div>
    `;
    footerHtml = `
      <span class="muted" style="font-size:11.2px;margin-right:auto">${escapeHtml(t('预检完成后将展示详情供确认', 'Preview will appear once inspection finishes'))}</span>
    `;
  } else if (m.phase === 'subpaths') {
    const res = m.inspectResult || {};
    const candidates = Array.isArray(m.subpathCandidates)
      ? m.subpathCandidates
      : Array.isArray(res.candidates)
        ? res.candidates
        : [];
    const repoUrl = res.repoUrl || (isSafeHttpUrl(m.url) ? m.url : '');
    const subpathIntro =
      (loc === 'en' ? res.reasonEn || res.reasonZh : res.reasonZh || res.reasonEn) ||
      t(
        `该仓库包含 ${candidates.length} 个插件子目录，请选择需要预检和安装的插件：`,
        `Found ${candidates.length} plugin subpaths in this repository. Select one to inspect and install:`,
      );
    bodyHtml = `
      <p class="muted" style="margin:0;line-height:1.5">${escapeHtml(subpathIntro)}</p>
      ${
        isSafeHttpUrl(repoUrl)
          ? `<div style="font-size:11.4px"><a class="md-link" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repoUrl)} ${icon('external', 11)}</a></div>`
          : ''
      }
      <div class="gh-subpath-list">
        ${candidates
          .map((cand) => {
            const cName = cand.displayName || cand.name || cand.pluginRoot;
            const cDesc =
              typeof cand.description === 'object'
                ? cand.description[loc] || cand.description.zh || cand.description.en || ''
                : String(cand.description || '');
            return `
              <button type="button" class="gh-subpath-item" data-action="select-github-subpath" data-plugin-root="${escapeHtml(cand.pluginRoot || '.')}">
                <div class="gh-subpath-copy">
                  <div class="gh-subpath-head">
                    <span class="gh-subpath-name">${escapeHtml(cName)}</span>
                    ${cand.version ? `<span class="version-tag">${escapeHtml(formatV(cand.version))}</span>` : ''}
                    <span class="gh-subpath-path">${icon('folder', 11)} ${escapeHtml(cand.pluginRoot || '.')}</span>
                  </div>
                  ${cDesc ? `<div class="gh-subpath-desc">${escapeHtml(cDesc)}</div>` : ''}
                </div>
                <span class="muted">${icon('chevronRight', 14)}</span>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
    footerHtml = `
      <button type="button" class="btn btn-sm" data-action="reset-github-url-modal">${escapeHtml(t('返回修改链接', 'Edit URL'))}</button>
      <button type="button" class="btn btn-sm" data-action="close-modal">${escapeHtml(t('取消', 'Cancel'))}</button>
    `;
  } else if (m.phase === 'preview' || m.phase === 'installing') {
    const isInstalling = m.phase === 'installing';
    const res = m.inspectResult || {};
    const plugin = res.plugin || {};
    const pf = res.preflight || {};
    const esc = normalizeInspectEscalation(res.escalation);
    const catalogMatch = res.catalogMatch || null;
    const allWarnings = [
      ...(Array.isArray(res.warnings) ? res.warnings : []),
      ...(Array.isArray(res.componentWarnings) ? res.componentWarnings : []),
    ]
      .map(formatInspectWarningItem)
      .filter(Boolean);

    const displayName = plugin.displayName || plugin.canonicalName || plugin.id || 'Plugin';
    const canonicalName = plugin.canonicalName || plugin.id || '';
    const scopedName = plugin.scopedName || canonicalName;
    const version = plugin.version || '0.0.0';
    const pluginRoot = plugin.pluginRoot || plugin.repository?.pluginRoot || m.selectedPluginRoot || '.';
    const sha256 = plugin.sha256 || plugin.distribution?.sha256 || '';
    const commitSha = plugin.commitSha || '';
    const gitTag = plugin.gitTag || '';
    const sizeLabel = formatBytesCompact(plugin.sizeBytes);
    const channelLabel = formatInspectChannelLabel(plugin.channelUsed);
    const repoUrl = plugin.repoUrl || plugin.repository?.url || res.repoUrl || '';
    const descText =
      typeof plugin.description === 'object'
        ? plugin.description[loc] || plugin.description.zh || plugin.description.en || ''
        : String(plugin.description || '');
    const capabilities = plugin.capabilities || { badges: [] };
    const rulesTokens = Number(capabilities.rulesEstimatedTokens || 0);

    const isUpdate = pf.action === 'update';
    const conflictItem = pf.conflictItem || pf.conflict || null;
    const hasConflict = pf.action === 'conflict-prompt' || Boolean(conflictItem);
    const isForcedScoped = (pf.action === 'install-scoped' || Boolean(pf.isForeignSelfCollision)) && !hasConflict;
    const canReplace = Boolean(
      pf.canReplace ??
        (Array.isArray(pf.choices) && pf.choices.includes('replace') && conflictItem?.dir !== 'agy-market'),
    );

    const tagCommitLabel =
      gitTag && commitSha
        ? `${gitTag} · ${String(commitSha).slice(0, 12)}`
        : gitTag
          ? gitTag
          : commitSha
            ? `commit · ${String(commitSha).slice(0, 12)}`
            : '';

    let modeSectionHtml = '';
    if (isUpdate) {
      const targetDir = pf.targetDir || pf.existingInstall?.dir || canonicalName;
      const isParked = Boolean(pf.existingInstall?.parkedByMarket || pf.existingInstall?.currentlyParked);
      modeSectionHtml = `
        <div class="gh-notice-box is-info">
          <div class="gh-notice-head">${icon('refresh', 13)} <span>${escapeHtml(t('同源插件原地更新', 'Same-Source Update'))}</span></div>
          <div>${escapeHtml(
            t(
              `本地目录 "${targetDir}" 已安装同源插件${pf.existingInstall?.version ? ` (${formatV(pf.existingInstall.version)})` : ''}，确认后将更新至 ${formatV(version)}${isParked ? '（更新后仍保持停放禁用状态）' : ''}。`,
              `Existing install found in "${targetDir}"${pf.existingInstall?.version ? ` (${formatV(pf.existingInstall.version)})` : ''}. Will update in place to ${formatV(version)}${isParked ? ' (remains parked/disabled)' : ''}.`,
            ),
          )}</div>
        </div>
      `;
    } else if (hasConflict) {
      const conflictDir = conflictItem?.dir || canonicalName;
      const conflictScope = conflictItem?.scope || 'global';
      modeSectionHtml = `
        <div class="gh-notice-box is-warn">
          <div class="gh-notice-head">${icon('alertCircle', 13)} <span>${escapeHtml(t('检测到本地同名插件冲突', 'Local Plugin Name Collision'))}</span></div>
          <div>${escapeHtml(
            t(
              `本机已存在同名插件 "${conflictDir}" (${conflictScope})，默认推荐使用隔离命名共存安装。`,
              `A local plugin "${conflictDir}" (${conflictScope}) already uses this name. Scoped isolation is selected by default.`,
            ),
          )}</div>
        </div>
        <div class="gh-mode-section">
          <div class="gh-mode-label">${escapeHtml(t('安装方式', 'Install Mode'))}</div>
          <div class="gh-mode-list">
            <button type="button" class="gh-mode-option ${m.installMode === 'isolate' ? 'is-selected' : ''}" data-action="select-github-install-mode" data-mode="isolate" ${isInstalling ? 'disabled' : ''}>
              <span class="gh-mode-radio" aria-hidden="true"></span>
              <span class="gh-mode-copy">
                <span class="gh-mode-title">
                  <span>${escapeHtml(t('隔离安装（推荐）', 'Isolated Install (Recommended)'))}</span>
                  <span class="version-tag">${escapeHtml(scopedName)}</span>
                </span>
                <span class="gh-mode-sub">${escapeHtml(t('写入独立目录并重命名清单标识，与现有本地插件安全共存。', 'Installs into a scoped directory so it coexists with the existing local plugin.'))}</span>
              </span>
            </button>
            ${
              canReplace
                ? `<button type="button" class="gh-mode-option ${m.installMode === 'replace' ? 'is-selected' : ''}" data-action="select-github-install-mode" data-mode="replace" ${isInstalling ? 'disabled' : ''}>
                    <span class="gh-mode-radio" aria-hidden="true"></span>
                    <span class="gh-mode-copy">
                      <span class="gh-mode-title">
                        <span>${escapeHtml(t('覆盖替换本地同名插件', 'Replace Existing Local Plugin'))}</span>
                        <span class="version-tag">${escapeHtml(conflictDir)}</span>
                      </span>
                      <span class="gh-mode-sub">${escapeHtml(t('用此仓库内容替换现有全局目录中的插件文件。', 'Replaces the files inside the existing global plugin directory.'))}</span>
                    </span>
                  </button>`
                : ''
            }
          </div>
        </div>
      `;
    } else if (isForcedScoped) {
      modeSectionHtml = `
        <div class="gh-mode-section">
          <div class="gh-mode-label">${escapeHtml(t('安装方式', 'Install Mode'))}</div>
          <div class="gh-mode-list">
            <button type="button" class="gh-mode-option is-selected" data-action="select-github-install-mode" data-mode="isolate" ${isInstalling ? 'disabled' : ''}>
              <span class="gh-mode-radio" aria-hidden="true"></span>
              <span class="gh-mode-copy">
                <span class="gh-mode-title">
                  <span>${escapeHtml(t('隔离安装', 'Isolated Install'))}</span>
                  <span class="version-tag">${escapeHtml(scopedName)}</span>
                </span>
                <span class="gh-mode-sub">${escapeHtml(t('该插件将采用命名空间隔离目录安装，避免与内置或核心插件冲突。', 'Installs into a scoped directory to avoid naming collisions.'))}</span>
              </span>
            </button>
          </div>
        </div>
      `;
    } else {
      modeSectionHtml = `
        <div class="gh-mode-section">
          <div class="gh-mode-label">${escapeHtml(t('安装方式', 'Install Mode'))}</div>
          <div class="gh-mode-list">
            <button type="button" class="gh-mode-option ${m.installMode === 'native' ? 'is-selected' : ''}" data-action="select-github-install-mode" data-mode="native" ${isInstalling ? 'disabled' : ''}>
              <span class="gh-mode-radio" aria-hidden="true"></span>
              <span class="gh-mode-copy">
                <span class="gh-mode-title">
                  <span>${escapeHtml(t('原生安装', 'Native Install'))}</span>
                  <span class="version-tag">${escapeHtml(canonicalName)}</span>
                </span>
                <span class="gh-mode-sub">${escapeHtml(t('未检测到本地同名冲突，按插件原生名称安装。', 'No local collision found. Installs under the plugin canonical name.'))}</span>
              </span>
            </button>
            <button type="button" class="gh-mode-option ${m.installMode === 'isolate' ? 'is-selected' : ''}" data-action="select-github-install-mode" data-mode="isolate" ${isInstalling ? 'disabled' : ''}>
              <span class="gh-mode-radio" aria-hidden="true"></span>
              <span class="gh-mode-copy">
                <span class="gh-mode-title">
                  <span>${escapeHtml(t('隔离安装', 'Isolated Install'))}</span>
                  <span class="version-tag">${escapeHtml(scopedName)}</span>
                </span>
                <span class="gh-mode-sub">${escapeHtml(t('使用 <owner>--<slug> 命名空间目录安装，便于与其他源区分。', 'Installs into an <owner>--<slug> scoped directory.'))}</span>
              </span>
            </button>
          </div>
        </div>
      `;
    }

    const escalationHtml = esc.hasEscalation
      ? `
        <div class="escalation-item">
          <div class="escalation-item-head">
            <span style="display:inline-flex;align-items:center;gap:6px;color:var(--m-warn)">${icon('shieldAlert', 14)} ${escapeHtml(t('本次更新包含新增能力声明', 'Update Adds New Capabilities'))}</span>
          </div>
          ${esc.addedBadges.length ? `<div class="badge-row">${renderBadgesHtml({ badges: esc.addedBadges })}</div>` : ''}
          ${
            esc.addedDomains.length
              ? `<div class="muted" style="font-size:11.2px">${escapeHtml(t('新增远程 MCP 域名', 'New Remote MCP Domains'))}: <span class="mono">${escapeHtml(esc.addedDomains.join(', '))}</span></div>`
              : ''
          }
          ${
            esc.addedHooks.length
              ? `<div class="muted" style="font-size:11.2px">${escapeHtml(t('新增生命周期钩子', 'New Lifecycle Hooks'))}: <span class="mono">${escapeHtml(esc.addedHooks.join(', '))}</span></div>`
              : ''
          }
          <label class="gh-escalate-check">
            <input id="gh-confirm-escalation" type="checkbox" ${m.confirmEscalation ? 'checked' : ''} ${isInstalling ? 'disabled' : ''} />
            <span>${escapeHtml(t('我已了解上述新增能力并确认继续更新', 'I have reviewed the added capabilities and confirm the update'))}</span>
          </label>
        </div>
      `
      : '';

    bodyHtml = `
      <div class="gh-preview-card">
        <div class="gh-preview-head">
          <div class="gh-preview-title-row">
            <span class="gh-preview-name">${escapeHtml(displayName)}</span>
            <span class="version-tag">${escapeHtml(formatV(version))}</span>
          </div>
          <div class="gh-meta-pills">
            ${
              pluginRoot && pluginRoot !== '.'
                ? `<span class="gh-meta-pill">${icon('folder', 11)} ${escapeHtml(
                    plugin.autoDetectedSubpath
                      ? t(`已自动定位子目录: ${pluginRoot}`, `Auto-detected subpath: ${pluginRoot}`)
                      : t(`子目录: ${pluginRoot}`, `Subpath: ${pluginRoot}`),
                  )}</span>`
                : ''
            }
            ${channelLabel ? `<span class="gh-meta-pill is-subtle">${escapeHtml(channelLabel)}</span>` : ''}
            ${plugin.rateLimitedFallback ? `<span class="gh-meta-pill is-subtle">${escapeHtml(t('免 API 限流直拉', 'Zero-API Fallback'))}</span>` : ''}
            ${sizeLabel ? `<span class="gh-meta-pill is-subtle">${escapeHtml(sizeLabel)}</span>` : ''}
          </div>
        </div>

        ${descText ? `<p class="gh-preview-desc">${escapeHtml(descText)}</p>` : ''}

        ${renderThemeSwatchStripHtml(capabilities, { compact: true })}

        ${capabilities.badges?.length ? `<div class="badge-row">${renderBadgesHtml(capabilities)}</div>` : ''}

        <div class="gh-meta-grid">
          <span class="muted">ID / Slug</span>
          <span class="mono" style="word-break:break-all">${escapeHtml(plugin.id || canonicalName)}${canonicalName && canonicalName !== plugin.id ? ` (${escapeHtml(canonicalName)})` : ''}</span>
          ${
            tagCommitLabel
              ? `<span class="muted">Ref / Commit</span>
                 <span class="mono">${escapeHtml(tagCommitLabel)}</span>`
              : ''
          }
          ${
            sha256
              ? `<span class="muted">SHA-256</span>
                 <span class="gh-meta-val">
                   <span class="mono" title="${escapeHtml(sha256)}">${escapeHtml(String(sha256).slice(0, 16))}…</span>
                   <button type="button" class="icon-btn btn-sm" data-action="copy-text" data-copy-key="gh-sha" data-copy-val="${escapeHtml(sha256)}" title="${escapeHtml(t('复制完整 SHA-256', 'Copy full SHA-256'))}">
                     ${icon(state.copiedKey === 'gh-sha' ? 'check' : 'copy', 11)}
                   </button>
                 </span>`
              : ''
          }
          ${
            rulesTokens > 0
              ? `<span class="muted">${escapeHtml(t('常驻规则', 'Rules'))}</span>
                 <span class="mono">~${rulesTokens} tokens</span>`
              : ''
          }
          ${
            isSafeHttpUrl(repoUrl)
              ? `<span class="muted">GitHub</span>
                 <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><a class="md-link" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repoUrl)}</a></span>`
              : ''
          }
        </div>
      </div>

      ${
        catalogMatch
          ? `<div class="gh-notice-box is-info">
              <div class="gh-notice-head">${icon('info', 13)} <span>${escapeHtml(t('该插件已收录于市场目录', 'Listed in Market Catalog'))}</span></div>
              <div>${escapeHtml(
                t(
                  `目录中已存在 ${catalogMatch.id || displayName}${catalogMatch.version ? ` (${formatV(catalogMatch.version)})` : ''}，你可以继续通过当前链接安装，或在探索页使用目录版本。`,
                  `Found ${catalogMatch.id || displayName}${catalogMatch.version ? ` (${formatV(catalogMatch.version)})` : ''} in the catalog. You can still continue installing from this URL or install from Discover.`,
                ),
              )}</div>
            </div>`
          : res.isPublicRepo && res.nomination?.issueUrl && isSafeHttpUrl(res.nomination.issueUrl)
            ? `<div class="gh-notice-box is-nomination" data-agy-nomination-banner="1">
                <div class="gh-notice-head">${icon('sparkle', 13)} <span>${escapeHtml(t('分享此公开插件到 AGY Market？', 'Share this public plugin with AGY Market?'))}</span></div>
                <div>${escapeHtml(
                  t(
                    '该公开插件尚未收录于社区目录。点击下方按钮将打开 GitHub 提名表单（仅预填 owner/repo 与插件子目录，不含任何本机或账号信息）。',
                    'This public plugin is not yet listed in the community catalog. Opens a pre-filled GitHub Issue with only owner/repo and pluginRoot (zero local or account data).',
                  ),
                )}</div>
                <div class="gh-nomination-actions">
                  <a class="btn btn-sm gh-nominate-btn" href="${escapeHtml(res.nomination.issueUrl)}" target="_blank" rel="noopener noreferrer">
                    ${icon('plus', 12)}
                    <span>${escapeHtml(t('分享到社区目录', 'Share to AGY Market'))}</span>
                    ${icon('external', 11)}
                  </a>
                </div>
              </div>`
            : ''
      }

      ${
        allWarnings.length > 0
          ? `<div class="gh-notice-box is-warn">
              <div class="gh-notice-head">${icon('alertCircle', 13)} <span>${escapeHtml(t('静态预检提示', 'Preflight Notes'))}</span></div>
              <ul class="gh-notice-list">
                ${allWarnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}
              </ul>
            </div>`
          : ''
      }

      ${
        hasAppAsarCapability(plugin)
          ? `<div class="gh-notice-box is-info">
              <div class="gh-notice-head">${icon('terminal', 13)} <span>${escapeHtml(t(`${ASAR_LABEL} 补丁脚本提示`, `${ASAR_LABEL} Patch Script Note`))}</span></div>
              <div>${escapeHtml(loc === 'en' ? buildAsarPatchGuidanceText('install').en : buildAsarPatchGuidanceText('install').zh)}</div>
            </div>`
          : ''
      }

      ${modeSectionHtml}
      ${escalationHtml}

      ${
        m.error
          ? `<div class="gh-inline-error" role="alert">${icon('alertTriangle', 14)}<span>${escapeHtml(m.error)}</span></div>`
          : ''
      }

      ${isInstalling ? `<div class="progress-track"><div class="progress-fill"></div></div>` : ''}
    `;

    const hasSubpathList = Array.isArray(m.subpathCandidates) && m.subpathCandidates.length > 1;
    const submitDisabled = isInstalling || isUpdateActionLocked() || (esc.hasEscalation && !m.confirmEscalation);
    footerHtml = `
      ${
        hasSubpathList
          ? `<button type="button" class="btn btn-sm" data-action="back-github-subpaths" ${isInstalling ? 'disabled' : ''}>${icon('folder', 12)} ${escapeHtml(t('切换子目录', 'Subpaths'))}</button>`
          : ''
      }
      <button type="button" class="btn btn-sm" data-action="reset-github-url-modal" ${isInstalling ? 'disabled' : ''}>${escapeHtml(t('返回修改链接', 'Edit URL'))}</button>
      <button type="button" class="btn btn-primary btn-sm" data-action="install-github-url"${submitDisabled ? ' disabled aria-disabled="true"' : ''}>
        ${icon(isInstalling ? 'refresh' : isUpdate ? 'update' : 'download', 12, isInstalling ? 'spin' : '')}
        <span>${escapeHtml(
          isInstalling
            ? t(isUpdate ? '更新中…' : '安装中…', isUpdate ? 'Updating…' : 'Installing…')
            : isUpdate
              ? t('确认更新', 'Confirm Update')
              : t('确认安装', 'Confirm Install'),
        )}</span>
      </button>
    `;
  } else if (m.phase === 'unsupported') {
    const res = m.inspectResult || {};
    const isSecurity = res.status === 'SECURITY_BLOCKED' || res.status === 'UNSAFE_ARCHIVE';
    const reason =
      (loc === 'en' ? res.reasonEn || res.reasonZh : res.reasonZh || res.reasonEn) ||
      res.error ||
      t(
        '该仓库未包含有效的 Antigravity plugin.json 清单或未通过本地安全检查，无法直接安装。',
        'This repository does not contain a valid Antigravity plugin.json or failed local safety checks.',
      );
    const rawHints = loc === 'en' ? res.hintsEn ?? res.hintsZh : res.hintsZh ?? res.hintsEn;
    const hints = Array.isArray(rawHints) ? rawHints.filter(Boolean) : rawHints ? [String(rawHints)] : [];
    const fileOverview = Array.isArray(res.fileOverview) ? res.fileOverview.filter(Boolean) : [];
    const repoUrl = res.repoUrl || (isSafeHttpUrl(m.url) ? m.url : '');

    bodyHtml = `
      <div class="gh-unsupported-box ${isSecurity ? 'is-security' : ''}">
        <div class="gh-unsupported-head">
          ${icon(isSecurity ? 'shieldAlert' : 'alertTriangle', 15)}
          <span>${escapeHtml(
            isSecurity
              ? t('本地安全检查未通过，已拦截安装', 'Blocked by Local Safety Check')
              : t('暂不支持作为原生插件直接安装', 'Cannot Install as Native Plugin'),
          )}</span>
          ${res.reasonCode ? `<span class="gh-reason-code">${escapeHtml(res.reasonCode)}</span>` : ''}
        </div>
        <p class="gh-unsupported-reason">${escapeHtml(reason)}</p>
        ${
          hints.length > 0
            ? `<ul class="gh-hints-list">${hints.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>`
            : ''
        }
        ${
          fileOverview.length > 0
            ? `<div class="gh-file-chips-wrap">
                <div class="gh-file-chips-label">${escapeHtml(t('仓库顶层文件概览', 'Repository File Overview'))}</div>
                <div class="gh-file-chips">
                  ${fileOverview.map((f) => `<span class="gh-file-chip">${escapeHtml(f)}</span>`).join('')}
                </div>
              </div>`
            : ''
        }
      </div>
    `;
    footerHtml = `
      ${
        isSafeHttpUrl(repoUrl)
          ? `<a class="btn btn-sm" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('在 GitHub 查看仓库', 'View on GitHub'))} ${icon('arrowUpRight', 12)}</a>`
          : ''
      }
      <button type="button" class="btn btn-primary btn-sm" data-action="reset-github-url-modal">${escapeHtml(t('换一个链接', 'Try Another URL'))}</button>
      <button type="button" class="btn btn-sm" data-action="close-modal">${escapeHtml(t('关闭', 'Close'))}</button>
    `;
  }

  return `
    <div class="modal-backdrop" ${isBusyPhase ? '' : 'data-action="close-modal"'}>
      <div class="modal-box gh-url-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('通过 GitHub 链接添加插件', 'Add Plugin via GitHub URL'))}" data-stop-modal="1">
        <div class="modal-header">
          <div class="modal-title-wrap">
            ${icon('link', 15)}
            <span>${escapeHtml(t('通过 GitHub 链接添加插件', 'Add Plugin via GitHub URL'))}</span>
          </div>
          <button type="button" class="icon-btn is-square" data-action="close-modal" ${isBusyPhase ? 'disabled' : ''} title="${escapeHtml(t('关闭 (Esc)', 'Close (Esc)'))}">${icon('close', 14)}</button>
        </div>
        <div class="modal-body">
          ${bodyHtml}
        </div>
        <div class="modal-footer">
          ${footerHtml}
        </div>
      </div>
    </div>
  `;
}

function renderModals() {
  let html = '';
  const updateActionLocked = isUpdateActionLocked();
  const lockAttr = updateActionLocked ? ' disabled aria-disabled="true"' : '';

  if (state.detailPlugin) {
    html += renderDetailDrawer();
  }

  if (state.removeConfirmModal) {
    const rm = state.removeConfirmModal;
    const isRemoving = Boolean(state.removingDir && state.removingDir === rm.dir);
    const uninstallLocked =
      isRemoving ||
      isUpdateCheckBusy() ||
      Boolean(
        state.busyId ||
          state.batchUpdating ||
          state.selfUpdateBusy ||
          state.removingDir ||
          (state.githubUrlModal && state.githubUrlModal.phase === 'installing'),
      );
    html += `
      <div class="modal-backdrop" ${isRemoving ? '' : 'data-action="close-modal"'}>
        <div class="modal-box" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('确认卸载插件', 'Confirm Uninstall Plugin'))}" data-stop-modal="1">
          <div class="modal-header">
            <div class="modal-title-wrap">
              <span style="color:var(--m-danger)">${icon('trash', 15)}</span>
              <span>${escapeHtml(t('确认卸载插件', 'Confirm Uninstall Plugin'))}</span>
            </div>
            <button type="button" class="icon-btn is-square" data-action="close-modal" ${isRemoving ? 'disabled' : ''}>${icon('close', 14)}</button>
          </div>
          <div class="modal-body">
            <p style="margin:0;line-height:1.58">${escapeHtml(
              t(
                `即将永久卸载本地插件目录 "${rm.dir}"（${rm.displayName}${rm.version ? ` ${formatV(rm.version)}` : ''}）及其停放仓文件。若仅需暂时关闭，建议直接使用卡片底部的「启用 / 禁用」停放仓滑块。`,
                `This permanently uninstalls "${rm.dir}" (${rm.displayName}${rm.version ? ` ${formatV(rm.version)}` : ''}) from local plugins and parked storage. To temporarily pause a plugin without uninstalling it, use the Enable/Disable toggle slider instead.`,
              ),
            )}</p>
            ${
              rm.isFavorited
                ? `<label class="uninstall-fav-check">
                    <input id="uninstall-remove-favorite" type="checkbox" ${rm.removeFavorite ? 'checked' : ''} ${isRemoving ? 'disabled' : ''} />
                    <span>${escapeHtml(t('同时从收藏夹移除', 'Also remove from Favorites'))}</span>
                  </label>`
                : ''
            }
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-sm" data-action="close-modal" ${isRemoving ? 'disabled' : ''}>${escapeHtml(t('取消', 'Cancel'))}</button>
            <button type="button" class="btn btn-danger-solid btn-sm" data-action="confirm-uninstall" data-dir="${escapeHtml(rm.dir)}"${uninstallLocked ? ' disabled aria-disabled="true"' : ''}>
              ${icon(isRemoving ? 'refresh' : 'trash', 12, isRemoving ? 'spin' : '')}
              ${escapeHtml(isRemoving ? t('卸载中…', 'Uninstalling…') : t('确认卸载', 'Uninstall'))}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.selfChangelogModal && state.updates.selfUpdate) {
    const su = state.updates.selfUpdate;
    const selfLoc = getGlobalInstalledByDirMap().get('agy-market') || null;
    const selfFromV = selfLoc?.version || state.serverState?.plugin?.version || su.installedVersion || '?';
    const selfToV = su.latestVersion || '?';
    const selfFromClean = stripV(selfFromV);
    const selfToClean = stripV(selfToV);
    if (
      selfFromClean &&
      selfToClean &&
      selfFromClean !== '?' &&
      selfToClean !== '?' &&
      isNewerVersion(selfToClean, selfFromClean)
    ) {
      html += `
      <div class="modal-backdrop" data-action="close-modal">
        <div class="modal-box" data-stop-modal="1">
          <div class="modal-header">
            <div class="modal-title-wrap">
              ${icon('sparkle', 15)}
              <span>${escapeHtml(t('AGY Market 新版本更新日志', 'AGY Market Release Notes'))}</span>
              <span class="version-delta">${escapeHtml(formatV(selfFromV))} → ${escapeHtml(formatV(selfToV))}</span>
            </div>
            <button type="button" class="icon-btn is-square" data-action="close-modal">${icon('close', 14)}</button>
          </div>
          <div class="modal-body md-body">
            ${renderSafeMarkdown(su.changelog, t('暂无更新日志详情。', 'No changelog provided.'))}
          </div>
          <div class="modal-footer">
            ${isSafeHttpUrl(su.releaseUrl) ? `<a class="btn btn-sm" href="${escapeHtml(su.releaseUrl)}" target="_blank" rel="noopener noreferrer">GitHub Release ${icon('external', 11)}</a>` : ''}
            <button type="button" class="btn btn-sm" data-action="close-modal">${escapeHtml(t('关闭', 'Close'))}</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="self-update" data-update-channel="${escapeHtml(su.updateChannel || '')}" data-target-version="${escapeHtml(su.latestVersion || '')}" data-target-ref="${escapeHtml(su.targetRef || '')}"${lockAttr}>${icon(state.selfUpdateBusy ? 'refresh' : 'update', 12, state.selfUpdateBusy ? 'spin' : '')} ${escapeHtml(state.selfUpdateBusy ? t('正在更新…', 'Updating…') : t('立即更新市场', 'Update Market'))}</button>
          </div>
        </div>
      </div>
    `;
    }
  }

  if (state.githubUrlModal) {
    html += renderGithubUrlModal();
  }

  if (state.conflictModal) {
    const cm = state.conflictModal;
    html += `
      <div class="modal-backdrop" data-action="close-modal">
        <div class="modal-box" data-stop-modal="1">
          <div class="modal-header">
            <div class="modal-title-wrap">
              <span style="color:var(--m-warn)">${icon('alertCircle', 16)}</span>
              <span>${escapeHtml(t('检测到本地同名插件冲突', 'Local Plugin Name Collision Detected'))}</span>
            </div>
            <button type="button" class="icon-btn is-square" data-action="close-modal">${icon('close', 14)}</button>
          </div>
          <div class="modal-body">
            <p style="margin:0">${escapeHtml(t(`本地已存在来自其他来源的插件 "${cm.conflict.dir}" (${cm.conflict.scope})。Antigravity 对同名插件会忽略后者，请选择安装方式：`, `A local plugin "${cm.conflict.dir}" (${cm.conflict.scope}) already claims this identifier. Choose how to proceed:`))}</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-sm" data-action="close-modal">${escapeHtml(t('取消', 'Cancel'))}</button>
            ${
              cm.choices.includes('replace')
                ? `<button type="button" class="btn btn-sm" data-action="resolve-conflict" data-strategy="replace"${lockAttr}>${escapeHtml(t('覆盖替换本地同名插件', 'Replace Existing'))}</button>`
                : ''
            }
            <button type="button" class="btn btn-primary btn-sm" data-action="resolve-conflict" data-strategy="isolate"${lockAttr}>
              ${escapeHtml(t(`隔离安装为 ${cm.scopedFallbackName}`, `Install Isolated as ${cm.scopedFallbackName}`))}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.escalationModal) {
    const em = state.escalationModal;
    const isBatch = em.mode === 'batch' && em.items.length > 1;
    html += `
      <div class="modal-backdrop" data-action="close-modal">
        <div class="modal-box" data-stop-modal="1">
          <div class="modal-header">
            <div class="modal-title-wrap">
              <span style="color:var(--m-warn)">${icon('shieldAlert', 16)}</span>
              <span>${escapeHtml(isBatch ? t(`以下 ${em.items.length} 个插件更新包含新增能力`, `${em.items.length} Updates Add New Capabilities`) : t('版本更新包含新增能力声明', 'Update Adds New Capabilities'))}</span>
            </div>
            <button type="button" class="icon-btn is-square" data-action="close-modal">${icon('close', 14)}</button>
          </div>
          <div class="modal-body">
            <p class="muted" style="margin:0">${escapeHtml(t('确认授权后将立即继续安装并更新本地能力凭证：', 'Confirm to proceed with installation and record the newly granted capabilities:'))}</p>
            ${em.items
              .map((item) => {
                const isCommitEscalation = Boolean(item.updateKind === 'commit' && item.latestCommitSha);
                const versionDeltaText = isCommitEscalation
                  ? `${formatV(item.installedVersion)} (${item.installedCommitSha || 'HEAD'} → ${item.latestCommitSha})`
                  : `${formatV(item.installedVersion)} → ${formatV(item.targetVersion)}`;
                return `
                <div class="escalation-item">
                  <div class="escalation-item-head">
                    <span>${escapeHtml(item.displayName)}</span>
                    <span class="version-delta">${escapeHtml(versionDeltaText)}</span>
                  </div>
                  ${item.escalation?.addedBadges?.length ? `<div class="badge-row">${renderBadgesHtml({ badges: item.escalation.addedBadges })}</div>` : ''}
                  ${
                    item.escalation?.addedRemoteDomains?.length
                      ? `<div class="muted" style="font-size:11.2px">${escapeHtml(t('新增远程 MCP 域名', 'New Remote MCP Domains'))}: <span class="mono">${escapeHtml(item.escalation.addedRemoteDomains.join(', '))}</span></div>`
                      : ''
                  }
                  ${
                    item.escalation?.addedHookEvents?.length
                      ? `<div class="muted" style="font-size:11.2px">${escapeHtml(t('新增生命周期钩子', 'New Lifecycle Hooks'))}: <span class="mono">${escapeHtml(item.escalation.addedHookEvents.join(', '))}</span></div>`
                      : ''
                  }
                </div>
              `;
              })
              .join('')}
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-sm" data-action="close-modal">${escapeHtml(t('暂不更新', 'Cancel'))}</button>
            <button type="button" class="btn btn-primary btn-sm" data-action="confirm-escalation"${lockAttr}>
              ${icon('check', 12)} ${escapeHtml(isBatch ? t('全部确认并继续更新', 'Confirm & Update All') : t('确认并立即更新', 'Confirm & Update'))}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.reconnecting) {
    const rc = state.reconnecting;
    html += `
      <div class="modal-backdrop">
        <div class="modal-box reconnect-card">
          <div class="reconnect-orb">${icon('refresh', 22, rc.timedOut ? '' : 'spin')}</div>
          <div style="font-weight:700;font-size:14.5px">${escapeHtml(
            rc.timedOut
              ? t('等待服务恢复超时', 'Reconnect timed out')
              : t('正在重启 AGY Market 服务…', 'Restarting AGY Market…'),
          )}</div>
          <div class="muted" style="font-size:12px;line-height:1.5">${escapeHtml(
            rc.timedOut
              ? t('新版本文件已同步，你可以手动重试连接或刷新面板。', 'Files were synced. Retry health check or reload this pane.')
              : t(
                  `正在应用${rc.targetVersion ? ` ${formatV(rc.targetVersion)}` : '新版本'}并轮询 /healthz（第 ${rc.attempts} 次探测）…`,
                  `Applying${rc.targetVersion ? ` ${formatV(rc.targetVersion)}` : ' update'} and polling /healthz (attempt ${rc.attempts})…`,
                ),
          )}</div>
          ${!rc.timedOut ? `<div class="progress-track"><div class="progress-fill"></div></div>` : ''}
          ${
            rc.timedOut
              ? `<div style="display:flex;gap:8px;margin-top:4px">
                  <button type="button" class="btn btn-primary btn-sm" data-action="retry-reconnect">${icon('refresh', 12)} ${escapeHtml(t('重试连接', 'Retry'))}</button>
                  <button type="button" class="btn btn-sm" data-action="reload-page">${escapeHtml(t('刷新面板', 'Reload Pane'))}</button>
                </div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  return html;
}

// ==========================================================================
// Main Render Loop (Preserves Focus & Scroll Offsets)
// ==========================================================================

function getMainScroller(root) {
  const content = root.querySelector('.market-content');
  return content && window.getComputedStyle?.(content)?.overflowY === 'auto'
    ? content : root.querySelector('.main-scroll');
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  const focusId = document.activeElement?.id || '';
  const selStart = document.activeElement?.selectionStart ?? null;
  const selEnd = document.activeElement?.selectionEnd ?? null;
  const selDir = document.activeElement?.selectionDirection ?? null;
  const prevMainScrollEl = getMainScroller(root);
  const prevMainScroll = state.activeTab === lastRenderedTab ? prevMainScrollEl?.scrollTop ?? 0 : 0;
  const prevMainScrollLeft = state.activeTab === lastRenderedTab ? prevMainScrollEl?.scrollLeft ?? 0 : 0;
  const drawerKey = state.detailPlugin ? JSON.stringify([state.detailPlugin.id, state.detailPlugin._localSelection, state.detailTab]) : '';
  const prevDrawerScroll = drawerKey === lastDrawerKey ? root.querySelector('#market-drawer-body')?.scrollTop ?? 0 : 0;
  lastDrawerKey = drawerKey;

  const catalogCount = state.serverState?.catalog?.plugins?.length || 0;
  const favCount = resolveFavoriteEntries().length;
  const installedCount = state.serverState?.installed?.length || 0;
  const updatesCount = getEffectiveUpdateItems().length;
  const conflictSummary = getConflictsSummary();
  const curLocale = getLocale();
  const channelLabel = state.serverState?.catalog?.channelUsed || '';
  const clientVer = state.serverState?.plugin?.version || PLUGIN_VERSION;
  const showSelfOffer = isSelfBannerVisible();
  const hasDismissedSelfUpdate = Boolean(
    state.updates.selfUpdate &&
      !showSelfOffer &&
      (() => {
        const selfLoc = getGlobalInstalledByDirMap().get('agy-market') || null;
        const fromV = stripV(selfLoc?.version || state.serverState?.plugin?.version || state.updates.selfUpdate.installedVersion || '');
        const toV = stripV(state.updates.selfUpdate.latestVersion || '');
        return Boolean(fromV && toV && fromV !== '?' && toV !== '?' && isNewerVersion(toV, fromV));
      })(),
  );
  const showInstalledDot = showSelfOffer && updatesCount === 0;

  const conflictBadgeHtml =
    conflictSummary.total > 0
      ? `<span class="nav-conflict-badge ${conflictSummary.critical > 0 ? 'is-critical' : 'is-warn'}" title="${escapeHtml(t(`发现 ${conflictSummary.total} 项冲突或建议`, `${conflictSummary.total} conflict(s) detected`))}">${conflictSummary.total}</span>`
      : `<span class="nav-conflict-badge is-healthy" title="${escapeHtml(t('无冲突', '0 conflicts'))}">✓</span>`;

  let viewHtml = '';
  if (state.activeTab === 'discover') viewHtml = renderDiscoverView();
  else if (state.activeTab === 'favorites') viewHtml = renderFavoritesView();
  else if (state.activeTab === 'installed') viewHtml = renderInstalledView();
  else if (state.activeTab === 'conflicts') viewHtml = renderConflictsView();
  else viewHtml = renderSourcesView();

  root.innerHTML = `
    <div class="market-shell" data-stuck="${state.scrolledStuck ? 'true' : 'false'}">
      <header class="app-header">
        <div class="brand-group">
          <div class="brand-mark">${BRAND_LOGO_SVG}</div>
          <div class="brand-copy">
            <span class="brand-title">AGY Market</span>
            <span class="brand-meta-pill">
              <span class="status-dot ${state.updates.rateLimited ? 'is-warn' : state.updates.loading ? 'is-pulse' : ''}"></span>
              <span>${escapeHtml(formatV(clientVer))}</span>
            </span>
            <button type="button" class="lang-pill-btn" data-action="toggle-locale" aria-label="${escapeHtml(t('切换界面语言与中文文档', 'Switch Language'))}">${curLocale === 'en' ? '中' : 'EN'}</button>
            <button type="button" class="refresh-pill-btn" data-action="refresh"${isUpdateActionLocked() ? ' disabled aria-disabled="true"' : ''} aria-label="${escapeHtml(t('刷新', 'Refresh'))}">
              ${icon('refresh', 12, state.loading || state.updates.loading ? 'spin' : '')}
            </button>
            ${
              hasDismissedSelfUpdate
                ? `<button type="button" class="lang-pill-btn has-alert" data-action="restore-self-banner" title="${escapeHtml(t('AGY Market 有新版本可用', 'AGY Market update available'))}">${icon('sparkle', 11)} <span>${escapeHtml(formatV(state.updates.selfUpdate.latestVersion))}</span></button>`
                : ''
            }
          </div>
        </div>

        <div class="header-nav-wrap" id="header-nav-wrap">
          <button type="button" class="nav-scroll-btn is-prev" data-action="scroll-nav" data-dir="-1" aria-label="${escapeHtml(t('向左滑动导航栏', 'Scroll navigation left'))}">${icon('chevronLeft', 14)}</button>
          <nav class="segmented-nav" id="header-nav-strip" role="tablist" aria-label="${escapeHtml(t('主导航与快捷入口', 'Main navigation and actions'))}">
            <button type="button" class="nav-pill ${state.activeTab === 'discover' ? 'active' : ''}" data-action="tab" data-tab="discover" role="tab" aria-selected="${state.activeTab === 'discover'}">
              ${icon('compass', 13)}
              <span>${escapeHtml(t('探索', 'Discover'))}</span>
              <span class="nav-count">${catalogCount}</span>
            </button>
            <button type="button" class="nav-pill ${state.activeTab === 'favorites' ? 'active' : ''}" data-action="tab" data-tab="favorites" role="tab" aria-selected="${state.activeTab === 'favorites'}">
              ${icon(favCount > 0 ? 'starFilled' : 'star', 13, favCount > 0 ? 'fav-nav-ico' : '')}
              <span>${escapeHtml(t('收藏', 'Favorites'))}</span>
              <span class="nav-count ${favCount > 0 ? 'is-fav' : ''}">${favCount}</span>
            </button>
            <button type="button" class="nav-pill ${state.activeTab === 'installed' ? 'active' : ''}" data-action="tab" data-tab="installed" role="tab" aria-selected="${state.activeTab === 'installed'}">
              ${icon('package', 13)}
              <span>${escapeHtml(t('已安装', 'Installed'))}</span>
              <span class="nav-count">${installedCount}</span>
              ${updatesCount > 0 ? `<span class="nav-update-badge" title="${escapeHtml(t(`${updatesCount} 个可用更新`, `${updatesCount} updates available`))}">↑${updatesCount}</span>` : ''}
              ${showInstalledDot ? '<span class="tab-red-dot" aria-hidden="true"></span>' : ''}
            </button>
            <button type="button" class="nav-pill ${state.activeTab === 'conflicts' ? 'active' : ''}" data-action="tab" data-tab="conflicts" role="tab" aria-selected="${state.activeTab === 'conflicts'}">
              ${icon(conflictSummary.total > 0 ? 'shieldAlert' : 'shieldCheck', 13)}
              <span>${escapeHtml(t('冲突与诊断', 'Conflicts'))}</span>
              ${conflictBadgeHtml}
            </button>
            <button type="button" class="nav-pill ${state.activeTab === 'sources' ? 'active' : ''}" data-action="tab" data-tab="sources" role="tab" aria-selected="${state.activeTab === 'sources'}">
              ${icon('sliders', 13)}
              <span>${escapeHtml(t('源与设置', 'Sources'))}</span>
            </button>
            <span class="nav-rail-sep" aria-hidden="true"></span>
            <button
              type="button"
              class="nav-pill nav-pill-action ${state.githubUrlModal?.open ? 'active' : ''}"
              data-action="open-github-url-modal"
              aria-label="${escapeHtml(t('链接添加', 'Add URL'))}"
              title="${escapeHtml(t('粘贴任意 GitHub 插件仓库链接进行预检与安装', 'Inspect and install a plugin from any GitHub URL'))}"
            >
              ${icon('link', 12)}
              <span>${escapeHtml(t('链接添加', 'Add URL'))}</span>
            </button>
            <a
              class="nav-pill nav-pill-action"
              aria-label="${escapeHtml(t('投稿收录', 'Submit'))}"
              href="${escapeHtml(SUBMIT_PLUGIN_GUIDE_URL)}"
              target="_blank"
              rel="noopener noreferrer"
              title="${escapeHtml(t('查看社区插件投稿与自动收录指南', 'Read the plugin submission & auto-listing guide'))}"
            >
              ${icon('plus', 12)}
              <span>${escapeHtml(t('投稿收录', 'Submit'))}</span>
            </a>
          </nav>
          <button type="button" class="nav-scroll-btn is-next" data-action="scroll-nav" data-dir="1" aria-label="${escapeHtml(t('向右滑动导航栏', 'Scroll navigation right'))}">${icon('chevronRight', 14)}</button>
        </div>
      </header>

      <div class="market-content">
      ${renderErrorAlertBanner()}
      ${renderSelfUpdateBanner()}
      ${renderRestartBanner()}
      ${renderNominationBanner()}

      ${viewHtml}
      </div>

      ${renderModals()}
    </div>
  `;

  lastRenderedTab = state.activeTab;
  bindDomEvents(root);
  setupLoadMoreObserver();
  setupHeaderNavScrollControls();
  setupDiscoverChipStripControls();
  renderToast();

  if (state.activeTab === 'sources') {
    for (const [id, value] of sourceDraft) {
      const field = document.getElementById(id);
      if (field) field.value = value;
    }
  }
  const mainScrollEl = getMainScroller(root);
  if (mainScrollEl) {
    if (prevMainScroll > 0) mainScrollEl.scrollTop = prevMainScroll;
    if (prevMainScrollLeft > 0) mainScrollEl.scrollLeft = prevMainScrollLeft;
    if (typeof mainScrollEl.addEventListener === 'function') {
      mainScrollEl.addEventListener(
        'scroll',
        () => {
          const stuck = mainScrollEl.scrollTop > 4;
          if (stuck !== state.scrolledStuck) {
            state.scrolledStuck = stuck;
            const shell = root.querySelector('.market-shell');
            if (shell) shell.setAttribute('data-stuck', stuck ? 'true' : 'false');
          }
        },
        { passive: true },
      );
    }
  }
  const drawerScrollEl = root.querySelector('#market-drawer-body');
  if (drawerScrollEl && prevDrawerScroll > 0) drawerScrollEl.scrollTop = prevDrawerScroll;

  if (state.focusGithubUrlInput) {
    state.focusGithubUrlInput = false;
    const urlEl = document.getElementById('github-url-input');
    if (urlEl) {
      try {
        urlEl.focus({ preventScroll: true });
      } catch {
        urlEl.focus();
      }
      if (urlEl.value && typeof urlEl.select === 'function') {
        try {
          urlEl.select();
        } catch {
          /* ignore */
        }
      }
    }
  } else if (state.focusTokenField) {
    state.focusTokenField = false;
    const tokEl = document.getElementById('github-token-input');
    if (tokEl) {
      try {
        tokEl.focus({ preventScroll: true });
      } catch {
        tokEl.focus();
      }
    }
  } else if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
      if (selStart !== null && typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(selStart, selEnd, selDir || 'none');
        } catch {
          /* ignore */
        }
      }
    }
  }
}

// ==========================================================================
// Event Binding & Pointer-Tracking Spotlight
// ==========================================================================

function cancelSearchDebounce() {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = null;
  }
}

function debouncedRender(ms = 150) {
  cancelSearchDebounce();
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    render();
  }, ms);
}

function handleActionClick(el, e, root) {
  const action = el.getAttribute('data-action');

  if (action === 'tab') {
    cancelSearchDebounce();
    const nextTab = el.getAttribute('data-tab') || 'discover';
    const changed = nextTab !== state.activeTab;
    state.activeTab = nextTab;
    if (changed) {
      state.scrolledStuck = false;
      clearBatchResultsAutoCloseTimer();
      if (state.batchResultsAutoClose?.active) {
        state.batchResultsAutoClose = { ...state.batchResultsAutoClose, active: false, paused: true };
      }
    }
    render();
    if (nextTab === 'installed' && Date.now() - lastForcedUpdatesAt > 10_000 && !isUpdateActionLocked()) {
      void checkUpdates(true, { silent: true });
    } else if (nextTab === 'conflicts' && !state.conflicts.loading) {
      void loadConflicts({ silent: true });
    }
  } else if (action === 'toggle-hero-plugins') {
    state.heroPluginsExpanded = !state.heroPluginsExpanded;
    render();
  } else if (action === 'toggle-favs-shelf') {
    state.favoritesShelfCollapsed = !state.favoritesShelfCollapsed;
    writeStorage(FAVS_SHELF_COLLAPSED_KEY, state.favoritesShelfCollapsed ? '1' : '0');
    render();
  } else if (action === 'toggle-favorite') {
    e.stopPropagation();
    const key = el.getAttribute('data-fav-key') || '';
    const name = el.getAttribute('data-fav-name') || '';
    if (key) void toggleFavorite(key, name);
  } else if (action === 'clear-favorites-search') {
    cancelSearchDebounce();
    state.favoritesSearch = '';
    render();
  } else if (action === 'installed-filter') {
    cancelSearchDebounce();
    state.installedFilter = el.getAttribute('data-filter') || 'all';
    render();
  } else if (action === 'clear-installed-search') {
    cancelSearchDebounce();
    state.installedSearch = '';
    render();
  } else if (action === 'reset-installed-filters') {
    cancelSearchDebounce();
    state.installedSearch = '';
    state.installedFilter = 'all';
    render();
  } else if (action === 'category') {
    e.stopPropagation();
    cancelSearchDebounce();
    const nextCategory = el.getAttribute('data-category') || 'all';
    if (nextCategory !== state.category) {
      state.visibleLimit = DISCOVER_PAGE_SIZE;
      if (nextCategory !== 'ui-themes') {
        state.themeSubFilter = 'all';
      }
    }
    state.category = nextCategory;
    if (state.activeTab !== 'discover') {
      state.activeTab = 'discover';
    }
    render();
  } else if (action === 'theme-subfilter') {
    e.stopPropagation();
    cancelSearchDebounce();
    const nextSub = el.getAttribute('data-subfilter') || 'all';
    state.themeSubFilter = ['all', 'native-theme', 'wallpapers'].includes(nextSub) ? nextSub : 'all';
    state.visibleLimit = DISCOVER_PAGE_SIZE;
    render();
  } else if (action === 'clear-search') {
    cancelSearchDebounce();
    state.search = '';
    state.visibleLimit = DISCOVER_PAGE_SIZE;
    render();
  } else if (action === 'reset-filters') {
    cancelSearchDebounce();
    state.search = '';
    state.category = 'all';
    state.themeSubFilter = 'all';
    state.visibleLimit = DISCOVER_PAGE_SIZE;
    render();
  } else if (action === 'load-more') {
    loadMorePlugins();
  } else if (action === 'refresh') {
    if (isUpdateActionLocked()) return;
    void (async () => {
      const [reconcileRes] = await Promise.all([
        apiFetch('/api/reconcile-disabled', { method: 'POST', body: {} }).catch(() => null),
        loadState(true),
        checkUpdates(true, { silent: false }),
        state.activeTab === 'conflicts' || state.conflicts.loaded ? loadConflicts({ silent: true }) : Promise.resolve(),
      ]);
      const nextUiStamp = reconcileRes?.uiStamp || state.serverState?.plugin?.uiStamp || '';
      if (state.initialUiStamp && nextUiStamp && nextUiStamp !== state.initialUiStamp) {
        window.location.reload();
        return;
      }
      if (reconcileRes?.liveCleanedPlugins?.length > 0) {
        showToast(
          t(
            `已刷新并自动关闭已禁用插件效果：${reconcileRes.liveCleanedPlugins.join('、')}`,
            `Refreshed & auto-closed disabled plugin effects: ${reconcileRes.liveCleanedPlugins.join(', ')}`,
          ),
          { tone: 'ok' },
        );
      }
    })();
  } else if (action === 'scroll-nav') {
    e.stopPropagation();
    const strip = document.getElementById?.('header-nav-strip');
    if (!strip) return;
    const dir = Number(el.getAttribute('data-dir') || 1) < 0 ? -1 : 1;
    const step = Math.max(160, Math.round((strip.clientWidth || 260) * 0.65));
    const curLeft = strip.scrollLeft || 0;
    const maxScroll = Math.max(0, (strip.scrollWidth || 0) - (strip.clientWidth || 0));
    const targetLeft = Math.max(0, Math.min(maxScroll, Math.round(curLeft + dir * step)));
    const delta = targetLeft - curLeft || dir * step;
    state.headerNavScrollLeft = targetLeft;
    if (typeof strip.scrollBy === 'function') {
      strip.scrollBy({ left: delta, behavior: 'smooth' });
    } else {
      strip.scrollLeft = targetLeft;
    }
    syncHeaderNavOverflow();
  } else if (action === 'scroll-chips') {
    e.stopPropagation();
    const strip = document.getElementById?.('discover-chip-strip');
    if (!strip) return;
    const dir = Number(el.getAttribute('data-dir') || 1) < 0 ? -1 : 1;
    const step = Math.max(180, Math.round((strip.clientWidth || 280) * 0.65));
    const curLeft = strip.scrollLeft || 0;
    const maxScroll = Math.max(0, (strip.scrollWidth || 0) - (strip.clientWidth || 0));
    const targetLeft = Math.max(0, Math.min(maxScroll, Math.round(curLeft + dir * step)));
    const delta = targetLeft - curLeft || dir * step;
    state.chipStripScrollLeft = targetLeft;
    if (typeof strip.scrollBy === 'function') {
      strip.scrollBy({ left: delta, behavior: 'smooth' });
    } else {
      strip.scrollLeft = targetLeft;
    }
    syncChipStripOverflow();
  } else if (action === 'refresh-conflicts') {
    void loadConflicts({ silent: false });
  } else if (action === 'fix-conflict') {
    e.stopPropagation();
    const type = el.getAttribute('data-fix-type') || '';
    const targetDir = el.getAttribute('data-target-dir') || '';
    const suggestedDir = el.getAttribute('data-suggested-dir') || '';
    if (type && targetDir) {
      void triggerFixConflict({ type, targetDir, suggestedDir });
    }
  } else if (action === 'ignore-conflict') {
    e.stopPropagation();
    const conflictId = el.getAttribute('data-conflict-id') || '';
    if (conflictId) {
      void triggerIgnoreConflict(conflictId, true);
    }
  } else if (action === 'unignore-conflict') {
    e.stopPropagation();
    const conflictId = el.getAttribute('data-conflict-id') || '';
    if (conflictId) {
      void triggerIgnoreConflict(conflictId, false);
    }
  } else if (action === 'toggle-plugin') {
    e.stopPropagation();
    const dir = el.getAttribute('data-dir') || '';
    const nextEnabled = el.getAttribute('data-next-enabled') === '1';
    if (dir && !el.disabled) {
      void triggerTogglePlugin(dir, nextEnabled);
    }
  } else if (action === 'open-pane') {
    e.stopPropagation();
    const dir = el.getAttribute('data-dir') || '';
    const folder = el.getAttribute('data-folder') || '';
    const viewPath = el.getAttribute('data-path') || '/';
    const title = el.getAttribute('data-title') || dir;
    const uri = el.getAttribute('data-uri') || '';
    if (dir) {
      void openSiblingSidecarPane({ dir, folder, viewPath, title, uri });
    }
  } else if (action === 'open-uri-pane') {
    e.stopPropagation();
    const uri = el.getAttribute('data-uri') || '';
    const label = el.getAttribute('data-label') || uri;
    const m = /^sidecar:\/\/([^/?#]+)\/([^/?#]+)((?:[/?#].*)?)$/i.exec(uri);
    if (m) {
      const normPath = normalizeSidecarViewPath(m[3] || '/');
      void openSiblingSidecarPane({
        dir: m[1],
        folder: m[2],
        viewPath: normPath,
        title: label,
        uri: buildSidecarPaneUri(m[1], m[2], normPath),
      });
    }
  } else if (action === 'prompt-uninstall' || action === 'prompt-remove-files') {
    e.stopPropagation();
    if (isUpdateActionLocked()) return;
    const dir = el.getAttribute('data-dir') || '';
    const displayName = el.getAttribute('data-name') || dir;
    const version = el.getAttribute('data-version') || '';
    const favKey = el.getAttribute('data-fav-key') || '';
    if (dir && dir !== 'agy-market') {
      const local = getGlobalInstalledByDirMap().get(dir);
      if (!local) return;
      state.removeConfirmModal = {
        dir,
        expectedInstall: { parked: Boolean(local.parkedByMarket), name: local.name, id: local.receipt?.id || '',
          repositoryUrl: local.repositoryUrl || '', key: local.uninstallKey },
        displayName: local.displayName || local.name || displayName,
        version: local.version || version,
        isFavorited: isPluginDirFavorited(dir, favKey),
        removeFavorite: false,
      };
      render();
    }
  } else if (action === 'confirm-uninstall' || action === 'confirm-remove-files') {
    if (isUpdateActionLocked()) return;
    const dir = el.getAttribute('data-dir') || state.removeConfirmModal?.dir || '';
    const removeFavorite = Boolean(state.removeConfirmModal?.removeFavorite);
    const displayName = state.removeConfirmModal?.displayName || dir;
    if (dir) void triggerUninstallPlugin(dir, { removeFavorite, displayName });
  } else if (action === 'dismiss-restart-banner') {
    state.restartBanner = null;
    render();
  } else if (action === 'dismiss-nomination-banner') {
    state.nominationBanner = null;
    render();
  } else if (action === 'dismiss-error-banner') {
    state.errorBanner = null;
    render();
  } else if (action === 'retry-error-banner') {
    if (isUpdateActionLocked()) return;
    const retry = state.errorBanner?.retryAction;
    state.errorBanner = null;
    render();
    if (retry?.type === 'install' && retry.plugin) {
      void triggerInstall(retry.plugin, retry.opts || {});
    } else if (retry?.type === 'update-plugin-direct' || retry?.type === 'update-local-github') {
      void triggerDirectPluginUpdate({
        id: retry.id || '',
        dir: retry.dir || '',
        displayName: retry.displayName || '',
        source: retry.source || '',
        updateChannel: retry.updateChannel || '',
        targetRef: retry.targetRef || '',
        updateKind: retry.updateKind || '',
        trackBranch: retry.trackBranch || '',
        repositoryUrl: retry.repositoryUrl || '',
        preferUpstream: Boolean(retry.preferUpstream),
        forceResync: Boolean(retry.forceResync),
        confirmEscalation: false,
      });
    } else if (retry?.type === 'update-all') {
      void triggerUpdateAll(retry.ids || null, { confirmEscalation: false });
    } else if (retry?.type === 'self-update') {
      void triggerSelfUpdate({
        confirmEscalation: false,
        updateChannel: retry.updateChannel || '',
        targetVersion: retry.targetVersion || '',
        targetRef: retry.targetRef || '',
      });
    }
  } else if (action === 'retry-readme') {
    void fetchDetailReadme(state.detailPlugin);
  } else if (action === 'retry-catalog') {
    void loadState(true);
  } else if (action === 'check-updates') {
    if (isUpdateActionLocked()) return;
    void checkUpdates(true, { silent: false });
  } else if (action === 'toggle-locale') {
    const nextLocale = getLocale() === 'en' ? 'zh' : 'en';
    void updatePrefs({ locale: nextLocale }, nextLocale === 'en' ? 'Switched to English' : '已切换为简体中文');
  } else if (action === 'close-modal') {
    if (state.removeConfirmModal) {
      if (state.removingDir) return;
      state.removeConfirmModal = null;
    } else if (state.escalationModal) {
      state.escalationModal = null;
    } else if (state.conflictModal) {
      state.conflictModal = null;
    } else if (state.githubUrlModal) {
      if (state.githubUrlModal.phase === 'inspecting' || state.githubUrlModal.phase === 'installing') {
        return;
      }
      state.githubUrlModal = null;
    } else if (state.selfChangelogModal) {
      state.selfChangelogModal = false;
    } else {
      state.detailPlugin = null;
    }
    render();
  } else if (action === 'inspect-favorite') {
    const key = el.getAttribute('data-key');
    const entry = resolveFavoriteEntries().find(item => item.key === key && item.kind === 'saved');
    if (entry?.source.repositoryUrl) {
      const { repositoryUrl, pluginRoot, trackBranch } = entry.source;
      const branchPath = trackBranch ? '/tree/' + trackBranch.split('/').map(encodeURIComponent).join('/') : '';
      void triggerGithubUrlInspect({ url: repositoryUrl + branchPath, pluginRoot });
    }
  } else if (action === 'open-github-url-modal') {
    e.stopPropagation();
    const prefill = el.getAttribute('data-prefill-url') || '';
    openGithubUrlModal(prefill);
  } else if (action === 'inspect-github-url') {
    if (state.githubUrlModal) {
      const inputVal = root?.querySelector?.('#github-url-input')?.value ?? state.githubUrlModal.url;
      void triggerGithubUrlInspect({ url: inputVal });
    }
  } else if (action === 'select-github-subpath') {
    if (state.githubUrlModal) {
      const pluginRoot = el.getAttribute('data-plugin-root') || '.';
      void triggerGithubUrlInspect({
        url: state.githubUrlModal.url,
        inspectToken: state.githubUrlModal.inspectToken,
        pluginRoot,
      });
    }
  } else if (action === 'back-github-subpaths') {
    if (state.githubUrlModal && Array.isArray(state.githubUrlModal.subpathCandidates)) {
      state.githubUrlModal.phase = 'subpaths';
      state.githubUrlModal.error = '';
      render();
    }
  } else if (action === 'select-github-install-mode') {
    if (state.githubUrlModal && state.githubUrlModal.phase === 'preview') {
      const mode = el.getAttribute('data-mode') || 'native';
      state.githubUrlModal.installMode = mode;
      state.githubUrlModal.error = '';
      render();
    }
  } else if (action === 'install-github-url') {
    if (isUpdateActionLocked()) return;
    void triggerGithubUrlInstall();
  } else if (action === 'reset-github-url-modal') {
    if (state.githubUrlModal) {
      githubInspectSeq += 1;
      state.githubUrlModal = {
        phase: 'input',
        url: state.githubUrlModal.url || '',
        inspectToken: '',
        selectedPluginRoot: '.',
        installMode: 'native',
        confirmEscalation: false,
        inspectResult: null,
        subpathCandidates: null,
        error: '',
      };
      state.focusGithubUrlInput = true;
      render();
    }
  } else if (action === 'update-plugin-direct' || action === 'update-local-github') {
    e.stopPropagation();
    if (isUpdateActionLocked()) return;
    const id = el.getAttribute('data-id') || '';
    const dir = el.getAttribute('data-dir') || '';
    const displayName = el.getAttribute('data-name') || dir || id;
    const source = el.getAttribute('data-source') || '';
    const updateChannel = el.getAttribute('data-update-channel') || '';
    const targetRef = el.getAttribute('data-target-ref') || '';
    const updateKind = el.getAttribute('data-update-kind') || '';
    const trackBranch = el.getAttribute('data-track-branch') || '';
    const repositoryUrl = el.getAttribute('data-repo-url') || '';
    const forceResync = el.getAttribute('data-force-resync') === '1';
    if (id || dir) {
      void triggerDirectPluginUpdate({
        id,
        dir,
        displayName,
        source,
        updateChannel,
        targetRef,
        updateKind,
        trackBranch,
        repositoryUrl,
        forceResync,
        confirmEscalation: false,
      });
    }
  } else if (action === 'sync-installed-plugin') {
    e.stopPropagation();
    if (isUpdateActionLocked()) return;
    const dir = el.getAttribute('data-dir') || '';
    const id = el.getAttribute('data-id') || '';
    const displayName = el.getAttribute('data-name') || dir || id;
    if (dir || id) {
      void triggerSyncInstalledPlugin({ dir, id, displayName });
    }
  } else if (action === 'detail') {
    e.stopPropagation();
    const id = el.getAttribute('data-id');
    const initialTab = el.getAttribute('data-detail-tab') || 'overview';
    const p = (state.serverState?.catalog?.plugins || []).find((x) => x.id === id);
    if (p) void openPluginDetail(p, initialTab);
  } else if (action === 'detail-local') {
    e.stopPropagation();
    const dir = el.getAttribute('data-dir');
    const initialTab = el.getAttribute('data-detail-tab') || 'overview';
    const loc = findSelectedLocal({ dir, scope: el.getAttribute('data-scope'), path: el.getAttribute('data-path') });
    if (loc) {
      const { byId: catById, byDir: catByDir } = getCatalogMaps();
      const catEntry = catalogEntryForInstalled(loc, catById, catByDir);
      void openPluginDetail(buildLocalDetailModel(loc, catEntry), initialTab);
    }
  } else if (action === 'detail-tab') {
    const tab = el.getAttribute('data-tab') || 'overview';
    state.detailTab = tab;
    render();
    if (tab === 'discuss' && state.detailPlugin) {
      void loadPluginDiscussions(state.detailPlugin.id, false);
    }
  } else if (action === 'refresh-discussions') {
    const id = el.getAttribute('data-id');
    if (id) void loadPluginDiscussions(id, true);
  } else if (action === 'install') {
    e.stopPropagation();
    if (isUpdateActionLocked()) return;
    const id = el.getAttribute('data-id');
    const dir = el.getAttribute('data-dir') || '';
    const forceResync = el.getAttribute('data-force-resync') === '1';
    const p = (state.serverState?.catalog?.plugins || []).find((x) => x.id === id) || state.detailPlugin;
    if (p) void triggerInstall(p, { ...(dir ? { dir } : {}), ...(forceResync ? { forceResync: true } : {}) });
  } else if (action === 'update-all') {
    e.stopPropagation();
    if (isUpdateActionLocked()) return;
    void triggerUpdateAll(null, { confirmEscalation: false });
  } else if (action === 'retry-batch-one') {
    if (isUpdateActionLocked()) return;
    const id = el.getAttribute('data-id');
    if (id) void triggerUpdateAll([id], { confirmEscalation: false });
  } else if (action === 'clear-batch-results') {
    dismissBatchResults();
    render();
  } else if (action === 'self-update') {
    e.stopPropagation();
    if (isUpdateActionLocked()) return;
    const updateChannel = el.getAttribute('data-update-channel') || '';
    const targetVersion = el.getAttribute('data-target-version') || '';
    const targetRef = el.getAttribute('data-target-ref') || '';
    void triggerSelfUpdate({
      confirmEscalation: false,
      updateChannel,
      targetVersion,
      targetRef,
    });
  } else if (action === 'open-self-changelog') {
    state.selfChangelogModal = true;
    render();
  } else if (action === 'dismiss-self-banner') {
    const ver = state.updates.selfUpdate?.latestVersion || '__dismissed__';
    state.dismissedSelfVersion = ver;
    writeStorage(SELF_OFFER_DISMISSED_KEY, ver);
    render();
  } else if (action === 'restore-self-banner') {
    state.dismissedSelfVersion = '';
    writeStorage(SELF_OFFER_DISMISSED_KEY, '');
    render();
  } else if (action === 'resolve-conflict' && state.conflictModal) {
    if (isUpdateActionLocked()) return;
    const strategy = el.getAttribute('data-strategy') || 'isolate';
    const pending = state.conflictModal;
    state.conflictModal = null;
    void triggerInstall(pending.plugin, { ...pending.opts, conflictStrategy: strategy });
  } else if (action === 'confirm-escalation' && state.escalationModal) {
    if (isUpdateActionLocked()) return;
    const em = state.escalationModal;
    state.escalationModal = null;
    if (em.mode === 'single' && em.items[0]?.plugin) {
      const item = em.items[0];
      void triggerInstall(item.plugin, {
        confirmEscalation: true,
        approvalKey: item.escalation?.approvalKey,
        conflictStrategy: item.conflictStrategy,
        replacementKey: item.replacementKey,
        ...(item.dir ? { dir: item.dir } : {}),
        ...(item.forceResync ? { forceResync: true } : {}),
      });
    } else if ((em.mode === 'direct-update' || em.mode === 'local-github') && em.items[0]) {
      const item = em.items[0];
      void triggerDirectPluginUpdate({
        id: item.id || '',
        dir: item.dir || '',
        displayName: item.displayName || '',
        source: item.source || '',
        updateChannel: item.updateChannel || '',
        targetRef: item.targetRef || '',
        updateKind: item.updateKind || '',
        trackBranch: item.trackBranch || '',
        repositoryUrl: item.repositoryUrl || '',
        preferUpstream: Boolean(item.preferUpstream),
        forceResync: Boolean(item.forceResync),
        confirmEscalation: true,
        approvalKey: item.escalation?.approvalKey,
      });
    } else if (em.mode === 'self') {
      const item = em.items[0] || {};
      void triggerSelfUpdate({
        confirmEscalation: true,
        approvalKey: item.escalation?.approvalKey,
        updateChannel: item.updateChannel || '',
        targetVersion: item.targetVersion && item.targetVersion !== '?' ? item.targetVersion : '',
        targetRef: item.targetRef || '',
      });
    } else {
      const escalatedIds = em.items.map((x) => x.dir || x.id).filter(Boolean);
      const approvalKeys = Object.fromEntries(em.items.map(x => [x.dir || x.id, x.escalation?.approvalKey]));
      void triggerUpdateAll(escalatedIds, { confirmEscalation: true, approvalKeys });
    }
  } else if (action === 'goto-token') {
    state.detailPlugin = null;
    state.activeTab = 'sources';
    state.focusTokenField = true;
    render();
  } else if (action === 'clear-github-token') {
    if (isUpdateActionLocked() || state.prefsSaving) return;
    sourceDraft.delete('github-token-input');
    void updatePrefs({ githubToken: '', clearGithubToken: true }, t('已清除本地 GitHub Token', 'Cleared local GitHub Token'));
  } else if (action === 'copy-text') {
    e.stopPropagation();
    const val = el.getAttribute('data-copy-val') || '';
    const key = el.getAttribute('data-copy-key') || 'copy';
    const toastMsg = el.getAttribute('data-copy-toast') || '';
    if (val) void copyText(val, key, toastMsg);
  } else if (action === 'open-patch-docs') {
    e.stopPropagation();
    const dir = el.getAttribute('data-dir') || '';
    const id = el.getAttribute('data-id') || '';
    const { byId: catById, byDir: catByDir } = getCatalogMaps();
    const loc = dir ? getInstalledByDirMap().get(dir) || null : null;
    const catEntry = loc ? catalogEntryForInstalled(loc, catById, catByDir) : catById.get(id);
    if (catEntry) {
      void openPluginDetail(catEntry, 'overview');
    } else if (loc) {
      void openPluginDetail(buildLocalDetailModel(loc, null), 'overview');
    }
  } else if (action === 'dismiss-toast') {
    state.toast = null;
    renderToast();
  } else if (action === 'retry-reconnect') {
    startReconnectPolling(state.reconnecting?.targetVersion || '');
  } else if (action === 'reload-page') {
    window.location.reload();
  }
}

/**
 * Bind delegated listeners once on `#app` (never per-render) to avoid attaching
 * thousands of per-card listeners on Track 2 catalog renders.
 */
function bindDelegatedEvents(root) {
  if (!root || root.__agyDelegated || typeof root.addEventListener !== 'function') return;
  root.__agyDelegated = true;

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!reducedMotion) {
    const scheduleFrame =
      typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 16);
    let pmRaf = 0;
    let pmLast = null;
    root.addEventListener(
      'pointermove',
      (e) => {
        const card = e.target?.closest?.('.cards-grid .plugin-card');
        if (!card) return;
        pmLast = { card, x: e.clientX, y: e.clientY };
        if (pmRaf) return;
        pmRaf = scheduleFrame(() => {
          pmRaf = 0;
          const snap = pmLast;
          pmLast = null;
          if (!snap || snap.card.isConnected === false) return;
          const rect = snap.card.getBoundingClientRect();
          snap.card.style.setProperty('--mx', `${Math.round(snap.x - rect.left)}px`);
          snap.card.style.setProperty('--my', `${Math.round(snap.y - rect.top)}px`);
        });
      },
      { passive: true },
    );
  }

  root.addEventListener('mouseover', (e) => {
    if (state.batchResultsAutoClose?.active && e.target?.closest?.('.batch-results')) {
      pauseBatchResultsAutoClose();
    }
  });

  root.addEventListener('focusin', (e) => {
    if (state.batchResultsAutoClose?.active && e.target?.closest?.('.batch-results')) {
      pauseBatchResultsAutoClose();
    }
  });

  root.addEventListener('click', (e) => {
    const path = [];
    for (let n = e.target; n && n !== root.parentNode; n = n.parentNode) {
      if (n.nodeType === 1) path.push(n);
    }
    let stopped = false;
    const proxy = {
      target: e.target,
      stopPropagation() {
        stopped = true;
        e.stopPropagation?.();
      },
      preventDefault() {
        e.preventDefault?.();
      },
    };
    for (const node of path) {
      if (node.hasAttribute?.('data-action')) {
        const isDisabled = Boolean(node.disabled || node.getAttribute?.('aria-disabled') === 'true');
        if (!isDisabled) {
          handleActionClick(node, proxy, root);
        }
        if (stopped) return;
      }
      if (node.hasAttribute?.('data-stop-card') || node.hasAttribute?.('data-stop-modal')) {
        if (node.hasAttribute?.('data-stop-card')) {
          e.stopPropagation?.();
        }
        return;
      }
    }
  });

  root.addEventListener(
    'wheel',
    (e) => {
      const strip = e.target?.closest?.('#discover-chip-strip') || e.target?.closest?.('#header-nav-strip');
      if (!strip) return;
      if ((strip.scrollWidth || 0) <= (strip.clientWidth || 0) + 2) return;
      if (Math.abs(e.deltaY || 0) > Math.abs(e.deltaX || 0)) {
        e.preventDefault?.();
        strip.scrollLeft = (strip.scrollLeft || 0) + e.deltaY;
        if (strip.id === 'header-nav-strip') {
          state.headerNavScrollLeft = strip.scrollLeft || 0;
          syncHeaderNavOverflow();
        } else {
          state.chipStripScrollLeft = strip.scrollLeft || 0;
          syncChipStripOverflow();
        }
      }
    },
    { passive: false },
  );

  root.addEventListener('compositionstart', (e) => {
    const id = e.target?.id;
    if (id === 'market-search-input' || id === 'favorites-search-input' || id === 'installed-search-input') {
      isComposingSearch = true;
    }
  });

  root.addEventListener('compositionend', (e) => {
    const target = e.target;
    const id = target?.id;
    if (id === 'market-search-input' || id === 'favorites-search-input' || id === 'installed-search-input') {
      isComposingSearch = false;
      if (id === 'market-search-input') {
        state.search = target.value;
        state.visibleLimit = DISCOVER_PAGE_SIZE;
      } else if (id === 'favorites-search-input') {
        state.favoritesSearch = target.value;
      } else {
        state.installedSearch = target.value;
      }
      debouncedRender(150);
    }
  });

  root.addEventListener('input', (e) => {
    const target = e.target;
    const id = target?.id;
    if (sourceFieldIds.has(id)) sourceDraft.set(id, target.value);
    if (id === 'market-search-input') {
      state.search = target.value;
      state.visibleLimit = DISCOVER_PAGE_SIZE;
      if (!e.isComposing && !isComposingSearch) debouncedRender(150);
    } else if (id === 'favorites-search-input') {
      state.favoritesSearch = target.value;
      if (!e.isComposing && !isComposingSearch) debouncedRender(150);
    } else if (id === 'installed-search-input') {
      state.installedSearch = target.value;
      if (!e.isComposing && !isComposingSearch) debouncedRender(150);
    } else if (id === 'github-url-input') {
      if (!state.githubUrlModal) return;
      const val = target.value;
      const hadError = Boolean(state.githubUrlModal.error);
      state.githubUrlModal.url = val;
      if (hadError) {
        state.githubUrlModal.error = '';
        render();
        return;
      }
      const submitBtn = root.querySelector('#gh-inspect-submit-btn');
      if (submitBtn) {
        submitBtn.disabled = !String(val || '').trim();
      }
    }
  });

  root.addEventListener('keydown', (e) => {
    const target = e.target;
    if (target?.id === 'github-url-input' && e.key === 'Enter') {
      e.preventDefault();
      if (state.githubUrlModal?.phase === 'input') {
        void triggerGithubUrlInspect({ url: target.value });
      }
    }
  });

  root.addEventListener('change', (e) => {
    const target = e.target;
    const id = target?.id;
    if (sourceFieldIds.has(id)) sourceDraft.set(id, target.value);
    if (id === 'track2-checkbox') {
      if (state.prefsSaving) {
        target.checked = Boolean(state.serverState?.prefs?.enableExperimentalTrack2);
        return;
      }
      void updatePrefs({ enableExperimentalTrack2: Boolean(target.checked) });
    } else if (id === 'market-sort-select') {
      cancelSearchDebounce();
      state.sortBy = target.value;
      state.visibleLimit = DISCOVER_PAGE_SIZE;
      render();
    } else if (id === 'favorites-sort-select') {
      cancelSearchDebounce();
      state.favoritesSortBy = target.value;
      render();
    } else if (id === 'gh-confirm-escalation') {
      if (!state.githubUrlModal) return;
      state.githubUrlModal.confirmEscalation = Boolean(target.checked);
      if (state.githubUrlModal.confirmEscalation) {
        state.githubUrlModal.error = '';
      }
      render();
    } else if (id === 'uninstall-remove-favorite') {
      if (!state.removeConfirmModal) return;
      state.removeConfirmModal.removeFavorite = Boolean(target.checked);
    } else if (id === 'show-ignored-conflicts-checkbox') {
      state.showIgnoredConflicts = Boolean(target.checked);
      writeStorage(SHOW_IGNORED_CONFLICTS_KEY, state.showIgnoredConflicts ? '1' : '0');
      render();
    }
  });

  root.addEventListener('submit', (e) => {
    const target = e.target;
    if (target?.id !== 'sources-form') return;
    e.preventDefault();
    if (isUpdateActionLocked() || state.prefsSaving) return;
    const patch = {};
    if (sourceDraft.has('net-mode-select')) patch.networkMode = sourceDraft.get('net-mode-select');
    if (sourceDraft.has('mirror-prefix-input')) patch.githubReleaseMirrorPrefix = sourceDraft.get('mirror-prefix-input').trim();
    if (sourceDraft.has('primary-url-input')) patch.primaryCatalogUrl = sourceDraft.get('primary-url-input').trim();
    if (sourceDraft.has('custom-feeds-textarea')) {
      patch.customFeeds = sourceDraft.get('custom-feeds-textarea').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    }
    const tokenVal = root.querySelector('#github-token-input')?.value?.trim() || '';
    if (tokenVal) {
      patch.githubToken = tokenVal;
    }
    void updatePrefs(patch, '', new Map(sourceDraft));
  });
}

function bindDomEvents(root) {
  bindDelegatedEvents(root);
}

// Global keyboard shortcuts (Esc to close modals/drawer, `/` to focus search)
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.reconnecting) return;
    if (state.removeConfirmModal) {
      if (state.removingDir) return;
      state.removeConfirmModal = null;
      render();
    } else if (state.escalationModal) {
      state.escalationModal = null;
      render();
    } else if (state.conflictModal) {
      state.conflictModal = null;
      render();
    } else if (state.githubUrlModal) {
      if (state.githubUrlModal.phase === 'inspecting' || state.githubUrlModal.phase === 'installing') {
        return;
      }
      state.githubUrlModal = null;
      render();
    } else if (state.selfChangelogModal) {
      state.selfChangelogModal = false;
      render();
    } else if (state.detailPlugin) {
      state.detailPlugin = null;
      render();
    }
  } else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (state.detailPlugin || state.selfChangelogModal || state.reconnecting || state.githubUrlModal || state.conflictModal || state.escalationModal || state.removeConfirmModal) return;
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    const searchEl =
      document.getElementById('market-search-input') ||
      document.getElementById('favorites-search-input') ||
      document.getElementById('installed-search-input');
    if (searchEl) {
      e.preventDefault();
      searchEl.focus();
    }
  }
});

if (window.sidecar?.onWorkspaceChange) {
  window.sidecar.onWorkspaceChange((uris) => {
    state.workspaceUris = uris;
    void loadState(false);
  });
}

// The host can clip its sidecar iframe when maximized. Keep the scroll areas and
// their container queries inside the visible slice, including during pinch zoom.
function fitPanelToViewport() {
  const app = document.getElementById('app');
  if (!app?.getBoundingClientRect) return;
  const viewport = window.visualViewport;
  let frameClip;
  function fit() {
    const box = app.getBoundingClientRect();
    if (!box.width || !app.offsetWidth) return;
    const left = Math.max(box.left, frameClip?.left ?? box.left, viewport?.offsetLeft ?? box.left);
    const right = Math.min(box.right, frameClip?.right ?? box.right,
      viewport ? viewport.offsetLeft + viewport.width : box.right);
    if (right <= left) return;
    const scale = app.offsetWidth / box.width;
    app.style.paddingLeft = (left - box.left) * scale + 'px';
    app.style.paddingRight = (box.right - right) * scale + 'px';
  }
  if (window.parent !== window && typeof IntersectionObserver === 'function') {
    const observer = new IntersectionObserver(([entry]) => {
      frameClip = entry.isIntersecting ? entry.intersectionRect : null;
      fit();
    }, { threshold: Array.from({ length: 101 }, (_, i) => i / 100) });
    // Observe the unchanged outer border box; padding only resizes the inner shell.
    observer.observe(app);
    // Resizing a fully visible iframe leaves the intersection ratio at 1.
    // Request fresh coordinates even when no threshold was crossed.
    window.addEventListener('resize', () => {
      observer.unobserve(app);
      observer.observe(app);
    });
  } else {
    window.addEventListener('resize', fit);
  }
  viewport?.addEventListener('resize', fit);
  viewport?.addEventListener('scroll', fit);
  fit();
}

function openMarketPanel() {
  fitPanelToViewport();
  panelOpening = 'pending';
  return loadState(false);
}

void openMarketPanel();
