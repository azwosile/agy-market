// Pure Read-Only Filesystem Preflight Collision Resolver & `<owner>--<slug>` Scoped Rewriter (`src/preflight/index.mjs`).
//
// Antigravity Host Redlines Enforced:
//   - NEVER writes `~/.gemini/config/config.json` (only parses read-only for `plugins.<dir>.enabled`).
//   - Aligns `<dir> === plugin.json.name === "<owner-lower>--<slug>"` when scoped isolation is applied.
//   - Rewrites `customization://` and `sidecar://` links in `.md` files and reports bare-name JS/hook compatibility notes.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, posix, resolve } from 'node:path';
import { classifyActivationRequirement } from '../shared/activation.mjs';
import { LOCAL_INVENTORY_CACHE_TTL_MS, PLUGIN_ID, SELF_CATALOG_ID, toScopedPluginName } from '../shared/constants.mjs';
import {
  fileUriToLocalPath,
  isHostPluginsDir,
  resolveAntigravityConfigDir,
  resolveDisabledPluginsDir,
  resolvePluginsDir,
} from '../shared/paths.mjs';
import { normalizePluginRoot, parseJsonc, sanitizeNativePluginManifest } from '../shared/schemas.mjs';
import { compareSemver, parseSemver } from '../shared/semver.mjs';

const HOOK_META_KEYS = new Set(['$schema', 'version', 'description', 'enabled']);
const IGNORED_SCAN_DIRS = new Set(['node_modules', '.git', 'test', 'tests', '__tests__', 'docs', 'site', 'dist']);
const NON_RUNTIME_TEST_FILE_RE = /\.(?:test|spec)\.[a-z0-9]+$/i;
const SCRIPT_EXT_RE = /\.(?:mjs|cjs|js|ts|py|ps1|sh|cmd|bat)$/i;
const MCP_APP_SCAN_EXT_RE = /\.(?:mjs|cjs|js|ts|py|go|rs|json)$/i;
const MAX_SCRIPT_SCAN_BYTES = 512 * 1024;
const MAX_SCRIPT_SCAN_DEPTH = 4;

export const MAX_THEME_JSON_BYTES = 64 * 1024;
export const MAX_THEME_SVG_BYTES = 512 * 1024;
export const MAX_THEME_RASTER_BYTES = 4 * 1024 * 1024;
export const MAX_THEME_FILES = 32;
export const MAX_THEMES_PREVIEW = 4;

const AGENT_PLUGINS_SCHEMA_RE = /^https?:\/\/agent-plugins\.org\/schemas\/1\.[01]\.0\//i;
const OPAQUE_HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const ALPHA_HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const ALLOWED_THEME_RASTER_EXTS = new Set(['.webp', '.png', '.jpg', '.jpeg']);
const THEME_WALLPAPER_SURFACES = ['home', 'chat', 'chatColumn'];

const MCP_APP_MARKER_RE = new RegExp(
  [
    'text\\/html\\s*;\\s*profile\\s*=\\s*mcp-app',
    'com\\.google\\.antigravity\\/ui',
    'io\\.modelcontextprotocol\\/ui',
    '@modelcontextprotocol\\/ext-apps',
    '(?:["\'`]|resourceUri["\'\\s:=]+)ui:\\/\\/[a-z0-9._-]+',
  ].join('|'),
  'i',
);

export function isAgentPluginsSchema(rawSchema) {
  return typeof rawSchema === 'string' && AGENT_PLUGINS_SCHEMA_RE.test(rawSchema.trim());
}

/**
 * Resolves the authoritative Antigravity plugin manifest inside `pluginDir`.
 * Per official build-plugins.md, `.antigravity-plugin/plugin.json` takes precedence over root `plugin.json`.
 */
export function resolvePluginManifestPath(pluginDir) {
  const dotPath = join(pluginDir, '.antigravity-plugin', 'plugin.json');
  if (existsSync(dotPath)) {
    return { manifestPath: dotPath, isDotManifest: true };
  }
  const rootPath = join(pluginDir, 'plugin.json');
  if (existsSync(rootPath)) {
    return { manifestPath: rootPath, isDotManifest: false };
  }
  return null;
}

function isPathInsideDir(parentDir, targetPath) {
  const absParent = resolve(parentDir);
  const absTarget = resolve(targetPath);
  if (process.platform === 'win32') {
    const pLow = absParent.toLowerCase();
    const tLow = absTarget.toLowerCase();
    return tLow === pLow || tLow.startsWith(`${pLow}\\`) || tLow.startsWith(`${pLow}/`);
  }
  return absTarget === absParent || absTarget.startsWith(`${absParent}/`);
}

function normalizeSafeThemeRelPath(rawSrc) {
  if (typeof rawSrc !== 'string') return null;
  const trimmed = rawSrc.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) return null;
  const norm = trimmed.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!norm || norm.startsWith('/')) return null;
  const segs = norm.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || /[\x00-\x1f]/.test(s))) return null;
  return segs.join('/');
}

/**
 * Validates SVG content for theme wallpapers against XSS and XXE vectors.
 * Per official theme/SKILL.md: well-formed UTF-8 XML with root `<svg>` and no DTD internal subset,
 * no `<script>`, no `<foreignObject>`, no inline event handlers, and no external/script URIs.
 */
