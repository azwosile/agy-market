// End-to-End Plugin Installer, Vault-Parking Toggle, Conflict Fixer, T+N Capability Escalation Guard & Self-Updater (`src/installer/index.mjs`).

import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  applyScopedIsolationRewrite,
  findCatalogEntryForLocal,
  isDirectorySymlinkOrJunction,
  matchLegacyLocalFavorite,
  localUninstallKey,
  normalizeRepoUrl,
  readHostEnabledMapReadOnly,
  resolveInstallPreflight,
  resolvePluginManifestPath,
  samePluginName,
  resolveLocalPluginSource,
  scanLocalPluginComponents,
  scanLocalPluginInventory,
} from '../preflight/index.mjs';
import { classifyActivationRequirement } from '../shared/activation.mjs';
import { PLUGIN_ID, SELF_CATALOG_ID, toScopedPluginName } from '../shared/constants.mjs';
import { DIR_REMOVE_LOCK_CODES, LOCK_ERROR_CODES } from '../shared/fs-lock.mjs';
import { defaultProxyFetch } from '../shared/proxy-fetch.mjs';
import { compareSemver, parseSemver } from '../shared/semver.mjs';
import {
  assertSafePluginDir,
  isHostPluginsDir,
  resolveAntigravityConfigDir,
  resolveDisabledPluginsDir,
  resolveMarketDataDir,
  resolvePluginsDir,
} from '../shared/paths.mjs';
import {
  buildInstallReceipt,
  computeCapabilityEscalation,
  mergeCapabilityProfiles,
  normalizePluginRoot,
  makeFavoriteSource,
  parseJsonc,
  sanitizeNativePluginManifest,
  updatePrefsOnDisk,
} from '../shared/schemas.mjs';
import { isForeignMarketInstall, isOfficialMarketEntry, parseGithubRepoSlug, safeGithubCacheKey } from '../updates/index.mjs';
import { fetchVerifiedPluginTarball } from './fetch-tarball.mjs';
import {
  acquirePluginMutation, bindPendingJournalRoot, clearPendingJournal, discardPendingPluginUpdate,
  commitJournalReceipt, readJournalTargetIdentity, readPendingPluginUpdate, snapshotDigest, trackRollbackAdditions, writePendingJournal,
} from './journal.mjs';
import {
  createPreserveMatcher,
  hasLockedRemovals,
  isRetiredPluginRemnant,
  listAllRelFiles,
  recordLockedRemoval,
  recordRetiredBinaries,
  regularFileStamp,
  removeSymlinkOrJunctionOnly,
  safeRemoveDirBestEffort,
  sweepRetiredBinaries,
  syncDirectoryLockSafe,
  withLockRetrySync,
} from './sync-dir.mjs';
import { extractTarGzStreamToDir } from './tar-extract.mjs';

function resolveEffectiveFetch(fetchImpl) {
  return !fetchImpl || fetchImpl === fetch ? defaultProxyFetch : fetchImpl;
}

export function getReplacementKey(plugin, conflict) {
  if (!conflict?.path || conflict.scope !== 'global' || conflict.unidentified) return '';
  return createHash('sha256').update(JSON.stringify([
    plugin.id, plugin.repository?.url, plugin.repository?.pluginRoot || '.', plugin.distribution?.sha256,
    conflict.dir, conflict.path, conflict.realPath, conflict.parkedByMarket,
    readJournalTargetIdentity(conflict.path),
  ])).digest('hex');
}

export function getUpdateEscalation(plugin, preflight, archiveSha256 = plugin.distribution?.sha256) {
  const installed = preflight.existingInstall;
  const escalation = computeCapabilityEscalation(installed?.receipt, plugin, installed?.capabilities);
  if (!escalation.escalated) return escalation;
  const approvalKey = createHash('sha256').update(JSON.stringify([
    preflight.targetDir, installed?.version, installed?.receipt?.id || '', installed?.receipt?.sha256 || '',
    plugin.id, normalizeRepoUrl(plugin.repository?.url), plugin.repository?.repositoryId || 0, plugin.repository?.pluginRoot || '.',
    plugin.version, plugin.gitTag || '', plugin.commitSha || '', plugin.distribution?.sha256 || '',
    plugin.distribution?.commitFallbackSha256 || '', String(archiveSha256 || '').toLowerCase(),
    ...[escalation.addedBadges, escalation.addedRemoteDomains, escalation.addedHookEvents].map(items => [...items].sort()),
  ])).digest('hex');
  return { ...escalation, approvalKey };
}

const MOVE_FALLBACK_CODES = new Set(['EXDEV', 'EBUSY', 'EPERM', 'EACCES', 'EEXIST', 'ENOTEMPTY']);
const RETIRED_BINARY_RE = /\.old\.\d{10,}$/;
const NON_CRITICAL_REMNANT_DIR_RE = /(?:^|\/)(?:\.bundle-cache|\.cache|cache|logs|tmp|temp|__pycache__|\.github|docs|test|tests|examples)(?:\/|$)/i;
const MAX_INLINE_LOCKED_PATHS = 10;

function createLockedPendingDeleteError(paths, options) {
  const lockedPaths = [...new Set(
    [...paths]
      .filter((p) => typeof p === 'string' && p.length > 0)
      .map((p) => p.replace(/\\/g, '/')),
  )].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const finalPaths = lockedPaths.length > 0 ? lockedPaths : ['.'];
  const shown = finalPaths.slice(0, MAX_INLINE_LOCKED_PATHS);
  const omitted = finalPaths.length - shown.length;
  const listed = shown.map((p) => `"${p}"`).join(', ') + (omitted > 0 ? `, +${omitted} more` : '');
  const msg = `ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE: Plugin directory locked or pending deletion (${listed}). Quit and restart Antigravity completely to release background process handles, then retry.`;
  const err = options === undefined ? new Error(msg) : new Error(msg, options);
  err.code = 'ERR_PLUGIN_DIR_LOCKED_PENDING_DELETE';
  err.lockedPaths = finalPaths;
  err.restartRequired = true;
  return err;
}

function entryExistsOrLocked(p) {
  try {
    return Boolean(lstatSync(p, { throwIfNoEntry: false }));
  } catch (err) {
    // ENOENT => absent; LOCK_ERROR_CODES (including STATUS_DELETE_PENDING) and other errors => fail-closed occupied.
    return err?.code !== 'ENOENT';
  }
}

function isConfirmedAbsentOnDisk(p) {
  return !entryExistsOrLocked(p);
}

function tryLstatSync(p, options = { throwIfNoEntry: false }) {
  try {
    return { stat: lstatSync(p, options), error: null };
  } catch (err) {
    if (err?.code === 'ENOENT') return { stat: undefined, error: null };
    return { stat: undefined, error: err };
  }
}

function tryRegularFileStamp(p) {
  try {
    return regularFileStamp(p);
  } catch {
    return null;
  }
}

function tryRecordLockedRemoval(dataDir, root, filePath) {
  try {
    recordLockedRemoval(dataDir, root, filePath);
  } catch {
    /* best-effort ledger fallback when path/root is already delete-pending */
  }
}

function isPathSymlinkOrJunction(fullPath, lst = null) {
  const stat = lst || tryLstatSync(fullPath).stat;
  if (!stat) return false;
  if (stat.isSymbolicLink()) return true;
  if (process.platform === 'win32' && stat.isDirectory()) {
    const abs = resolve(fullPath);
    const parent = dirname(abs);
    if (parent !== abs) {
      return isDirectorySymlinkOrJunction(parent, basename(abs)).isSymlink;
    }
  }
  return false;
}

function allocateUniqueRetiredPath(filePath, dataDir, nowMs, preExistingSet = null, reservedInRun = null) {
  const alreadyRegistered = readRetiredBinariesSet(dataDir);
  let stamp = nowMs;
  for (;;) {
    const cand = `${filePath}.old.${stamp}`;
    const normCand = normalizeLedgerPath(cand);
    if (
      !entryExistsOrLocked(cand) &&
      !alreadyRegistered.has(normCand) &&
      !(preExistingSet && preExistingSet.has(normCand)) &&
      !(reservedInRun && reservedInRun.has(normCand))
    ) {
      if (reservedInRun) reservedInRun.add(normCand);
      return cand;
    }
    stamp++;
  }
}

function normalizeLedgerPath(p) {
  const abs = resolve(String(p || ''));
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function isInsideNormalizedRoot(normRoot, normChild) {
  const sep = process.platform === 'win32' ? '\\' : '/';
  const prefix = normRoot.endsWith(sep) ? normRoot : normRoot + sep;
  return normChild.startsWith(prefix);
}

function readRetiredBinariesSet(dataDir) {
  const listPath = join(dataDir, 'retired-binaries.json');
  if (!existsSync(listPath)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(listPath, 'utf8'));
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x) => typeof x === 'string' && x.trim()).map(normalizeLedgerPath));
  } catch {
    return new Set();
  }
}

function unrecordRetiredBinaries(dataDir, pathsToRemove = [], { preExisting = null, newlyRegistered = null } = {}) {
  if (!Array.isArray(pathsToRemove) || pathsToRemove.length === 0) return;
  const listPath = join(dataDir, 'retired-binaries.json');
  if (!existsSync(listPath)) return;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(listPath, 'utf8'));
    if (!Array.isArray(parsed)) return;
  } catch {
    return;
  }
  const drop = new Set();
  for (const p of pathsToRemove) {
    if (typeof p !== 'string' || !p.trim()) continue;
    const norm = normalizeLedgerPath(p);
    if (preExisting && preExisting.has(norm)) continue;
    if (newlyRegistered && !newlyRegistered.has(norm)) continue;
    // Only remove entries newly registered by this operation when disk lstatSync confirms ENOENT.
    if (!isConfirmedAbsentOnDisk(p)) continue;
    drop.add(norm);
  }
  if (drop.size === 0) return;
  const next = parsed.filter((p) => typeof p === 'string' && !drop.has(normalizeLedgerPath(p)));
  if (next.length === parsed.length) return;
  const tempPath = `${listPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, `${JSON.stringify([...new Set(next)], null, 2)}\n`, 'utf8');
    withLockRetrySync(() => renameSync(tempPath, listPath));
  } finally {
    rmSync(tempPath, { force: true });
  }
}

function unrecordLockedRemovals(dataDir, pathsToRemove = []) {
  if (!dataDir || !Array.isArray(pathsToRemove) || pathsToRemove.length === 0) return;
  const ledgerPath = join(dataDir, 'locked-removals.json');
  if (!existsSync(ledgerPath)) return;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    if (!Array.isArray(parsed)) return;
  } catch {
    return;
  }
  const drop = new Set(
    pathsToRemove
      .filter((p) => typeof p === 'string' && p.trim())
      .map(normalizeLedgerPath),
  );
  if (drop.size === 0) return;
  const next = parsed.filter((item) => {
    if (!item || typeof item.path !== 'string') return false;
    return !drop.has(normalizeLedgerPath(item.path));
  });
  if (next.length === parsed.length) return;
  if (next.length === 0) {
    try {
      withLockRetrySync(() => rmSync(ledgerPath, { force: true }));
    } catch {
      /* best-effort cleanup */
    }
    return;
  }
  const tempPath = `${ledgerPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    withLockRetrySync(() => renameSync(tempPath, ledgerPath));
  } finally {
    rmSync(tempPath, { force: true });
  }
}

function readLockedRemovalsForRoot(dataDir, rootDir) {
  const map = new Map();
  const ledgerPath = join(dataDir, 'locked-removals.json');
  if (!existsSync(ledgerPath)) return map;
  let rootSt;
  try {
    rootSt = lstatSync(rootDir, { bigint: true, throwIfNoEntry: false });
  } catch {
    return map;
  }
  if (!rootSt || rootSt.isSymbolicLink() || !rootSt.isDirectory()) return map;
  const expectedRootId = `${rootSt.dev}:${rootSt.ino}`;
  const normRoot = normalizeLedgerPath(rootDir);
  let records;
  try {
    records = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    if (!Array.isArray(records)) return map;
  } catch {
    return map;
  }
  for (const item of records) {
    if (!item || typeof item.path !== 'string' || typeof item.root !== 'string') continue;
    if (normalizeLedgerPath(item.root) !== normRoot) continue;
    if (item.rootId !== expectedRootId) continue;
    map.set(normalizeLedgerPath(item.path), item);
  }
  return map;
}