export function validateThemeSvgSafety(svgText) {
  const src = String(svgText || '').replace(/^\uFEFF/, '');
  if (!/<svg\b/i.test(src)) {
    return { ok: false, reason: 'SVG missing root <svg> element' };
  }
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(src)) {
    return { ok: false, reason: 'SVG contains forbidden DTD/ENTITY declaration (XXE risk)' };
  }
  if (/<script\b|<foreignObject\b/i.test(src)) {
    return { ok: false, reason: 'SVG contains forbidden <script> or <foreignObject> tag' };
  }
  if (/\son[a-z]+\s*=/i.test(src)) {
    return { ok: false, reason: 'SVG contains forbidden inline event handler attribute' };
  }
  if (/(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/i.test(src)) {
    return { ok: false, reason: 'SVG contains forbidden scriptable URI' };
  }
  if (/(?:xlink:)?href\s*=\s*['"]\s*https?:/i.test(src) || /@import\b|url\(\s*['"]?\s*https?:/i.test(src)) {
    return { ok: false, reason: 'SVG contains forbidden external HTTP/HTTPS subresource reference' };
  }
  return { ok: true, reason: '' };
}

/**
 * Scans `<pluginRoot>/themes/*.json` (JSONC, <= 64 KiB each, up to 32 themes sorted by id).
 * Enforces wallpaper safety: relative paths inside plugin root only, no `.gif`, `.svg` <= 512 KiB
 * with XXE/XSS validation, raster (`.webp/.png/.jpg/.jpeg`) <= 4 MiB.
 */
export function scanLocalThemes(fullDir, { fileSizes = null } = {}) {
  const themesDir = join(fullDir, 'themes');
  const absRoot = resolve(fullDir);
  let realRoot = absRoot;
  try {
    realRoot = typeof realpathSync.native === 'function' ? realpathSync.native(absRoot) : realpathSync(absRoot);
  } catch {
    realRoot = absRoot;
  }

  const themes = [];
  const themeErrors = [];
  const seenIds = new Set();

  if (!existsSync(themesDir)) {
    return { themes: [], themesPreview: [], themeErrors: [] };
  }

  let files;
  try {
    files = readdirSync(themesDir)
      .filter((f) => /\.json$/i.test(f))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return { themes: [], themesPreview: [], themeErrors: [] };
  }

  for (const file of files) {
    if (themes.length >= MAX_THEME_FILES) break;
    const relThemePath = `themes/${file}`;
    const fullThemePath = join(themesDir, file);
    let st;
    try {
      st = lstatSync(fullThemePath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) continue;

    const declaredSize = fileSizes instanceof Map && fileSizes.has(relThemePath) ? fileSizes.get(relThemePath) : st.size;
    if (declaredSize > MAX_THEME_JSON_BYTES) {
      themeErrors.push({
        code: 'ERR_THEME_SIZE_EXCEEDED',
        file: relThemePath,
        message: `ERR_THEME_SIZE_EXCEEDED: "${relThemePath}" is ${declaredSize} bytes (limit is ${MAX_THEME_JSON_BYTES} bytes)`,
      });
      continue;
    }

    let parsed;
    try {
      parsed = parseJsonc(readFileSync(fullThemePath, 'utf8'));
    } catch (err) {
      themeErrors.push({
        code: 'ERR_THEME_JSON_INVALID',
        file: relThemePath,
        message: `ERR_THEME_JSON_INVALID: "${relThemePath}" failed JSONC parse (${err?.message || String(err)})`,
      });
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;

    const fileStem = file.replace(/\.json$/i, '');
    const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : fileStem;
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);

    const label = typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : id;
    const mode = typeof parsed.mode === 'string' && parsed.mode.trim().toLowerCase() === 'light' ? 'light' : 'dark';

    const rawSeeds = parsed.seeds && typeof parsed.seeds === 'object' && !Array.isArray(parsed.seeds) ? parsed.seeds : {};
    const seeds = {};
    for (const k of ['background', 'foreground', 'primary']) {
      if (typeof rawSeeds[k] === 'string' && OPAQUE_HEX_RE.test(rawSeeds[k].trim())) {
        seeds[k] = rawSeeds[k].trim();
      }
    }
    if (typeof rawSeeds.card === 'string' && ALPHA_HEX_RE.test(rawSeeds.card.trim())) {
      seeds.card = rawSeeds.card.trim();
    }
    const hasValidSeeds = Object.keys(rawSeeds).some(
      (k) => typeof rawSeeds[k] === 'string' && ALPHA_HEX_RE.test(rawSeeds[k].trim()),
    );
    const hasValidSyntax =
      Boolean(parsed.syntax && typeof parsed.syntax === 'object' && !Array.isArray(parsed.syntax) && Object.keys(parsed.syntax).length > 0);

    let hasValidWallpaper = false;
    const rawWallpapers =
      parsed.wallpapers && typeof parsed.wallpapers === 'object' && !Array.isArray(parsed.wallpapers)
        ? parsed.wallpapers
        : {};
    const validSurfaceSet = new Set(THEME_WALLPAPER_SURFACES);

    for (const [surface, entry] of Object.entries(rawWallpapers)) {
      if (entry === undefined || entry === null || entry === '') continue;
      const rawSrc =
        typeof entry === 'string'
          ? entry
          : typeof entry === 'object' && !Array.isArray(entry)
            ? entry.src
            : undefined;
      if (rawSrc === undefined || rawSrc === null || rawSrc === '') continue;

      const normRel = normalizeSafeThemeRelPath(rawSrc);
      if (!normRel) {
        themeErrors.push({
          code: 'ERR_THEME_WALLPAPER_UNSAFE',
          file: relThemePath,
          message: `ERR_THEME_WALLPAPER_UNSAFE: "${relThemePath}" wallpapers.${surface} "${rawSrc}" must be a relative path inside the plugin directory`,
        });
        continue;
      }

      const ext = extname(normRel).toLowerCase();
      if (ext !== '.svg' && !ALLOWED_THEME_RASTER_EXTS.has(ext)) {
        themeErrors.push({
          code: 'ERR_THEME_WALLPAPER_UNSAFE',
          file: relThemePath,
          message: `ERR_THEME_WALLPAPER_UNSAFE: "${relThemePath}" wallpapers.${surface} "${normRel}" uses unsupported format "${ext || '(none)'}" (allowed: .svg, .webp, .png, .jpg, .jpeg)`,
        });
        continue;
      }

      const absAsset = resolve(absRoot, normRel);
      if (!isPathInsideDir(absRoot, absAsset)) {
        themeErrors.push({
          code: 'ERR_THEME_WALLPAPER_UNSAFE',
          file: relThemePath,
          message: `ERR_THEME_WALLPAPER_UNSAFE: "${relThemePath}" wallpapers.${surface} escapes plugin root`,
        });
        continue;
      }

      const hasInSizes = fileSizes instanceof Map && fileSizes.has(normRel);
      let assetStat = null;
      try {
        assetStat = lstatSync(absAsset);
      } catch {
        assetStat = null;
      }

      if (assetStat) {
        if (assetStat.isSymbolicLink()) {
          let realAsset = '';
          try {
            realAsset = typeof realpathSync.native === 'function' ? realpathSync.native(absAsset) : realpathSync(absAsset);
          } catch {
            realAsset = '';
          }
          if (!realAsset || !isPathInsideDir(realRoot, realAsset)) {
            themeErrors.push({
              code: 'ERR_THEME_WALLPAPER_UNSAFE',
              file: relThemePath,
              message: `ERR_THEME_WALLPAPER_UNSAFE: "${relThemePath}" wallpapers.${surface} symlink resolves outside plugin root`,
            });
            continue;
          }
          try {
            assetStat = statSync(realAsset);
          } catch {
            continue;
          }
        }
        if (!assetStat.isFile()) continue;
      } else if (!hasInSizes) {
        continue;
      }

      const assetSize = hasInSizes ? fileSizes.get(normRel) : assetStat.size;
      if (ext === '.svg') {
        if (assetSize > MAX_THEME_SVG_BYTES) {
          themeErrors.push({
            code: 'ERR_THEME_WALLPAPER_SIZE',
            file: normRel,
            message: `ERR_THEME_WALLPAPER_SIZE: SVG wallpaper "${normRel}" is ${assetSize} bytes (limit is ${MAX_THEME_SVG_BYTES} bytes)`,
          });
          continue;
        }
        if (assetStat) {
          let svgText = '';
          try {
            svgText = readFileSync(absAsset, 'utf8');
          } catch {
            continue;
          }
          const check = validateThemeSvgSafety(svgText);
          if (!check.ok) {
            themeErrors.push({
              code: 'ERR_THEME_WALLPAPER_UNSAFE_SVG',
              file: normRel,
              message: `ERR_THEME_WALLPAPER_UNSAFE_SVG: "${normRel}" failed SVG safety check (${check.reason})`,
            });
            continue;
          }
        }
        if (validSurfaceSet.has(surface)) hasValidWallpaper = true;
      } else {
        if (assetSize > MAX_THEME_RASTER_BYTES) {
          themeErrors.push({
            code: 'ERR_THEME_WALLPAPER_SIZE',
            file: normRel,
            message: `ERR_THEME_WALLPAPER_SIZE: Raster wallpaper "${normRel}" is ${assetSize} bytes (limit is ${MAX_THEME_RASTER_BYTES} bytes)`,
          });
          continue;
        }
        if (validSurfaceSet.has(surface)) hasValidWallpaper = true;
      }
    }

    if (!hasValidSeeds && !hasValidSyntax && !hasValidWallpaper) continue;

    themes.push({
      id,
      label,
      mode,
      seeds,
      hasWallpapers: hasValidWallpaper,
      file: relThemePath,
    });
  }

  themes.sort((a, b) => a.id.localeCompare(b.id));
  const themesPreview = themes.slice(0, MAX_THEMES_PREVIEW).map(({ id, label, mode, seeds, hasWallpapers }) => ({
    id,
    label,
    mode,
    seeds,
    hasWallpapers,
  }));

  return { themes, themesPreview, themeErrors };
}

// Split regex patterns so static scanners inspecting agy-market's own source never self-trigger host-enhancement.
const LOCAL_CDP_RE = new RegExp(
  [
    '--remote-' + 'debugging-port',
    'webSocket' + 'DebuggerUrl',
    'DevTools' + 'ActivePort',
    'Runtime\\.' + 'evaluate',
    'Page\\.' + 'addScriptToEvaluateOnNewDocument',
  ].join('|'),
);
const LOCAL_ASAR_RE = new RegExp(
  ['\\bapp\\.' + 'asar\\b', 'asar\\.' + 'extractAll', 'asar\\.' + 'createPackage'].join('|'),
);

const LOCAL_ZH_README_CANDIDATES = [
  'README.zh-CN.md',
  'README.zh.md',
  'readme.zh-cn.md',
  'readme.zh.md',
  'docs/README.zh-CN.md',
  'docs/README.zh.md',
];

export function parseSkillFrontmatterName(mdText) {
  const clean = String(mdText || '').replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(clean);
  if (!m) return null;
  const nameMatch = /^\s*name\s*:\s*([^\r\n#]+)/m.exec(m[1]);
  if (!nameMatch) return null;
  return nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
}

export function isDirectorySymlinkOrJunction(parentDir, dirName) {
  const fullDir = join(parentDir, dirName);
  let lst;
  try {
    lst = lstatSync(fullDir);
  } catch {
    return { isSymlink: false, realPath: fullDir, lstat: null };
  }
  let isSymlink = lst.isSymbolicLink();
  let realPath = resolve(fullDir);

  try {
    const resolvedReal =
      typeof realpathSync.native === 'function' ? realpathSync.native(fullDir) : realpathSync(fullDir);
    realPath = resolvedReal;
    if (!isSymlink && process.platform === 'win32') {
      const resolvedParent =
        typeof realpathSync.native === 'function' ? realpathSync.native(parentDir) : realpathSync(parentDir);
      const expected = resolve(join(resolvedParent, dirName)).toLowerCase();
      if (resolve(resolvedReal).toLowerCase() !== expected) {
        isSymlink = true;
      }
    }
  } catch {
    /* broken symlink or inaccessible target */
  }

  return { isSymlink, realPath, lstat: lst };
}

export function normalizeRepoUrl(rawRepo) {
  const s = typeof rawRepo === 'string' ? rawRepo : rawRepo && typeof rawRepo.url === 'string' ? rawRepo.url : '';
  if (!s) return '';
  let cleaned = s
    .trim()
    .replace(/[?#].*$/, '')
    .replace(/^git\+/, '')
    .replace(/^git:\/\/github\.com\//i, 'https://github.com/')
    .replace(/^ssh:\/\/git@github\.com\//i, 'https://github.com/')
    .replace(/^git@github\.com:/i, 'https://github.com/')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  const ghMatch = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/.*)?$/i.exec(cleaned);
  if (ghMatch) {
    cleaned = `https://github.com/${ghMatch[1].toLowerCase()}/${ghMatch[2].toLowerCase()}`;
  } else {
    cleaned = cleaned.toLowerCase();
  }
  return cleaned;
}

const IGNORED_README_GH_OWNERS = new Set(['features', 'topics', 'settings', 'orgs', 'sponsors', 'marketplace']);

function declaredPluginRoot(repository) {
  const raw = typeof repository === 'string' ? repository : repository?.url;
  const url = String(raw || '').trim().replace(/^git\+/, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
    .replace(/^git@github\.com:/i, 'https://github.com/')
    .replace(/^(?:git|ssh):\/\/(?:git@)?github\.com\//i, 'https://github.com/');
  const tree = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/tree\/[^/]+(?:\/(.+))?$/i.exec(url);
  const hasSuffix = /^https?:\/\/github\.com\/[^/]+\/[^/]+\//i.test(url);
  function clean(path) {
    if (typeof path !== 'string' || !path.trim()) return null;
    if (/^(?:[/\\\\]|[a-z]:)/i.test(path.trim())) return null;
    const relative = normalizePluginRoot(path);
    if (relative === '.' || path.trim() === './') return '.';
    return relative && relative.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\%:?#]/.test(part))
      ? relative : null;
  }
  // A bare URL establishes repository identity but gives no explicit subtree evidence.
  const fromUrl = tree ? clean(tree[1] || '.') : hasSuffix ? null : undefined;
  if (typeof repository !== 'object' || !('directory' in repository)) return fromUrl;
  const directory = clean(repository.directory);
  return hasSuffix && !(tree && !tree[1]) && directory !== fromUrl ? null : directory;
}

export function resolveLocalPluginSource(fullDir, manifest, receipt) {
  const fromReceipt = normalizeRepoUrl(receipt?.repositoryUrl);
  const fromRepo = normalizeRepoUrl(manifest?.repository);
  if (receipt && (fromReceipt || fromRepo)) {
    return { repositoryUrl: receipt.track === 'github-url' ? fromReceipt || fromRepo : fromRepo || fromReceipt };
  }

  let pkg;
  try { pkg = parseJsonc(readFileSync(join(fullDir, 'package.json'), 'utf8')); } catch { /* optional metadata */ }
  const pkgRepo = normalizeRepoUrl(pkg?.repository);
  const homepages = [manifest?.homepage, pkg?.homepage].filter(link => typeof link === 'string');
  const homepage = homepages.find(link => /^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(normalizeRepoUrl(link)));
  const declaredUrl = fromRepo || pkgRepo;
  const repositoryUrl = declaredUrl || normalizeRepoUrl(homepage);
  if (repositoryUrl) {
    const sources = [manifest?.repository, pkg?.repository,
      ...homepages.filter(link => !declaredUrl || /\/tree\//i.test(link))];
    const roots = new Set(sources.filter(source => normalizeRepoUrl(source) === repositoryUrl)
      .map(declaredPluginRoot).filter(root => root !== undefined));
    const repositoryRoot = roots.has(null) || roots.size > 1 ? null : [...roots][0] || '.';
    return {
      repositoryUrl, repositoryRoot,
      ...(declaredUrl && roots.size === 0 ? { implicitRepositoryRoot: true } : {}),
      ...(!declaredUrl ? { inferredRepository: true } : {}),
    };
  }

  if (!receipt) {
    const readmePath = join(fullDir, 'README.md');
    if (existsSync(readmePath)) {
      try {
        const head = readFileSync(readmePath, 'utf8').slice(0, 4096);
        const re = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi;
        let m;
        while ((m = re.exec(head)) !== null) {
          const owner = m[1].toLowerCase();
          const repo = m[2].replace(/\.git$/i, '').toLowerCase();
          if (IGNORED_README_GH_OWNERS.has(owner) || !repo) continue;
          return { repositoryUrl: `https://github.com/${owner}/${repo}`, inferredRepository: true };
        }
      } catch {
        /* ignore */
      }
    }
  }

  return { repositoryUrl: '' };
}

function localCopyFavoriteKey(scope, dir, fullDir, name, source, receipt) {
  // The global copy can move to the disabled vault. Workspace copies need their full path.
  const path = scope === 'global' ? dir : resolve(fullDir);
  const location = process.platform === 'win32' ? path.toLowerCase() : path;
  return 'copy:' + createHash('sha256').update(JSON.stringify([
    scope, location, name, normalizeRepoUrl(receipt?.repositoryUrl || source.repositoryUrl),
    receipt?.pluginRoot || source.repositoryRoot || '', receipt?.id || '',
  ])).digest('hex');
}

export function matchLegacyLocalFavorite(key, installed, source = null) {
  if (!key.startsWith('local:')) return null;
  const matches = installed.filter(loc => loc.dir === key.slice(6) &&
    (!source?.repositoryUrl || (normalizeRepoUrl(loc.receipt?.repositoryUrl || loc.repositoryUrl) === normalizeRepoUrl(source.repositoryUrl) &&
      (!source.pluginRoot || normalizePluginRoot(loc.receipt?.pluginRoot || loc.repositoryRoot) === source.pluginRoot))));
  return matches.length === 1 ? matches[0] : null;
}

function normalizeAuthorDisplay(rawAuthor) {
  if (typeof rawAuthor === 'string') return rawAuthor.trim();
  if (rawAuthor && typeof rawAuthor === 'object' && typeof rawAuthor.name === 'string') {
    return rawAuthor.name.trim();
  }
  return '';
}

export function readHostEnabledMapReadOnly(configDir) {
  const cfgPath = join(configDir, 'config.json');
  const enabledByDir = new Map();
  if (!existsSync(cfgPath)) return enabledByDir;
  try {
    const parsed = parseJsonc(readFileSync(cfgPath, 'utf8'));
    const pluginsSection = parsed?.plugins && typeof parsed.plugins === 'object' ? parsed.plugins : {};
    for (const [dir, entry] of Object.entries(pluginsSection)) {
      if (typeof entry === 'boolean') {
        enabledByDir.set(dir, entry);
      } else if (entry && typeof entry === 'object' && typeof entry.enabled === 'boolean') {
        enabledByDir.set(dir, entry.enabled);
      }
    }
  } catch {
    /* ignore unreadable or mid-write config.json */
  }
  return enabledByDir;
}

export function stripSourceComments(source, filePath = '') {
  const src = String(source || '');
  const relPath = String(filePath || '');
  if (/\.ps1$/i.test(relPath)) {
    return src.replace(/<#[\s\S]*?#>/g, '').replace(/^\s*#.*$/gm, '');
  }
  if (/\.(?:py|sh)$/i.test(relPath)) {
    return src.replace(/^\s*#.*$/gm, '');
  }
  if (/\.(?:cmd|bat)$/i.test(relPath)) {
    return src.replace(/^\s*(?:rem\b|::).*$/gim, '');
  }
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        out += ' ';
        i += 1;
      } else if (ch === '\n') {
        out += '\n';
      }
      continue;
    }
    if (inSingle) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === "'" || ch === '\n') inSingle = false;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"' || ch === '\n') inDouble = false;
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '`') inTemplate = false;
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function detectLocalHostEnhancementKinds(fullDir, dirName, manifestName, receipt) {
  const kinds = new Set();

  if (Array.isArray(receipt?.grantedCapabilities?.hostEnhancementKind)) {
    for (const k of receipt.grantedCapabilities.hostEnhancementKind) {
      if (k === 'cdp' || k === 'app-asar') kinds.add(k);
    }
  }

  // Never self-flag agy-market's own source code
  if (samePluginName(dirName, PLUGIN_ID) || samePluginName(manifestName, PLUGIN_ID)) {
    return [...kinds].sort();
  }

  function walk(curDir, depth) {
    if (depth > MAX_SCRIPT_SCAN_DEPTH || (kinds.has('cdp') && kinds.has('app-asar'))) return;
    let entries;
    try {
      entries = readdirSync(curDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (kinds.has('cdp') && kinds.has('app-asar')) return;
      const full = join(curDir, entry);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(entry.toLowerCase())) continue;
        walk(full, depth + 1);
      } else if (st.isFile() && SCRIPT_EXT_RE.test(entry) && !NON_RUNTIME_TEST_FILE_RE.test(entry)) {
        if (st.size > MAX_SCRIPT_SCAN_BYTES) continue;
        try {
          const code = stripSourceComments(readFileSync(full, 'utf8'), entry);
          if (!kinds.has('cdp') && LOCAL_CDP_RE.test(code)) kinds.add('cdp');
          if (!kinds.has('app-asar') && LOCAL_ASAR_RE.test(code)) kinds.add('app-asar');
        } catch {
          /* ignore unreadable file */
        }
      }
    }
  }

  walk(fullDir, 0);
  return [...kinds].sort();
}

function detectLocalMcpAppMarkers(fullDir, dirName, manifestName) {
  if (samePluginName(dirName, PLUGIN_ID) || samePluginName(manifestName, PLUGIN_ID)) {
    return false;
  }
  let found = false;
  function walk(curDir, depth) {
    if (found || depth > MAX_SCRIPT_SCAN_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(curDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found) return;
      const full = join(curDir, entry);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (IGNORED_SCAN_DIRS.has(entry.toLowerCase())) continue;
        walk(full, depth + 1);
      } else if (st.isFile() && MCP_APP_SCAN_EXT_RE.test(entry) && !NON_RUNTIME_TEST_FILE_RE.test(entry)) {
        if (st.size > MAX_SCRIPT_SCAN_BYTES) continue;
        try {
          const raw = readFileSync(full, 'utf8');
          const code = /\.json$/i.test(entry) ? raw : stripSourceComments(raw, entry);
          if (MCP_APP_MARKER_RE.test(code)) {
            found = true;
            return;
          }
        } catch {
          /* ignore unreadable file */
        }
      }
    }
  }
  walk(fullDir, 0);
  return found;
}

export function scanLocalPluginComponents(fullDir, dirName, manifestName, receipt, manifest = null, { fileSizes = null } = {}) {
  let effectiveManifest = manifest;
  if (!effectiveManifest) {
    const resolvedMf = resolvePluginManifestPath(fullDir);
    if (resolvedMf) {
      try {
        const parsed = parseJsonc(readFileSync(resolvedMf.manifestPath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          effectiveManifest = parsed;
        }
      } catch {
        effectiveManifest = null;
      }
    }
  }
  const isPortableSpec = isAgentPluginsSchema(effectiveManifest?.$schema);
  const absPluginRoot = resolve(fullDir);
  const reviewReasons = new Set();

  // 1. Skills (`skills/*/SKILL.md` + optional native `plugin.json.skills` custom relative dirs)
  const skills = [];
  const seenSkillPaths = new Set();
  const addSkillFromMd = (skillMdPath, fallbackDirName) => {
    const normPath = process.platform === 'win32' ? resolve(skillMdPath).toLowerCase() : resolve(skillMdPath);
    if (seenSkillPaths.has(normPath) || !existsSync(skillMdPath)) return;
    seenSkillPaths.add(normPath);
    let fmName = null;
    try {
      fmName = parseSkillFrontmatterName(readFileSync(skillMdPath, 'utf8'));
    } catch {
      fmName = null;
    }
    skills.push({
      dir: fallbackDirName,
      name: fmName || fallbackDirName,
      path: skillMdPath,
    });
  };

  const scanSkillsContainer = (containerDir) => {
    if (!containerDir || !existsSync(containerDir) || !isPathInsideDir(absPluginRoot, containerDir)) return;
    try {
      const directSkillMd = join(containerDir, 'SKILL.md');
      if (existsSync(directSkillMd)) {
        addSkillFromMd(directSkillMd, basename(containerDir));
      }
      for (const skillDir of readdirSync(containerDir).sort()) {
        const skillMdPath = join(containerDir, skillDir, 'SKILL.md');
        if (!existsSync(skillMdPath)) continue;
        addSkillFromMd(skillMdPath, skillDir);
      }
    } catch {
      /* ignore */
    }
  };

  scanSkillsContainer(join(fullDir, 'skills'));

  // Native `plugin.json.skills` custom dirs (ignored when Agent Plugins `$schema` is declared)
  if (!isPortableSpec && effectiveManifest?.skills) {
    const rawSkillDirs = typeof effectiveManifest.skills === 'string'
      ? [effectiveManifest.skills]
      : Array.isArray(effectiveManifest.skills)
        ? effectiveManifest.skills
        : [];
    for (const rawRel of rawSkillDirs) {
      const safeRel = normalizeSafeThemeRelPath(rawRel);
      if (!safeRel) continue;
      const customSkillsDir = resolve(absPluginRoot, safeRel);
      if (!isPathInsideDir(absPluginRoot, customSkillsDir)) continue;
      try {
        const realCustom =
          typeof realpathSync.native === 'function' ? realpathSync.native(customSkillsDir) : realpathSync(customSkillsDir);
        const realRoot =
          typeof realpathSync.native === 'function' ? realpathSync.native(absPluginRoot) : realpathSync(absPluginRoot);
        if (!isPathInsideDir(realRoot, realCustom)) continue;
      } catch {
        continue;
      }
      scanSkillsContainer(customSkillsDir);
    }
  }

  // 2. Agents (`agents/*.md` AND `agents/<name>/agent.md`)
  const agents = [];
  const agentEntries = [];
  const seenAgentPaths = new Set();
  const agentsDir = join(fullDir, 'agents');
  if (existsSync(agentsDir)) {
    try {
      for (const entry of readdirSync(agentsDir).sort()) {
        const full = join(agentsDir, entry);
        let st;
        try {
          st = statSync(full);
        } catch {
          continue;
        }
        let targetMd = '';
        let stem = '';
        if (st.isFile() && /\.md$/i.test(entry)) {
          targetMd = full;
          stem = entry.replace(/\.md$/i, '');
        } else if (st.isDirectory()) {
          const nestedMd = join(full, 'agent.md');
          if (existsSync(nestedMd)) {
            try {
              if (statSync(nestedMd).isFile()) {
                targetMd = nestedMd;
                stem = entry;
              }
            } catch {
              /* ignore */
            }
          }
        }
        if (!targetMd) continue;
        const normTarget = process.platform === 'win32' ? resolve(targetMd).toLowerCase() : resolve(targetMd);
        if (seenAgentPaths.has(normTarget)) continue;
        seenAgentPaths.add(normTarget);
        let fmName = null;
        try {
          fmName = parseSkillFrontmatterName(readFileSync(targetMd, 'utf8'));
        } catch {
          fmName = null;
        }
        const resolvedName = fmName || stem;
        agents.push(resolvedName);
        agentEntries.push({ name: resolvedName, file: stem, path: targetMd });
      }
    } catch {
      /* ignore */
    }
  }

  // 3. Rules (`rules/*.md`)
  let hasRules = false;
  let totalRuleBytes = 0;
  const rulesDir = join(fullDir, 'rules');
  if (existsSync(rulesDir)) {
    try {
      for (const file of readdirSync(rulesDir)) {
        if (!/\.md$/i.test(file)) continue;
        const full = join(rulesDir, file);
        try {
          const st = statSync(full);
          if (st.isFile()) {
            hasRules = true;
            totalRuleBytes += st.size;
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 4. Sidecars (`sidecars/*/sidecar.json` or optional root `sidecars.json`)
  let hasSidecarUi = false;
  let hasScheduledAutomation = false;
  let hasSidecarPane = null;

  const inspectSidecarManifest = (sc, scFolder) => {
    if (!sc || typeof sc !== 'object') return;
    const isScheduled = typeof sc.builtin === 'string' && sc.builtin.trim().toLowerCase() === 'schedule';
    const hasViews = Array.isArray(sc?.ui_config?.views) && sc.ui_config.views.length > 0;
    const hasWebUi = Boolean(sc?.has_web_ui || hasViews);

    if (isScheduled) {
      hasScheduledAutomation = true;
      if (hasWebUi) hasSidecarUi = true;
    } else {
      hasSidecarUi = true;
    }

    // Host review triggers on sidecar.json (`agent_permissions` and `arguments`)
    if (sc.agent_permissions && typeof sc.agent_permissions === 'object' && !Array.isArray(sc.agent_permissions)) {
      const wsUris = Array.isArray(sc.agent_permissions.workspace_uris)
        ? sc.agent_permissions.workspace_uris.filter((v) => typeof v === 'string' && v.trim())
        : [];
      const grants = Array.isArray(sc.agent_permissions.access_grants)
        ? sc.agent_permissions.access_grants.filter((v) => typeof v === 'string' && v.trim())
        : [];
      if (wsUris.length > 0 || grants.length > 0) {
        reviewReasons.add('sidecar-permissions');
      }
    }
    if (Array.isArray(sc.arguments) && sc.arguments.length > 0) {
      reviewReasons.add('sidecar-arguments');
    }

    const auxView = (sc?.ui_config?.views || []).find(
      (v) => v && v.entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
    );
    if (sc?.has_web_ui && auxView && !hasSidecarPane && scFolder) {
      const rawViewPath = String(auxView.path || '/');
      const viewPathClean = rawViewPath.replace(/^\/+/, '');
      hasSidecarPane = {
        sidecarFolder: scFolder,
        sidecarId: `${dirName}/${scFolder}`,
        viewPath: rawViewPath,
        title: auxView.title || sc.display_name || manifestName || dirName,
        uri: `sidecar://${dirName}/${scFolder}/${viewPathClean}`,
      };
    }
  };

  const sidecarsDir = join(fullDir, 'sidecars');
  if (existsSync(sidecarsDir)) {
    try {
      for (const scFolder of readdirSync(sidecarsDir).sort()) {
        const scJsonPath = join(sidecarsDir, scFolder, 'sidecar.json');
        if (!existsSync(scJsonPath)) continue;
        const sc = parseJsonc(readFileSync(scJsonPath, 'utf8'));
        inspectSidecarManifest(sc, scFolder);
      }
    } catch {
      /* ignore */
    }
  }

  // Fallback: optional root `sidecars.json` (array or `{ sidecars: [...] }` referencing relative subdirs/sidecar.json)
  const rootSidecarsJsonPath = join(fullDir, 'sidecars.json');
  if (!hasSidecarPane && existsSync(rootSidecarsJsonPath)) {
    try {
      const parsed = parseJsonc(readFileSync(rootSidecarsJsonPath, 'utf8'));
      const entries = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.sidecars)
          ? parsed.sidecars
          : [];
      const isWithinPluginRoot = (target) => isPathInsideDir(absPluginRoot, target);

      for (const item of entries) {
        if (hasSidecarPane) break;
        if (typeof item === 'string') {
          const rel = item.trim();
          if (!rel) continue;
          const resolved = resolve(absPluginRoot, rel);
          if (!isWithinPluginRoot(resolved)) continue;
          const scJsonPath = resolved.toLowerCase().endsWith('.json') ? resolved : join(resolved, 'sidecar.json');
          if (!existsSync(scJsonPath)) continue;
          const sc = parseJsonc(readFileSync(scJsonPath, 'utf8'));
          const parentFolder = basename(dirname(scJsonPath));
          const folderName =
            parentFolder && resolve(dirname(scJsonPath)) !== absPluginRoot
              ? parentFolder
              : basename(scJsonPath, '.json');
          inspectSidecarManifest(sc, folderName);
        } else if (item && typeof item === 'object') {
          const relRef = String(
            item.sidecarJson || item.manifest || item.config || item.path || item.dir || item.folder || '',
          ).trim();
          if (relRef && !item.ui_config) {
            const resolved = resolve(absPluginRoot, relRef);
            if (!isWithinPluginRoot(resolved)) continue;
            const scJsonPath = resolved.toLowerCase().endsWith('.json') ? resolved : join(resolved, 'sidecar.json');
            if (!existsSync(scJsonPath)) continue;
            const sc = parseJsonc(readFileSync(scJsonPath, 'utf8'));
            const explicitFolder = String(item.sidecarFolder || item.folder || item.id || item.name || '').trim();
            const parentFolder = basename(dirname(scJsonPath));
            const folderName =
              explicitFolder ||
              (parentFolder && resolve(dirname(scJsonPath)) !== absPluginRoot
                ? parentFolder
                : basename(scJsonPath, '.json'));
            inspectSidecarManifest(sc, folderName);
          } else {
            const folderName = String(item.sidecarFolder || item.folder || item.id || item.name || '').trim();
            inspectSidecarManifest(item, folderName);
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 5. MCP Config: Native (`mcp_config.json`) OR Agent Plugins 1.0.0/1.1.0 (`mcp.json` + `com.google.antigravity/mcp_config.json` overlay)
  const nativeMcpPath = join(fullDir, 'mcp_config.json');
  const portableMcpPath = join(fullDir, 'mcp.json');
  const overlayMcpPath = join(fullDir, 'com.google.antigravity', 'mcp_config.json');
  const PORTABLE_MCP_TYPES = new Set(['stdio', 'streamable-http', 'http', 'sse']);

  let usePortableMcp = false;
  let preParsedPortableMcp = null;
  if (isPortableSpec && existsSync(portableMcpPath)) {
    usePortableMcp = true;
  } else if (!existsSync(nativeMcpPath) && existsSync(portableMcpPath)) {
    try {
      const parsedCand = parseJsonc(readFileSync(portableMcpPath, 'utf8'));
      const candServers =
        parsedCand?.mcpServers && typeof parsedCand.mcpServers === 'object' ? parsedCand.mcpServers : {};
      const hasPortableSchema = isAgentPluginsSchema(parsedCand?.$schema);
      const hasPortableTransportType = Object.values(candServers).some(
        (srv) => srv && typeof srv.type === 'string' && PORTABLE_MCP_TYPES.has(srv.type.trim().toLowerCase()),
      );
      if (hasPortableSchema || hasPortableTransportType) {
        usePortableMcp = true;
        preParsedPortableMcp = parsedCand;
      }
    } catch {
      /* ignore non-portable/malformed mcp.json */
    }
  }

  const mcpConfigPath = usePortableMcp ? portableMcpPath : nativeMcpPath;
  const hasMcp = usePortableMcp ? existsSync(portableMcpPath) : existsSync(nativeMcpPath);
  const mcpServerKeys = [];
  const mcpServers = [];
  const mcpRemoteDomains = new Set();
  let hasMcpStdio = false;
  let hasMcpRemote = false;

  if (hasMcp) {
    try {
      const parsed = preParsedPortableMcp || parseJsonc(readFileSync(mcpConfigPath, 'utf8'));
      const baseServers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {};
      let overlayServers = {};
      if (usePortableMcp && existsSync(overlayMcpPath)) {
        try {
          const overlayParsed = parseJsonc(readFileSync(overlayMcpPath, 'utf8'));
          if (overlayParsed?.mcpServers && typeof overlayParsed.mcpServers === 'object') {
            overlayServers = overlayParsed.mcpServers;
          }
        } catch {
          /* ignore malformed overlay */
        }
      }
      for (const [serverKey, rawCfg] of Object.entries(baseServers)) {
        if (!rawCfg || typeof rawCfg !== 'object') continue;
        // Overlay merges Antigravity-specific fields onto servers declared in mcp.json (transport stays authoritative in mcp.json)
        const overlayCfg =
          usePortableMcp && overlayServers[serverKey] && typeof overlayServers[serverKey] === 'object'
            ? overlayServers[serverKey]
            : null;
        const cfg = overlayCfg ? { ...overlayCfg, ...rawCfg } : rawCfg;
        mcpServerKeys.push(serverKey);
        const namespaced = manifestName ? `${manifestName}_${serverKey}` : serverKey;
        mcpServers.push(namespaced);

        const transportType = typeof cfg?.type === 'string' ? cfg.type.trim().toLowerCase() : '';
        const remoteUrl = cfg?.serverUrl || cfg?.url || cfg?.httpUrl || '';
        if (
          transportType === 'streamable-http' ||
          (typeof remoteUrl === 'string' && /^https?:\/\//i.test(remoteUrl))
        ) {
          hasMcpRemote = true;
          if (typeof remoteUrl === 'string' && /^https?:\/\//i.test(remoteUrl)) {
            try {
              mcpRemoteDomains.add(new URL(remoteUrl).hostname.toLowerCase());
            } catch {
              /* ignore invalid url */
            }
          }
        }
        if (transportType === 'stdio' || (typeof cfg?.command === 'string' && cfg.command.trim())) {
          hasMcpStdio = true;
        }
        const vars = Array.isArray(rawCfg?.variables)
          ? rawCfg.variables
          : Array.isArray(overlayCfg?.variables)
            ? overlayCfg.variables
            : [];
        if (vars.length > 0) {
          reviewReasons.add('mcp-variables');
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 5b. Static MCP Apps detection (`text/html;profile=mcp-app`, `ui://`, `com.google.antigravity/ui`)
  const hasMcpApp = hasMcp && detectLocalMcpAppMarkers(fullDir, dirName, manifestName);

  // 6. Lifecycle Hooks (`hooks.json`: native named hook groups AND Agent Plugins 1.1.0 portable `hooks: { UserPromptSubmit, ... }`)
  const hooksPath = join(fullDir, 'hooks.json');
  const hasHooks = existsSync(hooksPath);
  const hookEvents = new Set();
  if (hasHooks) {
    try {
      const parsed = parseJsonc(readFileSync(hooksPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [topKey, topVal] of Object.entries(parsed)) {
          if (HOOK_META_KEYS.has(topKey)) continue;
          if (Array.isArray(topVal)) {
            hookEvents.add(topKey);
          } else if (topVal && typeof topVal === 'object') {
            if (topVal.enabled === false) continue;
            for (const [eventKey, eventVal] of Object.entries(topVal)) {
              if (HOOK_META_KEYS.has(eventKey)) continue;
              if (Array.isArray(eventVal)) hookEvents.add(eventKey);
            }
          }
        }
      }
    } catch {
      /* ignore */
    }
    if (hookEvents.size > 0) {
      reviewReasons.add('local-hooks');
    }
  }

  // 7. Native Themes (`themes/*.json`)
  const { themes, themesPreview, themeErrors } = scanLocalThemes(fullDir, { fileSizes });
  const hasNativeTheme = themes.length > 0;

  // 8. Host enhancement hints (CDP / app-asar)
  const hostEnhancementKind = detectLocalHostEnhancementKinds(fullDir, dirName, manifestName, receipt);

  // 9. Local Chinese README presence
  const hasLocalReadmeZh = LOCAL_ZH_README_CANDIDATES.some((rel) => existsSync(join(fullDir, rel)));

  // Assemble local capability profile
  const badges = [];
  const hasSkillsOrAgents = skills.length > 0 || agents.length > 0;
  const isPureDeclarative =
    hasSkillsOrAgents &&
    !hasNativeTheme &&
    !hasRules &&
    !hasSidecarUi &&
    !hasScheduledAutomation &&
    !hasMcpStdio &&
    !hasMcpRemote &&
    !hasMcpApp &&
    !hasHooks &&
    hostEnhancementKind.length === 0;

  if (isPureDeclarative) badges.push('declarative-only');
  if (hasNativeTheme) badges.push('native-theme');
  if (hasRules) badges.push('global-rules');
  if (hasSidecarUi) badges.push('sidecar-ui');
  if (hasScheduledAutomation) badges.push('scheduled-automation');
  if (hasMcpStdio) badges.push('mcp-stdio');
  if (hasMcpRemote) badges.push('mcp-remote');
  if (hasMcpApp) badges.push('mcp-app');
  if (hasHooks) badges.push('lifecycle-hooks');
  if (hostEnhancementKind.length > 0 || (receipt?.grantedCapabilities?.badges || []).includes('host-enhancement')) {
    badges.push('host-enhancement');
  }

  const capabilities = {
    badges: [...new Set(badges)],
    rulesEstimatedTokens: hasRules ? Math.ceil(totalRuleBytes / 4) : 0,
    mcpServers: mcpServers.sort(),
    mcpRemoteDomains: [...mcpRemoteDomains].sort(),
    hookEvents: [...hookEvents].sort(),
    hostEnhancementKind,
    themesPreview,
    reviewReasons: [...reviewReasons].sort(),
  };

  return {
    skills,
    agents,
    agentEntries,
    hasRules,
    hasSidecarUi,
    hasScheduledAutomation,
    hasSidecarPane,
    hasMcp,
    hasMcpApp,
    mcpConfigPath,
    mcpServerKeys,
    hasHooks,
    hasNativeTheme,
    themes,
    themesPreview,
    themeErrors,
    reviewReasons: capabilities.reviewReasons,
    hostEnhancementKind,
    hasLocalReadmeZh,
    capabilities,
  };
}

export function localUninstallKey(path, manifest, receipt) {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!st) return '';
  return createHash('sha256').update(JSON.stringify([
    path, String(st.dev), String(st.ino), String(st.birthtimeNs), manifest, receipt,
  ])).digest('hex');
}

function scanSinglePluginFolder(
  parentDir,
  dirName,
  scope,
  enabledByDir,
  { parkedByMarket = false, linkInfoOverride = null } = {},
) {
  const fullDir = join(parentDir, dirName);
  const { isSymlink, realPath, lstat: lst } =
    typeof linkInfoOverride === 'function'
      ? linkInfoOverride(parentDir, dirName) || isDirectorySymlinkOrJunction(parentDir, dirName)
      : isDirectorySymlinkOrJunction(parentDir, dirName);
  if (!lst) return null;
  if (!lst.isDirectory() && !isSymlink) return null;

  const resolvedManifest = resolvePluginManifestPath(fullDir);
  if (!resolvedManifest) return null;
  const { manifestPath } = resolvedManifest;

  let manifest = { name: dirName };
  try {
    const parsed = parseJsonc(readFileSync(manifestPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    manifest = parsed;
  } catch {
    manifest = { name: dirName };
  }

  let receipt = null;
  const receiptPath = join(fullDir, '.agy-market-receipt.json');
  if (existsSync(receiptPath)) {
    try {
      receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    } catch {
      receipt = null;
    }
  }

  const manifestName = String(manifest.name || dirName);
  const displayName = String(manifest.displayName || manifest.display_name || manifest.name || dirName);
  const components = scanLocalPluginComponents(fullDir, dirName, manifestName, receipt, manifest);
  if (components.hasSidecarPane && !components.hasSidecarPane.title) {
    components.hasSidecarPane.title = displayName;
  }

  const explicitEnabled = enabledByDir.get(dirName);
  const hostDisabled = explicitEnabled === false;
  const enabled = parkedByMarket ? false : explicitEnabled !== undefined ? explicitEnabled : manifest.disabled !== true;

  let toggleDisabledReason = '';
  if (samePluginName(dirName, PLUGIN_ID)) {
    toggleDisabledReason = 'self';
  } else if (scope === 'workspace') {
    toggleDisabledReason = 'workspace';
  } else if (scope === 'builtin') {
    toggleDisabledReason = 'builtin';
  } else if (hostDisabled) {
    toggleDisabledReason = 'host-disabled';
  }
  const canToggle = scope === 'global' && !samePluginName(dirName, PLUGIN_ID) && !hostDisabled;

  const uninstallDisabledReason =
    samePluginName(dirName, PLUGIN_ID)
      ? 'self'
      : scope === 'workspace'
        ? 'workspace'
        : scope === 'builtin'
          ? 'builtin'
          : '';
  const canUninstall = scope === 'global' && !samePluginName(dirName, PLUGIN_ID);

  const activation = classifyActivationRequirement(components.capabilities, { installedDir: dirName });

  const hasGitDir = existsSync(join(fullDir, '.git'));
  const isGitManaged = Boolean(!receipt && hasGitDir);

  const receiptVersion = receipt?.installedVersion ? String(receipt.installedVersion).trim() : '';
  const manifestVersion = manifest.version ? String(manifest.version).trim() : '';
  const declaredVersion = manifestVersion;
  const hasDeclaredVersion = Boolean(receiptVersion || declaredVersion);
  const unmanagedReason = isGitManaged ? 'git-clone' : !receipt && !hasDeclaredVersion ? 'no-version' : null;
  const localSource = resolveLocalPluginSource(fullDir, manifest, receipt);
  const favoriteKey = localCopyFavoriteKey(scope, dirName, fullDir, manifestName, localSource, receipt);
  // Complete old receipts from declared metadata without changing their saved bookmark key.
  if (receipt && !receipt.pluginRoot && localSource.repositoryUrl && localSource.repositoryRoot === undefined) {
    const declared = resolveLocalPluginSource(fullDir, manifest, null);
    if (!declared.inferredRepository && declared.repositoryUrl === normalizeRepoUrl(receipt.repositoryUrl || localSource.repositoryUrl)) {
      localSource.repositoryRoot = declared.repositoryRoot;
    }
  }
  // Older GitHub installs recorded the repository tag as the component version.
  const githubChild = (receipt?.githubSource || receipt?.track === 'github-url') &&
    normalizePluginRoot(receipt.pluginRoot || localSource.repositoryRoot) !== '.';
  const legacyRepoTagVersion = Boolean(githubChild && parseSemver(receipt?.gitTag) && parseSemver(manifestVersion) &&
    compareSemver(receipt.gitTag, receiptVersion) === 0 && compareSemver(receiptVersion, manifestVersion) > 0);
  const useManifest = legacyRepoTagVersion || (parseSemver(manifestVersion) && parseSemver(receiptVersion) &&
    compareSemver(manifestVersion, receiptVersion) > 0);
  const resolvedVersion = useManifest ? manifestVersion : String(receipt?.installedVersion || manifest.version || '0.0.0');
  return {
    dir: dirName,
    favoriteKey,
    ...(canUninstall ? { uninstallKey: localUninstallKey(fullDir, manifest, receipt) } : {}),
    path: fullDir,
    ...(isSymlink ? { realPath } : {}),
    scope, // 'global' | 'workspace' | 'builtin'
    isSymlink,
    isGitManaged,
    hasDeclaredVersion,
    unmanagedReason,
    name: manifestName,
    displayName,
    description: String(manifest.description || ''),
    version: resolvedVersion,
    ...(legacyRepoTagVersion ? { legacyRepoTagVersion: true } : {}),
    author: normalizeAuthorDisplay(manifest.author),
    logo: typeof manifest.logo === 'string' ? manifest.logo.trim().replace(/\\/g, '/').replace(/^\.\/+/, '') : '',
    ...localSource,
    enabled,
    parkedByMarket: Boolean(parkedByMarket),
    hostDisabled,
    canToggle,
    toggleDisabledReason,
    canUninstall,
    uninstallDisabledReason,
    hasMcp: components.hasMcp,
    mcpConfigPath: components.mcpConfigPath,
    mcpServerKeys: components.mcpServerKeys,
    hasHooks: components.hasHooks,
    hasRules: components.hasRules,
    hasNativeTheme: components.hasNativeTheme,
    skills: components.skills,
    agents: components.agents,
    agentEntries: components.agentEntries,
    hostEnhancementKind: components.hostEnhancementKind,
    hasLocalReadmeZh: components.hasLocalReadmeZh,
    capabilities: components.capabilities,
    activation,
    sidecarPane: components.hasSidecarPane,
    customizationUri: `customization://${dirName}`,
    receipt,
  };
}

/**
 * Scans global `~/.gemini/config/plugins/*`, optional parked `${dataDir}/disabled-plugins/*`,
 * active workspaces `.agents/plugins/*`, optional builtin plugins dir, and user `mcp_config.json`
 * without touching LS RPCs or mutating `config.json`.
 */
const localInventoryCache = new Map(); // cacheKey -> { cachedAtMs, signature, value }

export function invalidateLocalInventoryCache() {
  localInventoryCache.clear();
}

function statSignature(targetPath, useLstat = false) {
  try {
    const st = useLstat ? lstatSync(targetPath) : statSync(targetPath);
    return `${st.mtimeMs}:${st.size}:${st.isSymbolicLink?.() ? 1 : 0}`;
  } catch {
    return '-';
  }
}

function appendRootInventorySignature(parts, rootDir, label) {
  if (!rootDir || !existsSync(rootDir)) {
    parts.push(`${label}:0`);
    return;
  }
  parts.push(`${label}:${statSignature(rootDir)}`);
  let entries;
  try {
    entries = readdirSync(rootDir).sort();
  } catch {
    return;
  }
  for (const d of entries) {
    const full = join(rootDir, d);
    parts.push(
      d,
      statSignature(full, true),
      statSignature(join(full, '.antigravity-plugin', 'plugin.json')),
      statSignature(join(full, 'plugin.json')),
      statSignature(join(full, 'package.json')),
      statSignature(join(full, '.agy-market-receipt.json')),
      statSignature(join(full, 'hooks.json')),
      statSignature(join(full, 'hooks', 'hooks.json')),
      statSignature(join(full, 'mcp_config.json')),
      statSignature(join(full, 'mcp.json')),
      statSignature(join(full, 'com.google.antigravity', 'mcp_config.json')),
      statSignature(join(full, 'themes')),
      statSignature(join(full, 'sidecars')),
      statSignature(join(full, '.git')),
    );
  }
}

function computeInventorySignature({
  configDir,
  globalPluginsDir,
  disabledPluginsDir,
  workspaceRoots,
  builtinPluginsDir,
}) {
  const parts = [
    statSignature(join(configDir, 'config.json')),
    statSignature(join(configDir, 'plugins.json')),
    statSignature(join(configDir, 'mcp_config.json')),
  ];
  appendRootInventorySignature(parts, globalPluginsDir, 'g');
  appendRootInventorySignature(parts, disabledPluginsDir, 'd');
  for (const wsRoot of workspaceRoots) {
    appendRootInventorySignature(parts, join(wsRoot, '.agents', 'plugins'), `wa:${wsRoot}`);
    appendRootInventorySignature(parts, join(wsRoot, '.agent', 'plugins'), `wb:${wsRoot}`);
  }
  appendRootInventorySignature(parts, builtinPluginsDir, 'b');
  return parts.join('|');
}

export function scanLocalPluginInventory({
  configDir = resolveAntigravityConfigDir(),
  pluginsDir = '',
  dataDir = '',
  workspaceUris = [],
  builtinPluginsDir = '',
  linkInfoOverride = null,
  bypassCache = false,
  catalogPlugins = [],
} = {}) {
  const resolvedConfigDir = resolve(configDir);
  const globalPluginsDir = pluginsDir ? resolve(pluginsDir) : resolvePluginsDir(resolvedConfigDir);
  const disabledPluginsDir = dataDir && isHostPluginsDir(globalPluginsDir, resolvedConfigDir) ? resolveDisabledPluginsDir(dataDir) : '';
  const resolvedBuiltinDir = builtinPluginsDir ? resolve(builtinPluginsDir) : '';
  const workspaceRoots = [];
  for (const uri of workspaceUris || []) {
    const wsRoot = typeof uri === 'string' && uri.startsWith('file://') ? fileUriToLocalPath(uri) : uri;
    if (wsRoot) workspaceRoots.push(wsRoot);
  }

  const canCache = !bypassCache && typeof linkInfoOverride !== 'function';
  const cacheKey = canCache
    ? JSON.stringify([resolvedConfigDir, globalPluginsDir, disabledPluginsDir, workspaceRoots, resolvedBuiltinDir])
    : '';
  const nowMs = Date.now();
  let currentSig = '';
  if (canCache) {
    currentSig = computeInventorySignature({
      configDir: resolvedConfigDir,
      globalPluginsDir,
      disabledPluginsDir,
      workspaceRoots,
      builtinPluginsDir: resolvedBuiltinDir,
    });
    const hit = localInventoryCache.get(cacheKey);
    if (hit && nowMs - hit.cachedAtMs < LOCAL_INVENTORY_CACHE_TTL_MS && hit.signature === currentSig) {
      return {
        ...hit.value,
        installed: hit.value.installed.map(loc => resolveCatalogPluginRoot(loc, catalogPlugins)),
        userMcpServerNames: new Set(hit.value.userMcpServerNames),
      };
    }
  }

  const enabledByDir = readHostEnabledMapReadOnly(resolvedConfigDir);
  const installed = [];
  const seenGlobalDirs = new Set();

  if (existsSync(globalPluginsDir)) {
    for (const d of readdirSync(globalPluginsDir).sort()) {
      const item = scanSinglePluginFolder(globalPluginsDir, d, 'global', enabledByDir, {
        parkedByMarket: false,
        linkInfoOverride,
      });
      if (item) {
        installed.push(item);
        seenGlobalDirs.add(d);
      }
    }
  }

  if (disabledPluginsDir && existsSync(disabledPluginsDir)) {
    for (const d of readdirSync(disabledPluginsDir).sort()) {
      if (seenGlobalDirs.has(d)) continue;
      const item = scanSinglePluginFolder(disabledPluginsDir, d, 'global', enabledByDir, { parkedByMarket: true });
      if (item) {
        installed.push(item);
        seenGlobalDirs.add(d);
      }
    }
  }

  for (const wsRoot of workspaceRoots) {
    for (const rel of ['.agents/plugins', '.agent/plugins']) {
      const wsPlugDir = join(wsRoot, rel);
      if (!existsSync(wsPlugDir)) continue;
      for (const d of readdirSync(wsPlugDir).sort()) {
        const item = scanSinglePluginFolder(wsPlugDir, d, 'workspace', enabledByDir, { parkedByMarket: false });
        if (item) installed.push(item);
      }
    }
  }

  if (resolvedBuiltinDir && existsSync(resolvedBuiltinDir)) {
    for (const d of readdirSync(resolvedBuiltinDir).sort()) {
      const item = scanSinglePluginFolder(resolvedBuiltinDir, d, 'builtin', enabledByDir, { parkedByMarket: false });
      if (item) installed.push(item);
    }
  }

  const userMcpServerNames = new Set();
  const userMcpPath = join(resolvedConfigDir, 'mcp_config.json');
  if (existsSync(userMcpPath)) {
    try {
      const mcp = parseJsonc(readFileSync(userMcpPath, 'utf8'));
      for (const k of Object.keys(mcp?.mcpServers || {})) userMcpServerNames.add(k);
    } catch {
      /* ignore */
    }
  }

  const result = {
    configDir: resolvedConfigDir,
    globalPluginsDir,
    disabledPluginsDir,
    installed,
    userMcpServerNames,
  };

  if (canCache) {
    if (localInventoryCache.size >= 16) {
      const oldestKey = localInventoryCache.keys().next().value;
      if (oldestKey !== undefined) localInventoryCache.delete(oldestKey);
    }
    localInventoryCache.set(cacheKey, {
      cachedAtMs: nowMs,
      signature: currentSig,
      value: {
        ...result,
        installed: [...installed],
        userMcpServerNames: new Set(userMcpServerNames),
      },
    });
  }

  return catalogPlugins.length ? { ...result, installed: installed.map(loc => resolveCatalogPluginRoot(loc, catalogPlugins)) } : result;
}

// Old manual root installs used the repository slug as both directory and manifest name.
// Require the root entry's full catalog identity; sharing a repository URL is not enough.
function isLegacyRepoRoot(loc, repoUrl, id, root) {
  if (!loc || loc.scope !== 'global' || loc.receipt || loc.isGitManaged || loc.isSymlink ||
      loc.repositoryRoot !== '.' || loc.inferredRepository || samePluginName(loc.dir, PLUGIN_ID) || loc.dir !== loc.name || !repoUrl || loc.repositoryUrl !== repoUrl ||
      normalizePluginRoot(root) !== '.') return false;
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(repoUrl);
  return Boolean(match && loc.name.toLowerCase() === match[2] && id === `${match[1]}__${match[2]}`);
}

// Only fill an omitted path. Explicit local paths, conflicting metadata and receipts take precedence.
export function resolveCatalogPluginRoot(loc, catalogPlugins) {
  if (!loc?.implicitRepositoryRoot || !catalogPlugins.length) return loc;
  const roots = new Set();
  for (const plugin of catalogPlugins) {
    if (normalizeRepoUrl(plugin.repository?.url) !== loc.repositoryUrl) continue;
    const root = normalizePluginRoot(plugin.repository?.pluginRoot);
    if (samePluginName(plugin.canonicalName, loc.name) || isLegacyRepoRoot(loc, loc.repositoryUrl, plugin.id, root)) roots.add(root);
  }
  if (!roots.size) return loc;
  return { ...loc, repositoryRoot: roots.size === 1 ? [...roots][0] : null, implicitRepositoryRoot: false };
}

export function samePluginName(a, b) {
  return typeof a === 'string' && typeof b === 'string' &&
    ((process.platform === 'win32' || (process.platform === 'darwin' && a.toLowerCase() === PLUGIN_ID && b.toLowerCase() === PLUGIN_ID)) ? a.toLowerCase() === b.toLowerCase() : a === b);
}

export function matchesInstalledSource(loc, plugin, installed = [], allowLegacyRename = true) {
  const repo = plugin?.repository;
  if (!loc || !plugin) return false;
  if ((samePluginName(loc.dir, PLUGIN_ID) || samePluginName(loc.name, PLUGIN_ID)) && plugin.id !== SELF_CATALOG_ID) return false;
  const root = normalizePluginRoot(repo?.pluginRoot);
  if (loc.receipt) {
    const rec = loc.receipt;
    const installedRoot = rec.pluginRoot || loc.repositoryRoot;
    if (installedRoot === null || normalizePluginRoot(installedRoot) !== root) return false;
    const localId = Number(rec.repositoryId);
    const catalogId = Number(repo?.repositoryId);
    // Track 2 derives its entry ID from owner/repo, which can change on transfer.
    if (rec.id !== plugin.id) {
      return rec.track === 'unverified' && plugin._track === 'unverified' &&
        rec.id !== SELF_CATALOG_ID && plugin.id !== SELF_CATALOG_ID &&
        Number.isSafeInteger(localId) && localId > 0 && localId === catalogId;
    }
    if (localId > 0 && catalogId > 0) return localId === catalogId;
    const installedUrl = normalizeRepoUrl(rec.repositoryUrl || (!loc.inferredRepository && loc.repositoryUrl));
    return Boolean(installedUrl && installedUrl === normalizeRepoUrl(repo?.url));
  }
  // README references and homepages can point to a dependency or an upstream
  // example. They are display hints, not evidence that this directory is owned.
  if (loc.inferredRepository) return false;
  const url = normalizeRepoUrl(repo?.url);
  if (!url || loc.repositoryUrl !== url || (loc.repositoryRoot !== undefined && loc.repositoryRoot !== root)) return false;
  if (samePluginName(loc.name, plugin.canonicalName)) return true;
  return allowLegacyRename && !samePluginName(plugin.canonicalName, PLUGIN_ID) && isLegacyRepoRoot(loc, url, plugin.id, root) &&
    !installed.some(other => other !== loc && (samePluginName(other.name, plugin.canonicalName) || samePluginName(other.dir, plugin.canonicalName)));
}

export function findCatalogEntryForLocal(loc, plugins = [], installed = []) {
  if (!loc) return null;
  return plugins.find(plugin => matchesInstalledSource(loc, plugin, installed)) ||
    ((samePluginName(loc.dir, PLUGIN_ID) || samePluginName(loc.name, PLUGIN_ID)) && plugins.find(plugin => plugin.id === SELF_CATALOG_ID)) || null;
}

export function legacyDuplicateResult(dir, successorDir) {
  return { ok: false, status: 'LEGACY_DUPLICATE', errorCode: 'ERR_LEGACY_DUPLICATE', dir, successorDir,
    error: `请核对旧目录 ${dir}，市场托管副本为 ${successorDir}。` };
}

export function findManagedSuccessor(loc, installed) {
  if (!loc || loc.receipt || loc.scope !== 'global') return null;
  return installed.find(other => other.scope === 'global' && other.dir !== loc.dir &&
    other.receipt?.scopedRewriteApplied && other.receipt.repositoryUrl &&
    isLegacyRepoRoot(loc, normalizeRepoUrl(other.receipt.repositoryUrl), other.receipt.id, other.receipt.pluginRoot)) || null;
}

/**
 * Resolves exact install target & collision strategy for `plugin` against `inventory`.
 * `conflictStrategy`: `'prompt'` (default) | `'isolate'` | `'replace'`
 */
export function resolveInstallPreflight(plugin, inventory, { conflictStrategy = 'prompt', preferredDir = '', requireExistingDir = false, allowLegacyRename = true } = {}) {
  const canonicalName = String(plugin.canonicalName || '').trim();
  if (
    !canonicalName ||
    canonicalName === '.' ||
    canonicalName === '..' ||
    canonicalName.includes('/') ||
    canonicalName.includes('\\') ||
    canonicalName.includes('..') ||
    /[\x00-\x1f<>:"|?*]/.test(canonicalName)
  ) {
    throw new Error(
      `ERR_INVALID_CANONICAL_NAME: Plugin "${plugin?.id || ''}" lacks a safe canonicalName ("${plugin?.canonicalName || ''}")`,
    );
  }
  const ownerFromId = String(plugin.id || '').includes('__') ? plugin.id.split('__')[0] : 'community';
  const scopedName = plugin.scopedName || toScopedPluginName(ownerFromId, canonicalName);

  // 1. Check if SAME plugin is already installed locally (active OR parked in `disabled-plugins/<dir>`)
  const sameSourceMatches = (inventory.installed || []).filter(loc =>
    loc.scope === 'global' && matchesInstalledSource(loc, plugin, inventory.installed, allowLegacyRename));
  const normPreferredDir = String(preferredDir || '').trim();
  if (requireExistingDir && normPreferredDir) {
    const requested = inventory.installed.find(loc => loc.scope === 'global' && samePluginName(loc.dir, normPreferredDir));
    if (!requested) throw new Error(`ERR_UPDATE_TARGET_MISMATCH: Installed directory "${normPreferredDir}" was not found.`);
    if ((samePluginName(requested.dir, PLUGIN_ID) || samePluginName(requested.name, PLUGIN_ID)) && plugin.id !== SELF_CATALOG_ID) {
      throw new Error(`ERR_CANNOT_REPLACE_SELF: Foreign plugin "${plugin.id}" cannot overwrite "${PLUGIN_ID}".`);
    }
    const successor = findManagedSuccessor(requested, inventory.installed);
    if (successor) {
      const result = legacyDuplicateResult(requested.dir, successor.dir);
      throw Object.assign(new Error(result.errorCode + ' ' + result.error), { result });
    }
    if (!sameSourceMatches.includes(requested)) {
      throw new Error(`ERR_UPDATE_TARGET_MISMATCH: Cannot safely update "${normPreferredDir}" in place.`);
    }
  }
  if (requireExistingDir && !sameSourceMatches.length) {
    throw new Error(`ERR_UPDATE_TARGET_MISMATCH: No installed directory matches "${plugin.id}".`);
  }
  const sameSource =
    (normPreferredDir && sameSourceMatches.find((loc) => samePluginName(loc.dir, normPreferredDir))) ||
    sameSourceMatches.find(loc => loc.receipt?.id === plugin.id) ||
    sameSourceMatches.find(loc => loc.receipt) ||
    sameSourceMatches[0] ||
    null;

  if (sameSource) {
    const isScoped = Boolean(sameSource.receipt?.scopedRewriteApplied) || samePluginName(sameSource.dir, scopedName);
    const effectiveScopedName = sameSource.receipt?.effectivePluginName || sameSource.dir || scopedName;
    return {
      action: 'update',
      targetDir: sameSource.dir,
      effectivePluginName: isScoped ? effectiveScopedName : canonicalName,
      applyScopedRewrite: isScoped,
      existingInstall: {
        ...sameSource,
        currentlyParked: Boolean(sameSource.parkedByMarket),
      },
      conflict: null,
    };
  }

  function planScopedInstall(conflict = null) {
    const occupied = (inventory.installed || []).find(loc =>
      samePluginName(loc.dir, scopedName) || samePluginName(loc.name, scopedName));
    return {
      action: occupied ? 'scoped-target-occupied' : 'install-scoped',
      targetDir: scopedName,
      effectivePluginName: scopedName,
      applyScopedRewrite: true,
      existingInstall: null,
      conflict: occupied || conflict,
    };
  }

  if (plugin.forceScopedInstall) return planScopedInstall();

  // 3. Check for collision on `dir === canonicalName` OR `manifest.name === canonicalName` across global/workspace/builtin
  let conflicting = (inventory.installed || []).find(
    loc => samePluginName(loc.dir, canonicalName) || samePluginName(loc.name, canonicalName),
  );
  if (!conflicting && [inventory.globalPluginsDir, inventory.disabledPluginsDir].some(
    root => root && lstatSync(join(root, canonicalName), { throwIfNoEntry: false }),
  )) {
    conflicting = { scope: 'global', dir: canonicalName, name: canonicalName, displayName: canonicalName, unidentified: true };
  }

  if (!conflicting) {
    return {
      action: 'install-native',
      targetDir: canonicalName,
      effectivePluginName: canonicalName,
      applyScopedRewrite: false,
      existingInstall: null,
      conflict: null,
    };
  }

  const isForeignSelfCollision =
    (samePluginName(conflicting.dir, PLUGIN_ID) || samePluginName(conflicting.name, PLUGIN_ID)) && plugin.id !== SELF_CATALOG_ID;

  // 4. Foreign local/builtin collision detected!
  if (conflictStrategy === 'isolate') return planScopedInstall(conflicting);

  if (conflictStrategy === 'replace') {
    if (isForeignSelfCollision) {
      throw new Error(
        `ERR_CANNOT_REPLACE_SELF: Foreign plugin "${plugin.id}" cannot overwrite "${PLUGIN_ID}"; choose isolated install (${scopedName}) instead`,
      );
    }
    if (conflicting.unidentified) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: Cannot replace unidentified local directory "${canonicalName}".`);
    }
    if (conflicting.scope !== 'global') {
      throw new Error(
        `ERR_CANNOT_REPLACE_NON_GLOBAL: Conflicting plugin "${conflicting.dir}" has scope="${conflicting.scope}"; choose isolated install (${scopedName}) instead`,
      );
    }
    return {
      action: 'replace-local',
      targetDir: conflicting.dir,
      effectivePluginName: canonicalName,
      applyScopedRewrite: false,
      existingInstall: {
        ...conflicting,
        currentlyParked: Boolean(conflicting.parkedByMarket),
      },
      conflict: conflicting,
    };
  }

  const choices = ['isolate'];
  if (conflicting.scope === 'global' && !isForeignSelfCollision && !conflicting.unidentified) choices.push('replace');

  return {
    action: 'conflict-prompt',
    targetDir: scopedName,
    effectivePluginName: scopedName,
    applyScopedRewrite: true,
    existingInstall: null,
    conflict: conflicting,
    scopedFallbackName: scopedName,
    choices,
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Applies Layer-2 `<owner>--<slug>` scoped rewrite inside `stagingBundleDir`:
 *   - Aligns `plugin.json.name = scopedName` and preserves original human title in `displayName`.
 *   - Rewrites `customization://<old>` and `sidecar://<old>/` protocol links in `.md` files.
 *   - Scans `.js`/`.mjs`/`.cjs`/`hooks.json` for hardcoded bare references and emits non-blocking compatibility notes.
 */
export function applyScopedIsolationRewrite(stagingBundleDir, { canonicalName, scopedName, fallbackDisplayName = '', writeText = writeFileSync }) {
  const absRoot = resolve(stagingBundleDir);
  const dotManifestPath = join(absRoot, '.antigravity-plugin', 'plugin.json');
  const rootManifestPath = join(absRoot, 'plugin.json');
  const hasDotManifest = existsSync(dotManifestPath);
  const hasRootManifest = existsSync(rootManifestPath);
  const primaryManifestPath = hasDotManifest ? dotManifestPath : rootManifestPath;
  if (!lstatSync(primaryManifestPath).isFile()) {
    throw new Error('ERR_MANIFEST_INVALID: Expected a regular plugin.json');
  }
  const rawManifest = parseJsonc(readFileSync(primaryManifestPath, 'utf8'));
  const oldName = String(rawManifest.name || canonicalName || '').trim();

  const nextManifest = sanitizeNativePluginManifest({
    ...rawManifest,
    name: scopedName,
    displayName: rawManifest.displayName || rawManifest.display_name || fallbackDisplayName || oldName,
  });
  // Never inject `"disabled": true` — preserve one-click immediate activation!
  delete nextManifest.disabled;

  const serializedManifest = `${JSON.stringify(nextManifest, null, 2)}\n`;
  if (hasDotManifest) {
    if (!lstatSync(dotManifestPath).isFile()) {
      throw new Error('ERR_MANIFEST_INVALID: Expected a regular .antigravity-plugin/plugin.json');
    }
    writeText(dotManifestPath, serializedManifest, 'utf8');
  }
  if (hasRootManifest || !hasDotManifest) {
    if (hasRootManifest && !lstatSync(rootManifestPath).isFile()) {
      throw new Error('ERR_MANIFEST_INVALID: Expected a regular plugin.json');
    }
    writeText(rootManifestPath, serializedManifest, 'utf8');
  }

  const compatibilityNotes = [];
  const oldTokens = [...new Set([oldName, canonicalName].filter(Boolean))];

  function walk(dir, relPrefix = '') {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const st of entries) {
      const entry = st.name;
      if (st.isSymbolicLink() || entry === 'node_modules' || entry === '.git') continue;
      const full = join(dir, entry);
      const rel = relPrefix ? posix.join(relPrefix, entry) : entry;
      if (st.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!st.isFile()) continue;

      if (/\.md$/i.test(entry)) {
        let md = readFileSync(full, 'utf8');
        let changed = false;
        for (const tok of oldTokens) {
          const custRe = new RegExp(`customization://${escapeRegExp(tok)}(?=[)\\s"'\`]|$)`, 'g');
          const sideRe = new RegExp(`sidecar://${escapeRegExp(tok)}/`, 'g');
          const nextMd = md.replace(custRe, `customization://${scopedName}`).replace(sideRe, `sidecar://${scopedName}/`);
          if (nextMd !== md) {
            md = nextMd;
            changed = true;
          }
        }
        if (changed) writeText(full, md, 'utf8');
      } else if (/\.(?:js|mjs|cjs)$/i.test(entry) || rel === 'hooks.json') {
        const src = readFileSync(full, 'utf8');
        for (const tok of oldTokens) {
          const hardRefRe = new RegExp(`(?:plugins|sidecar_data)[/\\\\]+${escapeRegExp(tok)}\\b`, 'i');
          if (hardRefRe.test(src)) {
            compatibilityNotes.push(
              `Scoped install (${scopedName}): "${rel}" references path "${tok}" directly; verify runtime behavior if paths are hardcoded.`,
            );
            break;
          }
        }
      }
    }
  }

  walk(absRoot);
  return { manifest: nextManifest, compatibilityNotes };
}