function collectRegisteredAncestorDirs(rootDir, registeredNormPaths) {
  const ancestors = new Set();
  const normRoot = normalizeLedgerPath(rootDir);
  for (const normPath of registeredNormPaths) {
    if (!isInsideNormalizedRoot(normRoot, normPath)) continue;
    let cur = dirname(normPath);
    while (cur && isInsideNormalizedRoot(normRoot, cur)) {
      ancestors.add(cur);
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return ancestors;
}

function filesHaveSameContent(fileA, fileB) {
  const stA = statSync(fileA);
  const stB = statSync(fileB);
  if (stA.size !== stB.size) return false;
  if (stA.size === 0) return true;
  const bufA = Buffer.allocUnsafe(65536);
  const bufB = Buffer.allocUnsafe(65536);
  const fdA = openSync(fileA, 'r');
  try {
    const fdB = openSync(fileB, 'r');
    try {
      let offset = 0;
      while (offset < stA.size) {
        const len = Math.min(bufA.length, stA.size - offset);
        const nA = readSync(fdA, bufA, 0, len, offset);
        const nB = readSync(fdB, bufB, 0, len, offset);
        if (nA !== nB || nA === 0) return false;
        if (!bufA.subarray(0, nA).equals(bufB.subarray(0, nB))) return false;
        offset += nA;
      }
      return true;
    } finally {
      closeSync(fdB);
    }
  } finally {
    closeSync(fdA);
  }
}

function tryMoveDirToStagingTrash(dirPath, { dataDir, nowMs, renameFn, prefix = 'trash' }) {
  const stagingDir = join(dataDir, 'staging');
  mkdirSync(stagingDir, { recursive: true });
  const trashPath = join(stagingDir, `${prefix}-${nowMs}-${randomUUID()}`);
  try {
    renameFn(dirPath, trashPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { moved: true, error: null };
    return { moved: false, error: err };
  }
  safeRemoveDirBestEffort(trashPath);
  return { moved: true, error: null };
}

function hasAnyPluginManifest(pluginDir) {
  return existsSync(join(pluginDir, '.antigravity-plugin', 'plugin.json')) || existsSync(join(pluginDir, 'plugin.json'));
}

function stripDisabledFlagFromManifest(pluginDir) {
  let changed = false;
  for (const manifestPath of [join(pluginDir, '.antigravity-plugin', 'plugin.json'), join(pluginDir, 'plugin.json')]) {
    if (!existsSync(manifestPath)) continue;
    try {
      const raw = parseJsonc(readFileSync(manifestPath, 'utf8'));
      if (raw && typeof raw === 'object' && Object.prototype.hasOwnProperty.call(raw, 'disabled')) {
        const clean = sanitizeNativePluginManifest(raw);
        delete clean.disabled;
        writeFileSync(manifestPath, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
        changed = true;
      }
    } catch {
      /* ignore malformed manifest */
    }
  }
  return changed;
}

function annotateLockError(err, stage, relPath = '') {
  if (!err || !LOCK_ERROR_CODES.has(err.code)) return err;
  const tag = `[${stage}]`;
  const msg = String(err.message || err);
  if (msg.includes(tag)) return err;
  const cleanRel = relPath ? String(relPath).replace(/\\/g, '/') : '';
  const prefix = cleanRel && !cleanRel.startsWith('..') ? `${tag} (${cleanRel}) ` : `${tag} `;
  try {
    err.message = `${prefix}${msg}`;
    return err;
  } catch {
    const wrapped = new Error(`${prefix}${msg}`);
    wrapped.code = err.code;
    wrapped.errno = err.errno;
    wrapped.syscall = err.syscall;
    wrapped.path = err.path;
    wrapped.cause = err;
    return wrapped;
  }
}

/**
 * Safely snapshots an existing plugin directory to `dstDir` without dereferencing symlinks/junctions.
 * Inside dependency and Git directories, copy the paths this operation could change.
 * A locked item permits forward update but disqualifies the snapshot for rollback.
 */
function snapshotBackupSafe(srcDir, dstDir, { previousManagedFiles, incomingFiles, preservePaths }) {
  const copied = [];
  const isPreserved = createPreserveMatcher(preservePaths, srcDir);
  let complete = true;
  const affected = new Set();
  for (const file of [...(previousManagedFiles || []), ...incomingFiles]) {
    if (typeof file !== 'string') continue;
    const parts = file.replace(/\\/g, '/').toLowerCase().split('/');
    let path = '';
    for (const part of parts) {
      path = path ? path + '/' + part : part;
      affected.add(path);
    }
  }
  const warn = (relPath, err) => {
    complete = false;
    const msg = `[backup] Skipping locked item "${relPath || '.'}": ${err?.code || ''} ${err?.message || err}`.trim();
    console.warn(msg);
  };

  let rootLst;
  try {
    if (!existsSync(srcDir)) return null;
    rootLst = withLockRetrySync(() => lstatSync(srcDir));
  } catch (err) {
    if (LOCK_ERROR_CODES.has(err?.code) || err?.code === 'ENOENT') {
      warn('.', err);
      return null;
    }
    throw err;
  }
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    return null;
  }

  mkdirSync(dstDir, { recursive: true });

  function walk(curSrc, curDst, relPrefix, selective = false) {
    let entries;
    try {
      entries = withLockRetrySync(() => readdirSync(curSrc));
    } catch (err) {
      if (LOCK_ERROR_CODES.has(err?.code) || err?.code === 'ENOENT') {
        warn(relPrefix, err);
        return;
      }
      throw err;
    }

    for (const name of entries) {
      const srcItem = join(curSrc, name);
      const dstItem = join(curDst, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;

      const filterChildren = selective || name === 'node_modules' || name === '.git';
      if (RETIRED_BINARY_RE.test(name) && !affected.has(rel.toLowerCase())) continue;
      if (filterChildren && !affected.has(rel.toLowerCase())) continue;

      let lst;
      try {
        lst = withLockRetrySync(() => lstatSync(srcItem));
      } catch (err) {
        if (LOCK_ERROR_CODES.has(err?.code) || err?.code === 'ENOENT') {
          warn(rel, err);
          continue;
        }
        throw err;
      }

      if (lst.isSymbolicLink()) {
        if (!isPreserved(rel) && affected.has(rel.toLowerCase())) complete = false;
        continue;
      }

      if (lst.isDirectory()) {
        mkdirSync(dstItem, { recursive: true });
        walk(srcItem, dstItem, rel, filterChildren);
      } else if (lst.isFile()) {
        try {
          mkdirSync(curDst, { recursive: true });
          withLockRetrySync(() => copyFileSync(srcItem, dstItem));
          copied.push(rel);
        } catch (err) {
          if (LOCK_ERROR_CODES.has(err?.code) || err?.code === 'ENOENT') {
            warn(rel, err);
            continue;
          }
          throw err;
        }
      }
    }
  }

  walk(srcDir, dstDir, '');
  return complete ? copied : null;
}

/**
 * Lock-safe fallback cleanup on Windows NTFS when a running process holds open handles
 * on binaries, watched files, or the plugin's CWD.
 *
 * Uses NTFS `rename-before-delete` so original paths never enter `STATUS_DELETE_PENDING`:
 * - Subdirectories are NEVER removed in-place via `rmSync`/`rmdirSync`; instead we attempt a
 *   same-volume `rename` into `dataDir/staging/` and delete the moved copy there. If `rename`
 *   fails due to an active handle, the healthy directory shell is preserved while files inside
 *   are gently retired/swept.
 * - Files (including `plugin.json`) are registered in `retired-binaries.json` BEFORE renaming
 *   to `*.old.<ts>`, followed by best-effort `unlink` on the retired path (or `locked-removals.json`
 *   fallback if `rename` itself fails).
 */
function cleanupLockedPluginDir({
  targetDir,
  dataDir,
  nowMs = Date.now(),
  unlinkFn = unlinkSync,
  renameFn = renameSync,
  hasCustomUnlinkOverride = unlinkFn !== unlinkSync,
}) {
  const retired = [];
  const { stat: rootSt, error: rootErr } = tryLstatSync(targetDir);
  if (rootErr || !rootSt) return retired;
  if (!rootSt.isDirectory() || isPathSymlinkOrJunction(targetDir, rootSt)) {
    return retired;
  }

  const initialRegisteredRetired = readRetiredBinariesSet(dataDir);
  const newlyRegisteredInOp = new Set();
  const reservedRetiredInOp = new Set();
  const cleanedFromLedger = [];
  const useCustomUnlinkFirst = Boolean(hasCustomUnlinkOverride);
  const allowUnlinkFallbackOnMockRename = renameFn !== renameSync;

  function allocateRetiredPath(filePath) {
    return allocateUniqueRetiredPath(
      filePath,
      dataDir,
      nowMs,
      initialRegisteredRetired,
      reservedRetiredInOp,
    );
  }

  function registerNewlyRetired(retiredPath) {
    const norm = normalizeLedgerPath(retiredPath);
    if (!initialRegisteredRetired.has(norm)) {
      newlyRegisteredInOp.add(norm);
    }
    recordRetiredBinaries(dataDir, [retiredPath]);
  }

  function retireOrRemoveFile(filePath, { throwUnexpected = false } = {}) {
    const { stat: fileSt, error: statErr } = tryLstatSync(filePath);
    if (statErr) {
      if (LOCK_ERROR_CODES.has(statErr.code)) return;
      if (throwUnexpected) throw statErr;
      return;
    }
    if (!fileSt) return;
    if (fileSt.isSymbolicLink()) {
      try {
        removeSymlinkOrJunctionOnly(filePath);
      } catch (err) {
        if (err?.code !== 'ENOENT' && !LOCK_ERROR_CODES.has(err?.code) && throwUnexpected) {
          throw err;
        }
      }
      return;
    }

    if (useCustomUnlinkFirst) {
      try {
        unlinkFn(filePath);
        return;
      } catch (err) {
        if (err?.code === 'ENOENT') return;
        if (!LOCK_ERROR_CODES.has(err?.code)) {
          if (throwUnexpected) throw err;
          return;
        }
        if (isConfirmedAbsentOnDisk(filePath)) return;
        const retiredPath = allocateRetiredPath(filePath);
        registerNewlyRetired(retiredPath);
        try {
          renameFn(filePath, retiredPath);
          retired.push(retiredPath);
        } catch (renameErr) {
          cleanedFromLedger.push(retiredPath);
          if (LOCK_ERROR_CODES.has(renameErr?.code)) {
            tryRecordLockedRemoval(dataDir, targetDir, filePath);
          } else if (renameErr?.code !== 'ENOENT' && throwUnexpected) {
            throw renameErr;
          }
        }
        return;
      }
    }

    const retiredPath = allocateRetiredPath(filePath);
    registerNewlyRetired(retiredPath);
    try {
      renameFn(filePath, retiredPath);
    } catch (renameErr) {
      cleanedFromLedger.push(retiredPath);
      if (renameErr?.code === 'ENOENT') return;
      if (LOCK_ERROR_CODES.has(renameErr?.code)) {
        if (allowUnlinkFallbackOnMockRename) {
          try {
            unlinkFn(filePath);
            return;
          } catch (unlinkErr) {
            if (unlinkErr?.code === 'ENOENT') return;
            if (LOCK_ERROR_CODES.has(unlinkErr?.code)) {
              tryRecordLockedRemoval(dataDir, targetDir, filePath);
              return;
            }
            if (throwUnexpected) throw unlinkErr;
            return;
          }
        }
        tryRecordLockedRemoval(dataDir, targetDir, filePath);
        return;
      }
      if (throwUnexpected) throw renameErr;
      return;
    }

    try {
      unlinkFn(retiredPath);
      if (isConfirmedAbsentOnDisk(retiredPath)) {
        cleanedFromLedger.push(retiredPath);
      } else {
        retired.push(retiredPath);
      }
    } catch (unlinkErr) {
      if (unlinkErr?.code === 'ENOENT' && isConfirmedAbsentOnDisk(retiredPath)) {
        cleanedFromLedger.push(retiredPath);
      } else {
        retired.push(retiredPath);
      }
    }
  }

  function walkAndSweep(curDir) {
    let entries;
    try {
      entries = readdirSync(curDir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(curDir, name);
      let lst;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink() || isPathSymlinkOrJunction(full, lst)) {
        try {
          removeSymlinkOrJunctionOnly(full);
        } catch {
          /* ignore */
        }
        continue;
      }
      if (lst.isDirectory()) {
        if (!useCustomUnlinkFirst) {
          const movedOut = tryMoveDirToStagingTrash(full, { dataDir, nowMs, renameFn, prefix: 'locked-sub' });
          if (movedOut.moved) continue;
        }
        if (RETIRED_BINARY_RE.test(name) && initialRegisteredRetired.has(normalizeLedgerPath(full))) {
          continue;
        }
        walkAndSweep(full);
        // Never invoke rmSync/rmdirSync in-place on subdirectories inside targetDir;
        // only move an emptied subdirectory out to staging via rename.
        try {
          if (readdirSync(full).length === 0) {
            tryMoveDirToStagingTrash(full, { dataDir, nowMs, renameFn, prefix: 'locked-sub' });
          }
        } catch {
          /* directory handle still held; preserve healthy shell */
        }
        continue;
      }
      if (RETIRED_BINARY_RE.test(name)) continue;
      retireOrRemoveFile(full, { throwUnexpected: true });
    }
  }

  try {
    // Priority unload: isolate/remove manifest & entry configs first so host drops the plugin immediately
    for (const priorityRel of ['.antigravity-plugin/plugin.json', 'plugin.json', 'hooks.json', 'mcp_config.json', 'mcp.json']) {
      const p = join(targetDir, priorityRel);
      const { stat: lst, error: statErr } = tryLstatSync(p);
      if (statErr || !lst) continue;
      if (lst.isSymbolicLink() || isPathSymlinkOrJunction(p, lst)) {
        try {
          removeSymlinkOrJunctionOnly(p);
        } catch {
          /* ignore */
        }
        continue;
      }
      if (lst.isDirectory()) continue;
      retireOrRemoveFile(p);
    }
    walkAndSweep(targetDir);
  } finally {
    if (cleanedFromLedger.length > 0) {
      unrecordRetiredBinaries(dataDir, cleanedFromLedger, {
        preExisting: initialRegisteredRetired,
        newlyRegistered: newlyRegisteredInOp,
      });
    }
  }

  // Never call rmSync/rmdirSync in-place on targetDir itself: move out via staging only if empty.
  try {
    const { stat: postRootSt, error: postRootErr } = tryLstatSync(targetDir);
    if (
      !postRootErr &&
      postRootSt &&
      postRootSt.isDirectory() &&
      !isPathSymlinkOrJunction(targetDir, postRootSt) &&
      readdirSync(targetDir).length === 0
    ) {
      tryMoveDirToStagingTrash(targetDir, { dataDir, nowMs, renameFn, prefix: 'locked-root' });
    }
  } catch {
    /* root CWD handle held until client restart; preserve healthy shell */
  }
  return retired;
}

/**
 * Opportunistically calls read/reload `RefreshMcpServers` ONLY when LS address & CSRF token are available.
 * Never calls restricted `InstallCustomization`, `DeletePlugin`, or `JetboxWriteState`.
 */
export async function tryOpportunisticMcpRefresh(pluginName, mcpServers = [], fetchImpl = defaultProxyFetch) {
  const activeFetch = resolveEffectiveFetch(fetchImpl);
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS || '';
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || '';
  if (!addr || !csrf || !Array.isArray(mcpServers) || mcpServers.length === 0) {
    return { refreshed: false };
  }

  let allOk = true;
  for (const serverName of mcpServers) {
    const fullServer = serverName.includes('_') ? serverName : `${pluginName}_${serverName}`;
    try {
      const res = await activeFetch(
        `http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-codeium-csrf-token': csrf,
          },
          body: JSON.stringify({ serverName: fullServer }),
          signal: AbortSignal.timeout(2000),
        },
      );
      if (!res.ok) allOk = false;
    } catch {
      allOk = false;
    }
  }
  return { refreshed: allOk };
}

/**
 * Enables or disables an installed global plugin via Vault Parking (`${dataDir}/disabled-plugins/<dir>`),
 * NEVER writing `~/.gemini/config/config.json`.
 */
function movePluginUnderLock(options, move) {
  const dataDir = options.dataDir || resolveMarketDataDir();
  const pluginsDir = resolvePluginsDir(options.configDir);
  const release = acquirePluginMutation(dataDir);
  try {
    const src = assertSafePluginDir(options.targetDir || options.dir);
    const paths = [join(pluginsDir, src), join(resolveDisabledPluginsDir(dataDir), src)];
    if (readPendingPluginUpdate(dataDir, paths, pluginsDir)) {
      throw new Error('ERR_PENDING_RECOVERY: Recover the interrupted update before moving this plugin.');
    }
    return move(options);
  } finally {
    release();
  }
}

export function toggleInstalledPlugin(options) {
  return movePluginUnderLock(options, toggleUnderLock);
}

function toggleUnderLock({
  dir,
  enabled,
  configDir = resolveAntigravityConfigDir(),
  dataDir = resolveMarketDataDir(),
  catalogCapabilities = null,
  nowMs = Date.now(),
  renameOverride = null,
  rmOverride = null,
  unlinkOverride = null,
}) {
  const safeDir = assertSafePluginDir(dir);
  if (samePluginName(safeDir, PLUGIN_ID)) {
    throw new Error('ERR_CANNOT_DISABLE_SELF: Cannot disable or park agy-market from inside its own pane');
  }
  if (typeof enabled !== 'boolean') {
    throw new Error('ERR_INVALID_ENABLED_FLAG: "enabled" must be a boolean');
  }

  const hostEnabled = readHostEnabledMapReadOnly(configDir).get(safeDir);
  if (hostEnabled === false) {
    throw new Error(
      `ERR_HOST_DISABLED: Plugin "${safeDir}" is disabled in Antigravity Plugins (Customizations); re-enable it under Plugins > Installed`,
    );
  }

  const pluginsDir = resolvePluginsDir(configDir);
  const disabledDir = resolveDisabledPluginsDir(dataDir);
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(disabledDir, { recursive: true });

  sweepRetiredBinaries(dataDir);

  const activePath = join(pluginsDir, safeDir);
  const parkedPath = join(disabledDir, safeDir);
  const renameFn = typeof renameOverride === 'function' ? renameOverride : renameSync;
  const rmFn = typeof rmOverride === 'function' ? rmOverride : rmSync;
  const unlinkFn = typeof unlinkOverride === 'function' ? unlinkOverride : unlinkSync;

  const preInv = scanLocalPluginInventory({ configDir, dataDir });
  const preRecord = preInv.installed.find((x) => x.scope === 'global' && x.dir === safeDir) || null;
  const baseCaps = mergeCapabilityProfiles(preRecord?.capabilities || {}, catalogCapabilities || {});

  // ------------------------------------------------------------------------
  // Disable -> Park `${pluginsDir}/${dir}` into `${dataDir}/disabled-plugins/${dir}`
  // ------------------------------------------------------------------------
  if (!enabled) {
    if (!hasAnyPluginManifest(activePath)) {
      if (hasAnyPluginManifest(parkedPath)) {
        const activation = classifyActivationRequirement(baseCaps, { action: 'disable', installedDir: safeDir });
        return {
          ok: true,
          dir: safeDir,
          enabled: false,
          parkedByMarket: true,
          lockedOnDisable: false,
          retiredBinaries: [],
          restartRequired: activation.level === 'host-restart',
          reloadRequired: activation.level === 'reload-pane',
          activation,
        };
      }
      throw new Error(`ERR_PLUGIN_NOT_FOUND: Plugin "${safeDir}" not found in global plugins directory`);
    }

    let lockedOnDisable = false;
    let retiredBinaries = [];

    const parkedCheck = tryLstatSync(parkedPath);
    if (parkedCheck.error) {
      if (LOCK_ERROR_CODES.has(parkedCheck.error.code)) {
        throw createLockedPendingDeleteError([safeDir], { cause: parkedCheck.error });
      }
      throw parkedCheck.error;
    }
    if (parkedCheck.stat) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: A parked copy of "${safeDir}" already exists`);
    }

    const copyToVault = source => {
      const stagingDir = join(dataDir, 'staging');
      mkdirSync(stagingDir, { recursive: true });
      const staging = mkdtempSync(join(stagingDir, 'parking-'));
      const registeredRetired = readRetiredBinariesSet(dataDir);
      try {
        cpSync(source, staging, {
          recursive: true,
          filter: path => {
            if (RETIRED_BINARY_RE.test(path) && registeredRetired.has(normalizeLedgerPath(path))) {
              return false;
            }
            const st = withLockRetrySync(() => lstatSync(path));
            if (st.isSymbolicLink()) {
              throw new Error('ERR_PLUGIN_LAYOUT_CONFLICT: Cannot park a nested symbolic link by copying: ' + path);
            }
            if (st.isDirectory()) {
              withLockRetrySync(() => readdirSync(path));
            }
            return true;
          },
        });
        if (!hasAnyPluginManifest(staging)) {
          throw new Error(`ERR_PLUGIN_DISABLE_FAILED: Staged backup for "${safeDir}" is incomplete (missing plugin.json).`);
        }
        renameSync(staging, parkedPath);
      } finally {
        safeRemoveDirBestEffort(staging);
      }
    };
    const unloadActiveManifest = () => {
      const manifestTargets = [
        join(activePath, '.antigravity-plugin', 'plugin.json'),
        join(activePath, 'plugin.json'),
      ].filter((p) => existsSync(p));
      const allRetired = [];
      for (const manifestPath of manifestTargets) {
        const initialRegistered = readRetiredBinariesSet(dataDir);
        const newlyRegistered = new Set();
        if (typeof unlinkOverride === 'function') {
          try {
            withLockRetrySync(() => unlinkFn(manifestPath));
            continue;
          } catch (unlinkErr) {
            if (!LOCK_ERROR_CODES.has(unlinkErr?.code)) throw unlinkErr;
            const retiredPath = allocateUniqueRetiredPath(manifestPath, dataDir, nowMs, initialRegistered);
            newlyRegistered.add(normalizeLedgerPath(retiredPath));
            recordRetiredBinaries(dataDir, [retiredPath]);
            try {
              withLockRetrySync(() => renameFn(manifestPath, retiredPath));
              allRetired.push(retiredPath);
              continue;
            } catch (renameErr) {
              unrecordRetiredBinaries(dataDir, [retiredPath], {
                preExisting: initialRegistered,
                newlyRegistered,
              });
              throw renameErr;
            }
          }
        }

        // NTFS rename-before-delete: isolate plugin.json via ledger-first rename before best-effort
        // unlink so activePath/plugin.json never enters STATUS_DELETE_PENDING.
        const retiredPath = allocateUniqueRetiredPath(manifestPath, dataDir, nowMs, initialRegistered);
        newlyRegistered.add(normalizeLedgerPath(retiredPath));
        recordRetiredBinaries(dataDir, [retiredPath]);
        try {
          withLockRetrySync(() => renameSync(manifestPath, retiredPath));
        } catch (renameErr) {
          unrecordRetiredBinaries(dataDir, [retiredPath], {
            preExisting: initialRegistered,
            newlyRegistered,
          });
          throw renameErr;
        }
        try {
          unlinkFn(retiredPath);
          if (isConfirmedAbsentOnDisk(retiredPath)) {
            unrecordRetiredBinaries(dataDir, [retiredPath], {
              preExisting: initialRegistered,
              newlyRegistered,
            });
          } else {
            allRetired.push(retiredPath);
          }
        } catch (unlinkErr) {
          if (unlinkErr?.code === 'ENOENT' && isConfirmedAbsentOnDisk(retiredPath)) {
            unrecordRetiredBinaries(dataDir, [retiredPath], {
              preExisting: initialRegistered,
              newlyRegistered,
            });
          } else {
            allRetired.push(retiredPath);
          }
        }
      }
      return allRetired;
    };
    const activeLinkInfo = isDirectorySymlinkOrJunction(pluginsDir, safeDir);
    if (activeLinkInfo.isSymlink) {
      copyToVault(activeLinkInfo.realPath);
      try {
        removeSymlinkOrJunctionOnly(activePath);
      } catch (err) {
        rmSync(parkedPath, { recursive: true, force: true });
        throw err;
      }
    } else {
      try {
        renameFn(activePath, parkedPath);
      } catch (err) {
        if (!MOVE_FALLBACK_CODES.has(err?.code)) {
          throw err;
        }
        copyToVault(activePath);
        // Unload before touching any other active files. This is the single commit point:
        // any failure here rolls back parkedPath so UI and disk never split-brain.
        let manifestRetired = [];
        try {
          manifestRetired = unloadActiveManifest();
        } catch (unloadErr) {
          try {
            withLockRetrySync(() => rmSync(parkedPath, { recursive: true, force: true }));
          } catch {
            safeRemoveDirBestEffort(parkedPath);
          }
          throw new Error(`ERR_PLUGIN_DISABLE_FAILED: Cannot unload "${safeDir}". Close the process holding plugin.json and retry.`, { cause: unloadErr });
        }

        const runLockedCleanup = () => {
          lockedOnDisable = true;
          const cleanedRetired = cleanupLockedPluginDir({
            targetDir: activePath,
            dataDir,
            nowMs,
            unlinkFn,
            renameFn: renameSync,
            hasCustomUnlinkOverride: typeof unlinkOverride === 'function',
          });
          retiredBinaries = [...new Set([...manifestRetired, ...cleanedRetired])];
        };

        // When rename(activePath, parkedPath) failed with a lock error (not EXDEV), skip recursive
        // rmFn(activePath) completely so NTFS never creates STATUS_DELETE_PENDING / ENOTEMPTY.
        if (LOCK_ERROR_CODES.has(err?.code)) {
          runLockedCleanup();
        } else {
          try {
            rmFn(activePath, { recursive: true, force: true });
            if (manifestRetired.length > 0) {
              lockedOnDisable = true;
              retiredBinaries = manifestRetired;
            }
          } catch (rmErr) {
            if (!DIR_REMOVE_LOCK_CODES.has(rmErr?.code)) {
              throw rmErr;
            }
            runLockedCleanup();
          }
        }
      }
    }

    const activation = classifyActivationRequirement(baseCaps, {
      lockedOnDisable,
      retiredBinaries,
      action: 'disable',
    });
    const restartRequired = activation.level === 'host-restart' || lockedOnDisable || retiredBinaries.length > 0;
    const reloadRequired = activation.level === 'reload-pane';

    return {
      ok: true,
      dir: safeDir,
      enabled: false,
      parkedByMarket: true,
      lockedOnDisable,
      retiredBinaries,
      restartRequired,
      reloadRequired,
      activation,
    };
  }

  // ------------------------------------------------------------------------
  // Enable -> Unpark `${dataDir}/disabled-plugins/${dir}` -> `${pluginsDir}/${dir}`
  // ------------------------------------------------------------------------
  if (!hasAnyPluginManifest(parkedPath)) {
    if (hasAnyPluginManifest(activePath)) {
      // Ensure real non-symlink dir & clean manifest even if already active
      const activeLinkInfo = isDirectorySymlinkOrJunction(pluginsDir, safeDir);
      if (activeLinkInfo.isSymlink) {
        fixConflictUnderLock({ type: 'materialize-symlink', targetDir: safeDir, configDir, dataDir });
      }
      stripDisabledFlagFromManifest(activePath);
      const activation = classifyActivationRequirement(baseCaps, { action: 'enable' });
      return {
        ok: true,
        dir: safeDir,
        enabled: true,
        parkedByMarket: false,
        lockedOnDisable: false,
        retiredBinaries: [],
        restartRequired: activation.level === 'host-restart',
        reloadRequired: activation.level === 'reload-pane',
        activation,
      };
    }
    throw new Error(`ERR_PLUGIN_NOT_FOUND: Parked plugin "${safeDir}" not found in disabled-plugins vault`);
  }

  let retiredBinaries = [];
  const parkedLinkInfo = isDirectorySymlinkOrJunction(disabledDir, safeDir);

  function isOnlyPluginRemnantFiles(rootDir, referenceDir) {
    const { stat: rootSt, error: rootErr } = tryLstatSync(rootDir);
    if (rootErr) return false;
    if (!rootSt) return true;
    if (!rootSt.isDirectory() || isPathSymlinkOrJunction(rootDir, rootSt)) return false;

    let entries;
    try {
      entries = readdirSync(rootDir);
    } catch (err) {
      if (err?.code === 'ENOENT') return true;
      return false;
    }
    const registeredRetired = readRetiredBinariesSet(dataDir);
    const lockedRemovals = readLockedRemovalsForRoot(dataDir, rootDir);
    const registeredAncestors = collectRegisteredAncestorDirs(rootDir, [
      ...registeredRetired,
      ...lockedRemovals.keys(),
    ]);

    const isKnownUnreadableDir = (rel, normFull) => {
      if (registeredRetired.has(normFull) || registeredAncestors.has(normFull)) return true;
      const { stat: refSt, error: refErr } = tryLstatSync(join(referenceDir, rel));
      if (refErr || !refSt) return false;
      return !refSt.isSymbolicLink() && refSt.isDirectory();
    };

    const isKnownUnreadableEntry = (rel, normFull) => {
      if (registeredRetired.has(normFull) || lockedRemovals.has(normFull) || registeredAncestors.has(normFull)) {
        return true;
      }
      const { stat: refSt, error: refErr } = tryLstatSync(join(referenceDir, rel));
      if (refErr || !refSt) return false;
      return !refSt.isSymbolicLink();
    };

    const stack = entries.map((name) => name);
    while (stack.length > 0) {
      const rel = stack.pop();
      const full = join(rootDir, rel);
      const normFull = normalizeLedgerPath(full);
      let st;
      try {
        st = lstatSync(full);
      } catch (err) {
        if (err?.code === 'ENOENT') continue;
        if (LOCK_ERROR_CODES.has(err?.code) && isKnownUnreadableEntry(rel, normFull)) continue;
        return false;
      }
      if (st.isSymbolicLink() || isPathSymlinkOrJunction(full, st)) return false;
      if (st.isDirectory()) {
        if (RETIRED_BINARY_RE.test(full) && registeredRetired.has(normFull)) {
          continue;
        }
        let kids;
        try {
          kids = readdirSync(full);
        } catch (err) {
          if (err?.code === 'ENOENT') continue;
          if (LOCK_ERROR_CODES.has(err?.code) && isKnownUnreadableDir(rel, normFull)) continue;
          return false;
        }
        for (const k of kids) stack.push(join(rel, k));
        continue;
      }
      if (st.isFile() && RETIRED_BINARY_RE.test(rel) && registeredRetired.has(normFull)) {
        continue;
      }
      const lockedEntry = lockedRemovals.get(normFull);
      if (lockedEntry && st.isFile()) {
        const liveStamp = tryRegularFileStamp(full);
        if (liveStamp && liveStamp === lockedEntry.stamp) continue;
        return false;
      }
      const refPath = join(referenceDir, rel);
      const { stat: refSt, error: refErr } = tryLstatSync(refPath);
      if (refErr || !refSt || refSt.isSymbolicLink() || !refSt.isFile()) return false;
      try {
        if (!filesHaveSameContent(full, refPath)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  function checkRestoreTarget() {
    const initial = tryLstatSync(activePath);
    if (initial.error) {
      if (LOCK_ERROR_CODES.has(initial.error.code)) {
        throw createLockedPendingDeleteError(['.'], { cause: initial.error });
      }
      throw initial.error;
    }
    if (!initial.stat) return false;
    if (!initial.stat.isDirectory() || isPathSymlinkOrJunction(activePath, initial.stat)) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: Cannot enable "${safeDir}" because its active directory is occupied.`);
    }
    // Fail-closed: if activePath still has plugin.json or any unverified user file / unknown
    // unreadable directory, refuse to touch activePath or delete parkedPath.
    if (hasAnyPluginManifest(activePath) || !isOnlyPluginRemnantFiles(activePath, parkedPath)) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: Cannot enable "${safeDir}" because its active directory is occupied.`);
    }
    cleanupLockedPluginDir({
      targetDir: activePath,
      dataDir,
      nowMs,
      unlinkFn,
      renameFn: renameSync,
      hasCustomUnlinkOverride: typeof unlinkOverride === 'function',
    });
    const afterCleanup = tryLstatSync(activePath);
    if (afterCleanup.error) {
      if (LOCK_ERROR_CODES.has(afterCleanup.error.code)) {
        throw createLockedPendingDeleteError(['.'], { cause: afterCleanup.error });
      }
      throw afterCleanup.error;
    }
    if (!afterCleanup.stat) return false;
    if (!afterCleanup.stat.isDirectory() || isPathSymlinkOrJunction(activePath, afterCleanup.stat)) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: Cannot enable "${safeDir}" because its active directory is occupied.`);
    }
    try {
      const stagingDir = join(dataDir, 'staging');
      mkdirSync(stagingDir, { recursive: true });
      const retiredDir = join(stagingDir, `remnant-${safeDir}-${nowMs}-${randomUUID()}`);
      renameSync(activePath, retiredDir);
      safeRemoveDirBestEffort(retiredDir);
    } catch {
      /* root dir itself is held or cross-device; fall through to lock-safe in-place copy */
    }
    const afterMove = tryLstatSync(activePath);
    if (afterMove.error) {
      if (LOCK_ERROR_CODES.has(afterMove.error.code)) {
        throw createLockedPendingDeleteError(['.'], { cause: afterMove.error });
      }
      throw afterMove.error;
    }
    if (!afterMove.stat) return false;
    if (!afterMove.stat.isDirectory() || isPathSymlinkOrJunction(activePath, afterMove.stat)) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: Cannot enable "${safeDir}" because its active directory is occupied.`);
    }
    if (!isOnlyPluginRemnantFiles(activePath, parkedPath) && !isRetiredPluginRemnant(activePath, dataDir)) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: Cannot enable "${safeDir}" because its active directory is occupied.`);
    }
    return true;
  }

  function isInsideUnreadableNonCriticalDir(rel) {
    const parts = rel.split('/');
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      if (!NON_CRITICAL_REMNANT_DIR_RE.test(prefix)) continue;
      try {
        readdirSync(join(activePath, prefix));
      } catch (err) {
        if (LOCK_ERROR_CODES.has(err?.code)) return true;
      }
    }
    return false;
  }

  function copyIntoRemnant() {
    const created = [];
    const reusableLockedRemovals = new Map();
    try {
      const stats = syncDirectoryLockSafe({
        stagingBundleDir: parkedPath,
        targetPluginDir: activePath,
        dataDir,
        nowMs,
        skipUnreadableCacheDirs: true,
        beforeWrite() {
          const lockedRemovals = readLockedRemovalsForRoot(dataDir, activePath);
          const incoming = listAllRelFiles(parkedPath, { tolerateLockErrors: false });
          const blockingLockedPaths = [];
          let firstBlockingErr = null;
          for (const rel of incoming) {
            if (isInsideUnreadableNonCriticalDir(rel)) continue;
            const src = join(parkedPath, rel);
            const dst = join(activePath, rel);
            const normDst = normalizeLedgerPath(dst);
            const { stat: dstSt, error: dstErr } = tryLstatSync(dst);
            if (dstErr) {
              if (LOCK_ERROR_CODES.has(dstErr.code)) {
                blockingLockedPaths.push(rel);
                if (!firstBlockingErr) firstBlockingErr = dstErr;
                continue;
              }
              throw dstErr;
            }
            if (!dstSt) continue;
            if (dstSt.isFile()) {
              const lockedEntry = lockedRemovals.get(normDst);
              if (lockedEntry) {
                const liveStamp = tryRegularFileStamp(dst);
                if (liveStamp && liveStamp === lockedEntry.stamp) {
                  let same = false;
                  let compareErr = null;
                  try {
                    same = filesHaveSameContent(dst, src);
                  } catch (err) {
                    compareErr = err;
                    same = false;
                  }
                  if (same) {
                    reusableLockedRemovals.set(normDst, { path: dst, rel, stamp: liveStamp });
                    continue;
                  }
                  blockingLockedPaths.push(rel);
                  if (!firstBlockingErr && compareErr) firstBlockingErr = compareErr;
                  continue;
                }
              }
            }
            blockingLockedPaths.push(rel);
          }
          if (blockingLockedPaths.length > 0) {
            throw createLockedPendingDeleteError(
              blockingLockedPaths,
              firstBlockingErr ? { cause: firstBlockingErr } : undefined,
            );
          }
        },
        writeOverride(src, dst, rel) {
          const normDst = normalizeLedgerPath(dst);
          const reusable = reusableLockedRemovals.get(normDst);
          if (reusable) {
            const liveStamp = tryRegularFileStamp(dst);
            let same = false;
            try {
              same = Boolean(liveStamp && liveStamp === reusable.stamp && filesHaveSameContent(dst, src));
            } catch {
              same = false;
            }
            if (same) return;
            throw createLockedPendingDeleteError([rel || relative(activePath, dst)]);
          }
          try {
            copyFileSync(src, dst, fsConstants.COPYFILE_EXCL);
          } catch (err) {
            if (err?.code === 'EEXIST' || LOCK_ERROR_CODES.has(err?.code)) {
              throw createLockedPendingDeleteError([rel || relative(activePath, dst)], { cause: err });
            }
            throw err;
          }
          created.push(dst);
        },
      });
      if (reusableLockedRemovals.size > 0) {
        unrecordLockedRemovals(
          dataDir,
          [...reusableLockedRemovals.values()].map((item) => item.path),
        );
      }
      retiredBinaries = stats.retiredBinaries;
    } catch (err) {
      // Remove plugin.json first during rollback so a failed enable never leaves a half-active manifest.
      const manifestDst = resolve(join(activePath, 'plugin.json'));
      const rollbackOrder = [...created].reverse().sort((a, b) => {
        const aIsManifest = resolve(a) === manifestDst ? 0 : 1;
        const bIsManifest = resolve(b) === manifestDst ? 0 : 1;
        return aIsManifest - bIsManifest;
      });
      for (const path of rollbackOrder) {
        try {
          rmSync(path, { force: true });
        } catch {
          /* best-effort rollback */
        }
      }
      throw err;
    }
  }

  function restoreCopy(hasRemnant) {
    if (hasRemnant) {
      copyIntoRemnant();
    } else if (statSync(parkedPath).dev !== statSync(pluginsDir).dev) {
      mkdirSync(activePath);
      try {
        copyIntoRemnant();
      } catch (err) {
        safeRemoveDirBestEffort(activePath);
        throw err;
      }
    } else {
      // Prepare outside host discovery; publish in one rename on the same volume.
      const stagingDir = join(dataDir, 'staging');
      mkdirSync(stagingDir, { recursive: true });
      const stage = mkdtempSync(join(stagingDir, 'unpark-'));
      try {
        syncDirectoryLockSafe({ stagingBundleDir: parkedPath, targetPluginDir: stage, dataDir });
        if (checkRestoreTarget()) throw new Error(`ERR_TARGET_DIR_EXISTS: Directory "${safeDir}" appeared during restore.`);
        try {
          renameSync(stage, activePath);
        } catch (err) {
          if (err.code !== 'EXDEV') throw err;
          mkdirSync(activePath);
          try {
            copyIntoRemnant();
          } catch (copyErr) {
            safeRemoveDirBestEffort(activePath);
            throw copyErr;
          }
        }
      } finally {
        safeRemoveDirBestEffort(stage);
      }
    }
    if (parkedLinkInfo.isSymlink) {
      withLockRetrySync(() => removeSymlinkOrJunctionOnly(parkedPath));
    } else {
      const moved = tryMoveDirToStagingTrash(parkedPath, {
        dataDir,
        nowMs,
        renameFn: (src, dst) => withLockRetrySync(() => renameSync(src, dst)),
        prefix: `unparked-${safeDir}`,
      });
      if (!moved.moved) {
        try {
          withLockRetrySync(() => rmSync(parkedPath, { recursive: true, force: true }));
        } catch {
          cleanupLockedPluginDir({
            targetDir: parkedPath,
            dataDir,
            nowMs,
            unlinkFn,
            renameFn: renameSync,
            hasCustomUnlinkOverride: typeof unlinkOverride === 'function',
          });
        }
      }
    }
  }

  const hasRemnantTarget = checkRestoreTarget();
  if (hasRemnantTarget || parkedLinkInfo.isSymlink) {
    restoreCopy(hasRemnantTarget);
  } else {
    try {
      renameFn(parkedPath, activePath);
    } catch (err) {
      if (!MOVE_FALLBACK_CODES.has(err?.code)) throw err;
      restoreCopy(checkRestoreTarget());
    }
  }

  // Strip `"disabled": true` if present and guarantee a real non-symlink directory
  stripDisabledFlagFromManifest(activePath);
  const postLinkInfo = isDirectorySymlinkOrJunction(pluginsDir, safeDir);
  if (postLinkInfo.isSymlink) {
    fixConflictUnderLock({ type: 'materialize-symlink', targetDir: safeDir, configDir, dataDir });
  }

  const postInv = scanLocalPluginInventory({ configDir, dataDir });
  const postRecord = postInv.installed.find((x) => x.scope === 'global' && x.dir === safeDir) || null;
  const mergedCaps = mergeCapabilityProfiles(postRecord?.capabilities || baseCaps, catalogCapabilities || {});
  const activation = classifyActivationRequirement(mergedCaps, {
    retiredBinaries,
    action: 'enable',
  });
  const restartRequired = activation.level === 'host-restart' || retiredBinaries.length > 0;
  const reloadRequired = activation.level === 'reload-pane';

  return {
    ok: true,
    dir: safeDir,
    enabled: true,
    parkedByMarket: false,
    lockedOnDisable: false,
    retiredBinaries,
    restartRequired,
    reloadRequired,
    activation,
  };
}

/**
 * Applies a 1-click automated conflict remediation (`isolate-rename` or `materialize-symlink`)
 * strictly inside global `~/.gemini/config/plugins/`.
 */
export function fixLocalConflict(options) {
  return movePluginUnderLock(options, fixConflictUnderLock);
}

function fixConflictUnderLock({
  type,
  targetDir,
  suggestedDir = '',
  configDir = resolveAntigravityConfigDir(),
  dataDir = resolveMarketDataDir(),
  linkInfoOverride = null,
  unlinkLinkOverride = null,
}) {
  const safeTarget = assertSafePluginDir(targetDir);
  if (samePluginName(safeTarget, PLUGIN_ID)) {
    throw new Error('ERR_CANNOT_MODIFY_SELF: Cannot apply conflict rewrite to agy-market itself');
  }

  const pluginsDir = resolvePluginsDir(configDir);
  const disabledDir = resolveDisabledPluginsDir(dataDir);
  const srcPath = join(pluginsDir, safeTarget);

  if (type === 'isolate-rename') {
    const resolvedSrcManifest = resolvePluginManifestPath(srcPath);
    if (!resolvedSrcManifest) {
      throw new Error(`ERR_PLUGIN_NOT_FOUND: Global plugin "${safeTarget}" not found`);
    }
    const rawManifest = parseJsonc(readFileSync(resolvedSrcManifest.manifestPath, 'utf8'));
    const oldName = String(rawManifest?.name || safeTarget).trim();
    const newDir = suggestedDir
      ? assertSafePluginDir(suggestedDir, 'ERR_INVALID_SUGGESTED_DIR')
      : toScopedPluginName('local', oldName || safeTarget);

    if (samePluginName(newDir, PLUGIN_ID)) {
      throw new Error('ERR_INVALID_SUGGESTED_DIR: Suggested directory cannot be agy-market');
    }

    const dstPath = join(pluginsDir, newDir);
    if (readPendingPluginUpdate(dataDir, [dstPath, join(disabledDir, newDir)], pluginsDir)) {
      throw new Error('ERR_PENDING_RECOVERY: The new directory is reserved for an interrupted update.');
    }
    if (existsSync(dstPath) || existsSync(join(disabledDir, newDir))) {
      throw new Error(`ERR_TARGET_DIR_EXISTS: Target plugin directory "${newDir}" already exists`);
    }

    const linkInfo = isDirectorySymlinkOrJunction(pluginsDir, safeTarget);
    let moved = false;
    let copying = false;
    const originals = new Map();
    function writeText(path, text) {
      originals.set(path, readFileSync(path));
      writeFileSync(path, text, 'utf8');
    }

    let rw;
    try {
      if (!linkInfo.isSymlink) {
        try {
          renameSync(srcPath, dstPath);
          moved = true;
        } catch (err) {
          if (!MOVE_FALLBACK_CODES.has(err?.code)) throw err;
        }
      }
      if (!moved) {
        // Keep the source intact until the copy, rewrites and receipt are complete.
        mkdirSync(dstPath);
        copying = true;
        cpSync(linkInfo.realPath || srcPath, dstPath, {
          recursive: true,
          dereference: true,
          filter: path => {
            if (lstatSync(path).isSymbolicLink()) throw new Error('Cannot copy a nested symbolic link: ' + path);
            return true;
          },
        });
      }
      rw = applyScopedIsolationRewrite(dstPath, {
        canonicalName: oldName, scopedName: newDir, fallbackDisplayName: rawManifest?.displayName || oldName, writeText,
      });
      const receiptPath = join(dstPath, '.agy-market-receipt.json');
      const receiptStat = lstatSync(receiptPath, { throwIfNoEntry: false });
      if (receiptStat) {
        if (!receiptStat.isFile()) throw new Error('Expected a regular plugin receipt');
        const rec = JSON.parse(readFileSync(receiptPath, 'utf8'));
        Object.assign(rec, { installedDir: newDir, effectivePluginName: newDir, scopedRewriteApplied: true,
          updatedAt: new Date().toISOString() });
        writeText(receiptPath, `${JSON.stringify(rec, null, 2)}\n`);
      }
    } catch (err) {
      if (moved) {
        try {
          for (const [path, original] of originals) writeFileSync(path, original);
        } finally {
          renameSync(dstPath, srcPath);
        }
      } else if (copying) {
        safeRemoveDirBestEffort(dstPath);
      }
      throw err;
    }
    if (!moved) {
      try {
        if (linkInfo.isSymlink) removeSymlinkOrJunctionOnly(srcPath);
        else rmSync(srcPath, { recursive: true, force: true });
      } catch (err) {
        if (!linkInfo.isSymlink) {
          // A failed recursive removal may have deleted part of the old tree.
          // Keep the complete destination until all original files are back.
          cpSync(dstPath, srcPath, { recursive: true, force: false });
          for (const [path, original] of originals) writeFileSync(join(srcPath, relative(dstPath, path)), original);
        }
        safeRemoveDirBestEffort(dstPath);
        throw err;
      }
    }

    return {
      ok: true,
      type: 'isolate-rename',
      targetDir: safeTarget,
      newDir,
      compatibilityNotes: rw.compatibilityNotes,
      messageZh: `已将冲突插件 "${safeTarget}" 隔离重命名为 "${newDir}" 并同步重写内部协议链接。`,
      messageEn: `Isolated and renamed "${safeTarget}" to "${newDir}" with internal protocol links updated.`,
    };
  }

  if (type === 'materialize-symlink') {
    const customLinkInfo = typeof linkInfoOverride === 'function' ? linkInfoOverride(pluginsDir, safeTarget) : null;
    const linkInfo = customLinkInfo || isDirectorySymlinkOrJunction(pluginsDir, safeTarget);
    if (!linkInfo.lstat) {
      throw new Error(`ERR_PLUGIN_NOT_FOUND: Global plugin "${safeTarget}" not found`);
    }
    if (!linkInfo.isSymlink) {
      return {
        ok: true,
        type: 'materialize-symlink',
        targetDir: safeTarget,
        newDir: safeTarget,
        materialized: false,
        compatibilityNotes: [],
        messageZh: `"${safeTarget}" 已经是实体目录，无需转换。`,
        messageEn: `"${safeTarget}" is already a real directory.`,
      };
    }

    mkdirSync(join(dataDir, 'staging'), { recursive: true });
    const tmpStage = join(dataDir, 'staging', `materialize-${randomUUID()}`);
    try {
      const copySource = customLinkInfo && linkInfo.realPath ? linkInfo.realPath : srcPath;
      cpSync(copySource, tmpStage, { recursive: true, dereference: true });
      if (typeof unlinkLinkOverride === 'function') {
        unlinkLinkOverride(srcPath);
      } else {
        removeSymlinkOrJunctionOnly(srcPath);
      }
      try {
        renameSync(tmpStage, srcPath);
      } catch (err) {
        if (!MOVE_FALLBACK_CODES.has(err?.code)) throw err;
        cpSync(tmpStage, srcPath, { recursive: true, dereference: true });
        safeRemoveDirBestEffort(tmpStage);
      }
    } catch (err) {
      safeRemoveDirBestEffort(tmpStage);
      throw err;
    }

    return {
      ok: true,
      type: 'materialize-symlink',
      targetDir: safeTarget,
      newDir: safeTarget,
      materialized: true,
      compatibilityNotes: [],
      messageZh: `已将符号链接/联接目录 "${safeTarget}" 转为实体目录，宿主现在可正常发现该插件。`,
      messageEn: `Materialized symlink/junction "${safeTarget}" into a real directory for Antigravity discovery.`,
    };
  }

  throw new Error(`ERR_UNSUPPORTED_FIX_TYPE: Unsupported conflict fix type "${type}"`);
}

/**
 * Safely removes declared top-level repository/CI entries strictly inside a staged plugin root
 * before capability scanning and target sync. Never dereferences symlinks/junctions and never
 * touches anything outside `stagingBundleDir`.
 */
export function stripStagedTopLevelEntries(stagingBundleDir, stripEntries = []) {
  if (!stagingBundleDir || !Array.isArray(stripEntries) || stripEntries.length === 0) return [];
  const absStage = resolve(stagingBundleDir);
  if (!existsSync(absStage)) return [];

  const stripNames = new Set();
  for (const raw of stripEntries) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed === '.' ||
      trimmed === '..' ||
      trimmed.includes('/') ||
      trimmed.includes('\\') ||
      trimmed.includes('..')
    ) {
      continue;
    }
    stripNames.add(trimmed.toLowerCase());
  }
  if (stripNames.size === 0) return [];

  let entries;
  try {
    entries = readdirSync(absStage);
  } catch {
    return [];
  }

  const removed = [];
  for (const entryName of entries) {
    if (!stripNames.has(entryName.toLowerCase())) continue;
    const candidatePath = resolve(absStage, entryName);
    if (dirname(candidatePath) !== absStage) continue;
    const lst = lstatSync(candidatePath, { throwIfNoEntry: false });
    if (!lst) continue;
    if (lst.isSymbolicLink() || (lst.isDirectory() && isDirectorySymlinkOrJunction(absStage, entryName).isSymlink)) {
      removeSymlinkOrJunctionOnly(candidatePath);
    } else {
      rmSync(candidatePath, { recursive: true, force: true });
    }
    removed.push(entryName);
  }
  return removed;
}

/**
 * Installs or updates a catalog `plugin` entry with:
 *   1. Retired binary GC sweep
 *   2. Read-only Preflight Collision Resolution (or `<owner>--<slug>` scoped isolation)
 *   3. Out-of-tree staging + mandatory `sha256` verification
 *   4. Compare declared and staged capabilities with the installed grants
 *   5. Crash-recovery `pending-journal.json` + Windows lock-safe in-place sync
 *      (if updating a currently parked/disabled plugin, syncs into `${dataDir}/disabled-plugins/<dir>` so it stays disabled!)
 *   6. `.agy-market-receipt.json` persistence, activation classification & live UI metadata
 */
export async function installOrUpdateCatalogPlugin({
  plugin,
  track = plugin?.forceScopedInstall ? 'unverified' : 'verified',
  prefs = {},
  conflictStrategy = 'prompt', // 'prompt' | 'isolate' | 'replace'
  replacementKey = '',
  preferredDir = '',
  requireExistingDir = false,
  allowLegacyRename = true,
  catalogPlugins = [],
  confirmEscalation = false,
  approvalKey = '',
  rejectDowngrade = false,
  resyncVersion = '',
  configDir = resolveAntigravityConfigDir(),
  pluginsDir: explicitPluginsDir = '',
  dataDir = resolveMarketDataDir(),
  workspaceUris = [],
  builtinPluginsDir = '',
  fetchImpl = defaultProxyFetch,
  preverifiedArchivePath = '',
  stagedStripEntries = [],
  writeOverride = null,
}) {
  const activeFetch = resolveEffectiveFetch(fetchImpl);
  if (!plugin || typeof plugin !== 'object' || !plugin.id) {
    throw new Error('ERR_INVALID_PLUGIN_ENTRY: Missing valid catalog plugin object');
  }
  if (plugin.id === SELF_CATALOG_ID && !isOfficialMarketEntry(plugin)) {
    throw new Error('ERR_UPDATE_TARGET_MISMATCH: The marketplace update requires its official repository and root plugin.');
  }

  const pluginsDir = explicitPluginsDir ? resolve(explicitPluginsDir) : resolvePluginsDir(configDir);
  const disabledDir = resolveDisabledPluginsDir(dataDir);
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  if (hasLockedRemovals(dataDir)) {
    const unlock = acquirePluginMutation(dataDir);
    try { sweepRetiredBinaries(dataDir); } finally { unlock(); }
  }
  const scanOptions = { configDir, pluginsDir, dataDir, workspaceUris, builtinPluginsDir, catalogPlugins };
  const preflightOptions = { conflictStrategy, preferredDir, requireExistingDir, allowLegacyRename };
  const initial = resolveInstallPreflight(plugin, scanLocalPluginInventory(scanOptions), preflightOptions);
  if (conflictStrategy === 'replace' && replacementKey &&
      (initial.action !== 'replace-local' || getReplacementKey(plugin, initial.conflict) !== replacementKey)) {
    throw new Error('ERR_REPLACEMENT_TARGET_CHANGED: The conflicting copy has changed. Review the current conflict before replacing it.');
  }
  if (samePluginName(initial.targetDir, PLUGIN_ID) && isForeignMarketInstall(initial.existingInstall)) {
    throw new Error('ERR_UPDATE_TARGET_MISMATCH: The market directory belongs to a different source.');
  }

  function guardGitCheckout(preflight) {
    if (preflight.existingInstall?.isGitManaged) {
      throw new Error(`ERR_UNMANAGED_GIT_OR_UNVERSIONED: "${preflight.targetDir}" is a Git checkout. Update it with Git.`);
    }
  }
  guardGitCheckout(initial);

  if (initial.action === 'scoped-target-occupied') {
    throw new Error(`ERR_SCOPED_TARGET_OCCUPIED: 隔离目录或名称 "${initial.targetDir}" 已被其他安装占用。`);
  }

  // Pause & ask user if Track-1 collides with a foreign local plugin
  if (initial.action === 'conflict-prompt' || (initial.action === 'replace-local' && !replacementKey)) {
    return {
      ok: false,
      status: 'CONFLICT_CHOICE_REQUIRED',
      conflict: {
        dir: initial.conflict.dir,
        name: initial.conflict.name,
        displayName: initial.conflict.displayName,
        scope: initial.conflict.scope,
      },
      scopedFallbackName: initial.scopedFallbackName || plugin.scopedName,
      choices: initial.choices || ['isolate', 'replace'],
      replacementKey: initial.choices && !initial.choices.includes('replace') ? '' : getReplacementKey(plugin, initial.conflict),
    };
  }

  if (initial.action === 'update' && rejectDowngrade && parseSemver(initial.existingInstall.version) &&
      (!parseSemver(plugin.version) || compareSemver(plugin.version, initial.existingInstall.version) < 0)) {
    throw new Error(`ERR_UPDATE_DOWNGRADE: Target ${plugin.version} is older than or incompatible with installed ${initial.existingInstall.version}.`);
  }
  if (resyncVersion && (compareSemver(plugin.version, resyncVersion) !== 0 ||
      compareSemver(initial.existingInstall?.version, resyncVersion) !== 0)) {
    throw new Error('ERR_UPDATE_TARGET_MISMATCH: The requested release does not match the installed version to resync.');
  }

  // Out-of-Tree Staging inside `${PLUGIN_DATA}/staging/<uuid>/`
  const opId = randomUUID();
  const stagingRootDir = join(dataDir, 'staging', opId);
  const stagingArchivePath = join(stagingRootDir, 'archive.tar.gz');
  const stagingBundleDir = join(stagingRootDir, 'bundle');
  const backupDir = join(dataDir, 'staging', `${opId}-backup`);
  mkdirSync(stagingRootDir, { recursive: true });

  let journalPending = false;
  let releaseMutation;
  let installStage = 'staging';
  let targetPluginDirForErr = '';

  try {
    // Download & verify mandatory SHA-256 BEFORE unpacking a single byte
    const dlInfo = await fetchVerifiedPluginTarball({
      plugin,
      stagingDir: stagingRootDir,
      stagingArchivePath,
      prefs,
      fetchImpl: activeFetch,
      preverifiedArchivePath,
    });

    // Safe stream extraction (rejects `..` and symlinks/hardlinks) with O(MB) RAM
    await extractTarGzStreamToDir(stagingArchivePath, stagingBundleDir, {
      pluginRoot: plugin.repository?.pluginRoot || '.',
    });

    if (Array.isArray(stagedStripEntries) && stagedStripEntries.length > 0) {
      stripStagedTopLevelEntries(stagingBundleDir, stagedStripEntries);
    }

    const manifestPath = join(stagingBundleDir, 'plugin.json');
    const dotManifestPath = join(stagingBundleDir, '.antigravity-plugin', 'plugin.json');
    // Per official build-plugins.md, `.antigravity-plugin/plugin.json` takes precedence over root `plugin.json`
    if (existsSync(dotManifestPath)) {
      const rawDotManifest = parseJsonc(readFileSync(dotManifestPath, 'utf8'));
      const cleanDotManifest = sanitizeNativePluginManifest(rawDotManifest);
      delete cleanDotManifest.disabled;
      const serializedDot = `${JSON.stringify(cleanDotManifest, null, 2)}\n`;
      writeFileSync(dotManifestPath, serializedDot, 'utf8');
      writeFileSync(manifestPath, serializedDot, 'utf8');
    } else if (!existsSync(manifestPath)) {
      throw new Error('ERR_STAGING_MISSING_MANIFEST: Extracted archive does not contain plugin.json');
    }

    // Downloading can outlive a toggle, uninstall or another install in a different process.
    // Use the current vault location, but require a fresh request if the approved target changed.
    releaseMutation = acquirePluginMutation(dataDir);
    const inventory = scanLocalPluginInventory({ ...scanOptions, bypassCache: true });
    const preflight = resolveInstallPreflight(plugin, inventory, preflightOptions);
    guardGitCheckout(preflight);
    const existing = preflight.existingInstall;
    const previous = initial.existingInstall;
    if ((preflight.action === 'replace-local' && getReplacementKey(plugin, preflight.conflict) !== replacementKey) ||
        initial.action !== preflight.action || initial.targetDir !== preflight.targetDir ||
        initial.effectivePluginName !== preflight.effectivePluginName ||
        initial.applyScopedRewrite !== preflight.applyScopedRewrite ||
        previous?.name !== existing?.name || previous?.version !== existing?.version ||
        previous?.repositoryUrl !== existing?.repositoryUrl || previous?.repositoryRoot !== existing?.repositoryRoot ||
        !isDeepStrictEqual(previous?.receipt, existing?.receipt) ||
        !isDeepStrictEqual(previous?.capabilities, existing?.capabilities)) {
      throw new Error('ERR_UPDATE_TARGET_MISMATCH: The installed plugin changed during download. Retry the operation.');
    }
    const isUpdatingParked = Boolean(existing?.parkedByMarket);
    const existingReceipt = existing?.receipt || null;
    sweepRetiredBinaries(dataDir);

    let effectivePluginName;
    let compatibilityNotes = [];
    if (preflight.applyScopedRewrite) {
      const rw = applyScopedIsolationRewrite(stagingBundleDir, {
        canonicalName: plugin.canonicalName,
        scopedName: preflight.effectivePluginName,
        fallbackDisplayName: plugin.displayName,
      });
      effectivePluginName = rw.manifest.name;
      compatibilityNotes = rw.compatibilityNotes;
    } else {
      // Ensure 15-field purity & true one-click activation (never inject disabled: true)
      const authoritativeManifestPath = existsSync(dotManifestPath) ? dotManifestPath : manifestPath;
      const rawManifest = parseJsonc(readFileSync(authoritativeManifestPath, 'utf8'));
      const cleanManifest = sanitizeNativePluginManifest(rawManifest);
      delete cleanManifest.disabled;
      effectivePluginName = cleanManifest.name;
      const serializedClean = `${JSON.stringify(cleanManifest, null, 2)}\n`;
      writeFileSync(manifestPath, serializedClean, 'utf8');
      if (existsSync(dotManifestPath)) {
        writeFileSync(dotManifestPath, serializedClean, 'utf8');
      }
    }

    if ((!existing || effectivePluginName !== existing.name) &&
        ((samePluginName(effectivePluginName, PLUGIN_ID) && plugin.id !== SELF_CATALOG_ID) || inventory.installed.some(loc =>
          !(existing && loc.scope === existing.scope && loc.path === existing.path) &&
          (samePluginName(loc.name, effectivePluginName) || samePluginName(loc.dir, effectivePluginName))))) {
      throw new Error(`ERR_UPDATE_TARGET_MISMATCH: Plugin name "${effectivePluginName}" is already in use.`);
    }
    const targetDir = assertSafePluginDir(preflight.targetDir);
    const staged = scanLocalPluginComponents(stagingBundleDir, targetDir, effectivePluginName, null);
    const capabilities = mergeCapabilityProfiles(plugin.capabilities, staged.capabilities);
    const verifiedPlugin = { ...plugin, capabilities };
    const escalation = getUpdateEscalation(verifiedPlugin, preflight, dlInfo.sha256);
    if (confirmEscalation && approvalKey && !escalation.escalated) {
      throw new Error('ERR_UPDATE_APPROVAL_CHANGED: The update changed after the capability confirmation. Refresh and retry.');
    }
    if ((preflight.action === 'update' || approvalKey) && escalation.escalated &&
        (!confirmEscalation || approvalKey !== escalation.approvalKey)) {
      safeRemoveDirBestEffort(stagingRootDir);
      return {
        ok: false,
        status: 'CAPABILITY_ESCALATION_CONFIRM_REQUIRED',
        installedVersion: existing?.version || existing?.receipt?.installedVersion,
        targetVersion: plugin.version,
        escalation,
      };
    }
    if (samePluginName(targetDir, PLUGIN_ID) && plugin.id !== SELF_CATALOG_ID) {
      throw new Error('ERR_UPDATE_TARGET_MISMATCH: The marketplace directory is reserved.');
    }
    const targetRootDir = isUpdatingParked ? disabledDir : pluginsDir;
    const targetPluginDir = join(targetRootDir, targetDir);
    // Recheck after downloading, including directories without a readable manifest and parked copies.
    const candidateTargets = [targetPluginDir];
    if (inventory.disabledPluginsDir) candidateTargets.push(join(inventory.disabledPluginsDir, targetDir));
    if (!existing && candidateTargets.some((path) => entryExistsOrLocked(path))) {
      if (preflight.action !== 'install-scoped') throw new Error(`ERR_TARGET_DIR_EXISTS: Directory "${targetDir}" is occupied.`);
      throw new Error(`ERR_SCOPED_TARGET_OCCUPIED: 隔离目录 "${targetDir}" 已存在，请核对已安装的副本。`);
    }
    targetPluginDirForErr = targetPluginDir;
    const preservePaths = [
      ...new Set([
        ...(Array.isArray(existingReceipt?.preservePaths) ? existingReceipt.preservePaths : []),
        ...(Array.isArray(plugin.distribution?.preservePaths) ? plugin.distribution.preservePaths : []),
      ]),
    ];
    const previousManagedFiles = Array.isArray(existingReceipt?.managedFiles) ? existingReceipt.managedFiles : existing ? null : [];

    // Snapshot lightweight lock-safe rollback backup if updating/replacing an existing directory
    installStage = 'backup';
    const incomingManagedFiles = listAllRelFiles(stagingBundleDir, { tolerateLockErrors: false })
      .filter((rel) => rel !== '.agy-market-receipt.json')
      .sort();

    if (preflight.action === 'replace-local' && !existing.isSymlink) {
      const hostEntry = /^(?:\.antigravity-plugin\/plugin\.json|mcp_config\.json|mcp\.json|com\.google\.antigravity\/mcp_config\.json|hooks\.json|hooks\/hooks\.json|sidecars\.json|sidecars\/[^/]+\/sidecar\.json|skills\/[^/]+\/SKILL\.md|themes\/[^/]+\.json|agents\/[^/]+\/agent\.md|(?:agents|rules)\/[^/]+\.md)$/i;
      const linkedComponent = /^(?:skills|agents|rules|hooks|sidecars|themes)(?:\/[^/]+)?$/i;
      const preserve = createPreserveMatcher(preservePaths, targetPluginDir);
      const links = new Set();
      const existingFiles = listAllRelFiles(targetPluginDir, { deferredLinks: links });
      const managed = new Set(previousManagedFiles || []);
      const incoming = new Set(incomingManagedFiles);
      const leftover = existingFiles.find(rel => hostEntry.test(rel) &&
        (preserve(rel) || (!incoming.has(rel) && !managed.has(rel)))) ||
        [...links].find(rel => (hostEntry.test(rel) || linkedComponent.test(rel)) && (!managed.has(rel) || preserve(rel)));
      if (leftover) {
        throw new Error(`ERR_PLUGIN_LAYOUT_CONFLICT: 替换后会保留原插件的宿主组件 "${leftover}"。请选择隔离安装，或先备份并移走该组件。 Choose isolated install or move this local component before replacing the plugin.`);
      }
    }

    const backupFiles = snapshotBackupSafe(targetPluginDir, backupDir, {
      previousManagedFiles, incomingFiles: incomingManagedFiles, preservePaths,
    });

    const receipt = buildInstallReceipt({
      plugin: verifiedPlugin,
      track,
      installedDir: targetDir,
      effectivePluginName,
      scopedRewriteApplied: preflight.applyScopedRewrite,
      previousInstalledAt: existingReceipt?.installedAt || null,
      actualSha256: dlInfo.sha256,
      preservePaths,
      managedFiles: incomingManagedFiles,
    });

    // Write crash-recovery journal BEFORE touching target plugin directory
    const journal = {
      op: preflight.action,
      dir: targetDir,
      targetIdentity: readJournalTargetIdentity(targetPluginDir, stagingBundleDir),
      pluginsDir: resolve(pluginsDir),
      parkedByMarket: isUpdatingParked,
      fromVersion: preflight.existingInstall?.version || null,
      toVersion: plugin.version,
      stagingRootDir,
      stagingBundleDir,
      backupDir: existsSync(backupDir) ? backupDir : null,
      backupFiles,
      trackAdditions: !existing || Array.isArray(backupFiles),
      snapshotIntegrity: {
        staging: snapshotDigest(stagingBundleDir),
        backup: backupFiles ? snapshotDigest(backupDir, backupFiles) : null,
      },
      preservePaths,
      previousManagedFiles,
      receipt,
      startedAt: new Date().toISOString(),
    };
    // Preflight only permits a changed catalog ID for the same Track 2 repository ID and plugin root.
    if (preflight.action === 'update' && existingReceipt?.id && existingReceipt.id !== receipt.id) {
      journal.favoriteTransfer = { id: existingReceipt.id, repositoryUrl: normalizeRepoUrl(existingReceipt.repositoryUrl) };
    }

    installStage = 'sync';
    const syncStats = syncDirectoryLockSafe({
      stagingBundleDir,
      targetPluginDir,
      dataDir,
      preservePaths,
      previousManagedFiles,
      writeOverride,
      reserveNewFiles: !existing,
      onFileWritten: trackRollbackAdditions(journal),
      beforeWrite() {
        writePendingJournal(dataDir, journal);
        journalPending = true;
      },
      onRootCreated() { bindPendingJournalRoot(dataDir, journal, targetPluginDir); },
    });

    const verifiedManagedFiles = Array.isArray(syncStats.managedFiles)
      ? [...new Set(syncStats.managedFiles.filter((rel) => rel !== '.agy-market-receipt.json'))].sort()
      : incomingManagedFiles;
    if (JSON.stringify(verifiedManagedFiles) !== JSON.stringify(receipt.managedFiles || [])) {
      receipt.managedFiles = verifiedManagedFiles;
    }

    commitJournalReceipt(dataDir, targetPluginDir, journal);

    // Clear journal & temporary staging artifacts (best-effort so brief Windows Defender locks never fail a finished update)
    clearPendingJournal(dataDir);
    journalPending = false;
    safeRemoveDirBestEffort(stagingRootDir);
    safeRemoveDirBestEffort(backupDir);

    releaseMutation();
    releaseMutation = null;

    // Check if an already-enabled MCP plugin needs server reload (skip if parked/disabled)
    const enabledByDir = readHostEnabledMapReadOnly(configDir);
    const isEnabled = !isUpdatingParked && enabledByDir.get(targetDir) !== false;
    const mcpServers = capabilities.mcpServers;
    let reloadRequired = false;
    let mcpRefreshed = false;

    if (preflight.action === 'update' && isEnabled && mcpServers.length > 0) {
      const refreshRes = await tryOpportunisticMcpRefresh(effectivePluginName, mcpServers, activeFetch);
      mcpRefreshed = Boolean(refreshRes.refreshed);
      reloadRequired = !mcpRefreshed;
    }

    // Re-scan single installed plugin for accurate Sidecar pill URI & local capabilities
    const postInventory = scanLocalPluginInventory({ configDir, pluginsDir, dataDir });
    const installedRecord = postInventory.installed.find((x) => x.dir === targetDir) || null;
    const mergedCaps = mergeCapabilityProfiles(installedRecord?.capabilities, capabilities);
    const activation = classifyActivationRequirement(mergedCaps, {
      retiredBinaries: syncStats.retiredBinaries,
      reloadRequired,
      mcpRefreshed,
      action: preflight.action,
      installedDir: targetDir,
    });
    const restartRequired = activation.level === 'host-restart' || syncStats.retiredBinaries.length > 0;

    return {
      ok: true,
      status: 'INSTALLED',
      action: preflight.action,
      isSelfUpdate: samePluginName(targetDir, PLUGIN_ID),
      installedDir: targetDir,
      effectivePluginName,
      scopedRewriteApplied: preflight.applyScopedRewrite,
      parkedByMarket: isUpdatingParked,
      version: plugin.version,
      channelUsed: dlInfo.channelUsed,
      customizationUri: `customization://${targetDir}`,
      sidecarPane: installedRecord?.sidecarPane || null,
      reloadRequired,
      restartRequired,
      activation,
      compatibilityNotes,
      retiredBinaries: syncStats.retiredBinaries,
      receipt,
    };
  } catch (err) {
    // Recovery needs the staged bundle when syncing or persisting the receipt failed.
    if (!journalPending) {
      safeRemoveDirBestEffort(stagingRootDir);
      safeRemoveDirBestEffort(backupDir);
    }
    const relPath =
      targetPluginDirForErr && err?.path ? relative(targetPluginDirForErr, String(err.path)) : '';
    throw annotateLockError(err, installStage, relPath);
  } finally {
    releaseMutation?.();
  }
}

function removeMarketPluginFilesInternal(options) {
  const dataDir = options.dataDir || resolveMarketDataDir();
  const release = acquirePluginMutation(dataDir);
  try {
    return removePluginUnderLock({ ...options, dataDir });
  } finally {
    release();
  }
}

function removePluginUnderLock({
  dir,
  configDir = resolveAntigravityConfigDir(),
  pluginsDir: explicitPluginsDir = '',
  dataDir = resolveMarketDataDir(),
  workspaceUris = [],
  builtinPluginsDir = '',
  catalogCapabilities = null,
  expectedInstall = null,
  removeFavorite = false,
  catalogPlugins = [],
  nowMs = Date.now(),
  rmOverride = null,
  unlinkOverride = null,
  renameOverride = null,
  linkInfoOverride = null,
  unlinkLinkOverride = null,
}) {
  const safeDir = assertSafePluginDir(dir);
  if (samePluginName(safeDir, PLUGIN_ID)) {
    throw new Error('ERR_CANNOT_SELF_DELETE: Manage agy-market itself via customization://agy-market');
  }
  const pluginsDir = explicitPluginsDir ? resolve(explicitPluginsDir) : resolvePluginsDir(configDir);
  const disabledDir = resolveDisabledPluginsDir(dataDir);
  // A --dest override selects an active directory. Only the configured host
  // plugin root owns the shared disabled vault and the host's favorite records.
  const hostPluginsDir = resolvePluginsDir(configDir);
  const isHostRoot = isHostPluginsDir(pluginsDir, configDir);
  const activeTarget = resolve(pluginsDir, safeDir);
  const parkedTarget = resolve(disabledDir, safeDir);

  const activeLinkInfo =
    typeof linkInfoOverride === 'function'
      ? linkInfoOverride(pluginsDir, safeDir) || isDirectorySymlinkOrJunction(pluginsDir, safeDir)
      : isDirectorySymlinkOrJunction(pluginsDir, safeDir);
  const parkedLinkInfo = !isHostRoot ? null :
    typeof linkInfoOverride === 'function'
      ? linkInfoOverride(disabledDir, safeDir) || isDirectorySymlinkOrJunction(disabledDir, safeDir)
      : isDirectorySymlinkOrJunction(disabledDir, safeDir);

  const hasActive = Boolean(activeLinkInfo?.lstat) || existsSync(activeTarget);
  const hasParked = isHostRoot && (Boolean(parkedLinkInfo?.lstat) || existsSync(parkedTarget));

  if (!hasActive && !hasParked) {
    if (expectedInstall?.key) throw new Error('ERR_UNINSTALL_TARGET_CHANGED: The selected installation has changed.');
    if ((Array.isArray(workspaceUris) && workspaceUris.length > 0) || builtinPluginsDir) {
      const inv = scanLocalPluginInventory({
        configDir,
        pluginsDir,
        dataDir,
        workspaceUris,
        builtinPluginsDir,
        linkInfoOverride,
      });
      const wsMatch = inv.installed.find(
        (item) => item.scope === 'workspace' && (item.dir === safeDir || item.name === safeDir),
      );
      if (wsMatch) {
        throw new Error(
          `ERR_CANNOT_UNINSTALL_WORKSPACE: Plugin "${safeDir}" is a workspace-scoped plugin and cannot be uninstalled from global plugins`,
        );
      }
      const builtinMatch = inv.installed.find(
        (item) => item.scope === 'builtin' && (item.dir === safeDir || item.name === safeDir),
      );
      if (builtinMatch) {
        throw new Error(
          `ERR_CANNOT_UNINSTALL_BUILTIN: Plugin "${safeDir}" is a built-in plugin and cannot be uninstalled`,
        );
      }
    }
    const pending = readPendingPluginUpdate(dataDir, isHostRoot ? [activeTarget, parkedTarget] : [activeTarget], hostPluginsDir);
    if (pending) discardPendingPluginUpdate(dataDir, pending);
    const activation = classifyActivationRequirement({}, { action: 'uninstall' });
    return {
      publicResult: {
        removed: false,
        locked: false,
        retiredBinaries: [],
        hadMcp: false,
        restartRequired: false,
        activation,
        customizationUri: `customization://${safeDir}`,
      },
      mcpServers: [],
      effectivePluginName: safeDir,
      mergedCaps: {},
    };
  }

  // Sweep any previously retired binaries before uninstalling the target plugin
  sweepRetiredBinaries(dataDir);

  // Snapshot manifest, receipt, capabilities, MCP state, and repoSlug BEFORE removing files
  // Inventory presents the active manifest first. A parked copy under the same name
  // becomes visible after removing the active one and can be managed separately.
  const activeManifest = hasActive && hasAnyPluginManifest(activeTarget);
  const parkedManifest = hasParked && hasAnyPluginManifest(parkedTarget);
  const snapshotDir = activeManifest || (hasActive && !parkedManifest) ? activeTarget : parkedTarget;
  const removeParked = snapshotDir === parkedTarget;
  const activeTargetCheck = tryLstatSync(activeTarget);
  const removeActive = snapshotDir === activeTarget ||
    (removeParked && Boolean(activeTargetCheck.stat?.isDirectory() && !isPathSymlinkOrJunction(activeTarget, activeTargetCheck.stat)) && isRetiredPluginRemnant(activeTarget, dataDir));
  const targets = [removeActive && activeTarget, removeParked && parkedTarget].filter(Boolean);
  const pending = readPendingPluginUpdate(dataDir, targets, resolvePluginsDir(configDir));

  let manifest = null;
  const resolvedSnapshotManifest = resolvePluginManifestPath(snapshotDir);
  const snapshotManifestPath = resolvedSnapshotManifest ? resolvedSnapshotManifest.manifestPath : join(snapshotDir, 'plugin.json');
  if (resolvedSnapshotManifest) {
    try {
      manifest = parseJsonc(readFileSync(snapshotManifestPath, 'utf8'));
    } catch {
      manifest = null;
    }
  }

  let receipt = null;
  const snapshotReceiptPath = join(snapshotDir, '.agy-market-receipt.json');
  if (existsSync(snapshotReceiptPath)) {
    try {
      receipt = JSON.parse(readFileSync(snapshotReceiptPath, 'utf8'));
    } catch {
      receipt = null;
    }
  }

  if (expectedInstall && (expectedInstall.parked !== removeParked || !existsSync(snapshotManifestPath) ||
      (Object.hasOwn(expectedInstall, 'key') &&
        expectedInstall.key !== localUninstallKey(snapshotDir, manifest || { name: safeDir }, receipt)) ||
      expectedInstall.name !== String(manifest?.name || safeDir) || expectedInstall.id !== (receipt?.id || '') ||
      (Object.hasOwn(expectedInstall, 'repositoryUrl') &&
        expectedInstall.repositoryUrl !== resolveLocalPluginSource(snapshotDir, manifest || {}, receipt).repositoryUrl))) {
    throw new Error('ERR_UNINSTALL_TARGET_CHANGED: The selected installation has changed.');
  }
  if (!activeManifest && !parkedManifest && !receipt && !pending && existsSync(snapshotDir) &&
      !(removeParked ? parkedLinkInfo : activeLinkInfo)?.isSymlink && !isRetiredPluginRemnant(snapshotDir, dataDir)) {
    throw new Error('ERR_UNINSTALL_TARGET_CHANGED: Cannot identify the files at the selected path.');
  }

  let components = null;
  try {
    if (existsSync(snapshotDir)) {
      components = scanLocalPluginComponents(snapshotDir, safeDir, String(manifest?.name || safeDir), receipt);
    }
  } catch {
    components = null;
  }

  const installed = isHostRoot
    ? scanLocalPluginInventory({ configDir, pluginsDir, dataDir, workspaceUris, builtinPluginsDir,
        linkInfoOverride, catalogPlugins, bypassCache: true }).installed
    : [];
  const selectedLocal = installed.find(loc => loc.scope === 'global' && loc.dir === safeDir);
  const repository = normalizeRepoUrl(receipt?.repositoryUrl || (!selectedLocal?.inferredRepository && selectedLocal?.repositoryUrl));
  const matchedCatalog = findCatalogEntryForLocal(selectedLocal, catalogPlugins, installed);
  const root = receipt?.pluginRoot || selectedLocal?.repositoryRoot ||
    (matchedCatalog && normalizePluginRoot(matchedCatalog.repository?.pluginRoot));
  const mergedCaps = mergeCapabilityProfiles(components?.capabilities, matchedCatalog?.capabilities || catalogCapabilities);
  const mcpServers = [...new Set([...(components?.mcpServerKeys || []), ...(mergedCaps.mcpServers || [])])];
  const hadMcp = Boolean(
    components?.hasMcp ||
      mcpServers.length > 0 ||
      mergedCaps.badges.includes('mcp-stdio') ||
      mergedCaps.badges.includes('mcp-remote'),
  );
  const effectivePluginName = String(receipt?.effectivePluginName || manifest?.name || safeDir);

  let repoSlug =
    parseGithubRepoSlug(receipt?.repositoryUrl) ||
    parseGithubRepoSlug(manifest?.repository) ||
    parseGithubRepoSlug(manifest?.homepage) ||
    null;
  if (!repoSlug && existsSync(join(snapshotDir, 'package.json'))) {
    try {
      const pkg = parseJsonc(readFileSync(join(snapshotDir, 'package.json'), 'utf8'));
      repoSlug = parseGithubRepoSlug(pkg?.repository) || parseGithubRepoSlug(pkg?.homepage) || null;
    } catch {
      /* ignore */
    }
  }
  if (!repoSlug && receipt?.id) {
    const idMatch = /^([A-Za-z0-9-]+)__([A-Za-z0-9_.-]+?)(?:--.*)?$/.exec(String(receipt.id).trim());
    if (idMatch) {
      repoSlug = parseGithubRepoSlug(normalizeRepoUrl(`https://github.com/${idMatch[1]}/${idMatch[2]}`));
    }
  }

  const rmFn = typeof rmOverride === 'function' ? rmOverride : rmSync;
  const unlinkFn = typeof unlinkOverride === 'function' ? unlinkOverride : unlinkSync;
  const renameFn = typeof renameOverride === 'function' ? renameOverride : renameSync;
  const unlinkLinkFn =
    typeof unlinkLinkOverride === 'function' ? unlinkLinkOverride : removeSymlinkOrJunctionOnly;

  const hasCustomRmOverride = typeof rmOverride === 'function';
  const hasCustomRenameOverride = typeof renameOverride === 'function';
  const hasCustomUnlinkOverride = typeof unlinkOverride === 'function';

  function removeOneTarget(targetPath, linkInfo) {
    if (linkInfo?.isSymlink) {
      try {
        unlinkLinkFn(targetPath);
        return { removed: true, locked: false, retired: [], error: null };
      } catch (err) {
        if (LOCK_ERROR_CODES.has(err?.code)) {
          const stillThere = existsSync(join(targetPath, 'plugin.json')) || existsSync(targetPath);
          return { removed: !stillThere, locked: true, retired: [], error: stillThere ? err : null };
        }
        throw err;
      }
    }

    const fallbackLockedCleanup = (lockErr) => {
      const retired = cleanupLockedPluginDir({
        targetDir: targetPath,
        dataDir,
        nowMs,
        unlinkFn,
        renameFn,
        hasCustomUnlinkOverride,
      });
      const manifestGone = !hasAnyPluginManifest(targetPath);
      return {
        removed: manifestGone,
        locked: true,
        retired,
        error: manifestGone ? null : lockErr,
      };
    };

    // Prefer same-volume NTFS rename-before-delete (move out to staging trash, then delete there)
    // so an active Sidecar handle never causes in-place STATUS_DELETE_PENDING / ENOTEMPTY.
    if (!hasCustomRmOverride || hasCustomRenameOverride) {
      const movedOut = tryMoveDirToStagingTrash(targetPath, {
        dataDir,
        nowMs,
        renameFn,
        prefix: `uninstall-${safeDir}`,
      });
      if (movedOut.moved) {
        return { removed: true, locked: false, retired: [], error: null };
      }
      const moveErr = movedOut.error;
      if (DIR_REMOVE_LOCK_CODES.has(moveErr?.code)) {
        return fallbackLockedCleanup(moveErr);
      }
      if (moveErr?.code !== 'EXDEV') {
        throw moveErr;
      }
    }

    try {
      rmFn(targetPath, { recursive: true, force: true });
      return { removed: true, locked: false, retired: [], error: null };
    } catch (err) {
      if (!DIR_REMOVE_LOCK_CODES.has(err?.code)) {
        throw err;
      }
      return fallbackLockedCleanup(err);
    }
  }

  function matchesFavorite(key, sources) {
    if (!selectedLocal) return false;
    if (key === selectedLocal.favoriteKey) return true;
    const pinned = sources[key];
    if (pinned?.catalogOrigin && (!repository || createHash('sha256').update(repository).digest('hex') !== pinned.catalogOrigin)) return false;
    if (pinned?.repositoryUrl && normalizeRepoUrl(pinned.repositoryUrl) !== repository) return false;
    if (pinned?.pluginRoot && (!root || normalizePluginRoot(root) !== pinned.pluginRoot)) return false;
    if (matchLegacyLocalFavorite(key, installed, pinned) === selectedLocal) return true;
    if (key === matchedCatalog?.id) return true;
    if (key !== safeDir && key !== receipt?.id) return false;
    return !catalogPlugins.some(entry => entry.id === key) &&
      !installed.some(loc => loc !== selectedLocal && (loc.dir === key || loc.receipt?.id === key));
  }
  if (!removeFavorite && selectedLocal) {
    // Preserve the source before deleting its last on-disk manifest and receipt.
    const source = makeFavoriteSource(manifest?.displayName || manifest?.name || safeDir,
      parseGithubRepoSlug(repository)?.url, root,
      receipt?.githubSource?.trackBranch);
    updatePrefsOnDisk(dataDir, current => {
      const favoriteSources = { ...current.favoriteSources };
      const savedKeys = current.favorites.filter(key => matchesFavorite(key, current.favoriteSources));
      if (!savedKeys.length) return null;
      for (const key of savedKeys) {
        const pinned = favoriteSources[key];
        if (!pinned?.repositoryUrl && !pinned?.catalogOrigin) favoriteSources[key] = source;
        else if (source.repositoryUrl && normalizeRepoUrl(pinned.repositoryUrl) === repository) {
          favoriteSources[key] = { ...pinned, pluginRoot: pinned.pluginRoot || source.pluginRoot,
            trackBranch: pinned.trackBranch || source.trackBranch };
        }
      }
      return { favoriteSources };
    });
  }

  const parkedRes = removeParked ? removeOneTarget(parkedTarget, parkedLinkInfo) : null;
  const activeRes = removeActive ? removeOneTarget(activeTarget, activeLinkInfo) : null;

  const retiredBinaries = [...new Set([...(parkedRes?.retired || []), ...(activeRes?.retired || [])])];
  const locked = Boolean(parkedRes?.locked || activeRes?.locked);
  const lastError = activeRes?.error || parkedRes?.error || null;
  const manifestStillPresent =
    targets.some(target => hasAnyPluginManifest(target));
  const removed =
    !manifestStillPresent &&
    Boolean((parkedRes ? parkedRes.removed : true) && (activeRes ? activeRes.removed : true));

  // Post-removal hygiene: purge stale GitHub cache files for this repoSlug & optional favorite cleanup
  if (removed) {
    if (pending) discardPendingPluginUpdate(dataDir, pending);
    if (repoSlug) {
      const ghCacheDir = join(dataDir, 'cache', 'github');
      if (existsSync(ghCacheDir)) {
        const cacheKey = safeGithubCacheKey(repoSlug.owner, repoSlug.repo);
        const exactFiles = new Set([
          `updates-${cacheKey}.json`,
          `repo-meta-${cacheKey}.json`,
          `discussions-gql-${cacheKey}.json`,
        ]);
        const branchPrefix = `branch-${cacheKey}-`;
        try {
          for (const fname of readdirSync(ghCacheDir)) {
            if (exactFiles.has(fname) || (fname.startsWith(branchPrefix) && fname.endsWith('.json'))) {
              try {
                rmSync(join(ghCacheDir, fname), { force: true });
              } catch {
                /* non-fatal */
              }
            }
          }
        } catch {
          /* non-fatal */
        }
      }
    }

    if (removeFavorite && selectedLocal) {
      try {
        updatePrefsOnDisk(dataDir, current => {
          const favorites = current.favorites.filter(key => !matchesFavorite(key, current.favoriteSources));
          return favorites.length === current.favorites.length ? null : { favorites };
        });
      } catch {
        /* File removal already succeeded; favorite cleanup remains best effort. */
      }
    }
  }

  const activation = classifyActivationRequirement(mergedCaps, {
    retiredBinaries,
    lockedOnRemove: locked,
    action: 'uninstall',
  });

  const publicResult = {
    removed,
    locked,
    retiredBinaries,
    hadMcp,
    restartRequired: activation.level !== 'instant',
    activation,
    customizationUri: `customization://${safeDir}`,
    ...(!removed && lastError ? { error: lastError?.message || String(lastError) } : {}),
  };

  return {
    publicResult,
    mcpServers: isHostRoot ? mcpServers : [],
    effectivePluginName,
    mergedCaps,
  };
}

/**
 * Removes installed global plugin files cleanly (lock-safe on Windows, symlink-safe on all OSes)
 * from active `plugins/<dir>` and/or parked `disabled-plugins/<dir>` without ever touching `config.json`.
 */
export function removeMarketPluginFiles(options = {}) {
  return removeMarketPluginFilesInternal(options).publicResult;
}

/**
 * Async uninstall wrapper around `removeMarketPluginFiles` that additionally performs
 * opportunistic `RefreshMcpServers` reload when an MCP plugin was removed.
 */
export async function uninstallPlugin(options = {}) {
  const { fetchImpl = defaultProxyFetch, ...rest } = options || {};
  const activeFetch = resolveEffectiveFetch(fetchImpl);
  const { publicResult, mcpServers, effectivePluginName, mergedCaps } = removeMarketPluginFilesInternal(rest);

  if (publicResult.removed && publicResult.hadMcp && mcpServers.length > 0) {
    const refreshRes = await tryOpportunisticMcpRefresh(effectivePluginName, mcpServers, activeFetch);
    if (refreshRes.refreshed) {
      const activation = classifyActivationRequirement(mergedCaps, {
        retiredBinaries: publicResult.retiredBinaries,
        lockedOnRemove: publicResult.locked,
        reloadRequired: false,
        mcpRefreshed: true,
        action: 'uninstall',
      });
      return {
        ...publicResult,
        mcpRefreshed: true,
        restartRequired: activation.level !== 'instant',
        activation,
      };
    }
  }

  return {
    ...publicResult,
    mcpRefreshed: false,
  };
}
