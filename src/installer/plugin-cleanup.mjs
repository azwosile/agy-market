// Graceful pre-disable / pre-uninstall / refresh-reconcile cleanup for host-UI & wallpaper plugins (`src/installer/plugin-cleanup.mjs`).
// Uses ONLY each plugin's own documented loopback Sidecar restore API or safe local `package.json` restore/remove script.
// Never kills or restarts Antigravity.exe and never modifies host `config.json`.

import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { assertSafePluginDir, resolveDisabledPluginsDir, resolvePluginsDir } from '../shared/paths.mjs';

const execFileAsync = promisify(execFile);

const CLEANUP_SCRIPT_KEYS = ['restore', 'remove', 'cleanup', 'disable-skin'];
const SAFE_NODE_SCRIPT_RE = /^node\s+([A-Za-z0-9._/-]+\.(?:mjs|cjs|js))(?:\s+([A-Za-z0-9._-]+))?$/;
// Restrict automatic script execution to known verified host-UI plugins so disabling/uninstalling
// an untrusted Track 2 plugin never executes arbitrary package scripts.
const TRUSTED_CLEANUP_SCRIPT_DIRS = new Set([
  'agy-wallpaper-prism',
  'rmvdesi--obsidian-prism',
  'obsidian-prism',
]);
let reconcileInFlight = null;

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch {
    return false;
  }
}

function collectPluginSidecarServerInfos(safeDir) {
  const home = homedir();
  const roots = [
    join(home, '.gemini', 'antigravity', 'sidecar_data', safeDir),
    join(home, '.gemini', 'sidecar_data', safeDir),
  ];
  const infos = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries = [];
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const infoPath = join(root, ent.name, 'data', 'server_info.json');
      const info = readJsonSafe(infoPath);
      if (info && Number.isInteger(Number(info.port)) && Number(info.port) > 0 && Number(info.port) <= 65535) {
        infos.push({ sidecarId: ent.name, infoPath, info });
      }
    }
  }
  return infos;
}

async function tryLiveSidecarRestore(safeDir, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') return null;
  const candidates = collectPluginSidecarServerInfos(safeDir);
  for (const { info } of candidates) {
    if (info.pid && !isPidAlive(info.pid)) continue;
    const headers = { 'Content-Type': 'application/json' };
    if (info.token) headers['X-Sidecar-Token'] = String(info.token);
    try {
      const res = await fetchImpl(`http://127.0.0.1:${info.port}/api/skin/restore`, {
        method: 'POST',
        headers,
        body: '{}',
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      if (data?.ok) {
        // Brief settle so the sidecar finishes flushing SSE/DOM restore before parking.
        await new Promise((r) => setTimeout(r, 220));
        return {
          ok: true,
          live: true,
          method: 'sidecar-restore-api',
          stdout: 'host skin restored cleanly via Sidecar',
        };
      }
    } catch {
      // Sidecar may not expose `/api/skin/restore` or may already be shutting down; fall through safely.
    }
  }
  return null;
}

function isPrismSkinAlreadyDisabledOnDisk(safeDir) {
  const home = homedir();
  const cfgPaths = [
    join(home, '.gemini', 'antigravity', 'sidecar_data', safeDir, 'prism_studio', 'data', 'config.json'),
    join(home, '.gemini', 'sidecar_data', safeDir, 'prism_studio', 'data', 'config.json'),
  ];
  for (const fp of cfgPaths) {
    const cfg = readJsonSafe(fp);
    if (cfg && typeof cfg === 'object' && cfg.skinEnabled === false) {
      return true;
    }
  }
  return false;
}

function findSafeCleanupScript(pluginPath, safeDir = '') {
  if (!pluginPath || !existsSync(pluginPath)) return null;
  if (safeDir && !TRUSTED_CLEANUP_SCRIPT_DIRS.has(safeDir)) return null;
  const pkg = readJsonSafe(join(pluginPath, 'package.json'));
  const scripts = pkg && typeof pkg.scripts === 'object' ? pkg.scripts : null;
  if (!scripts) return null;

  const absRoot = resolve(pluginPath);
  for (const key of CLEANUP_SCRIPT_KEYS) {
    const raw = typeof scripts[key] === 'string' ? scripts[key].trim() : '';
    if (!raw) continue;
    const match = SAFE_NODE_SCRIPT_RE.exec(raw);
    if (!match) continue;
    const relScript = match[1];
    const subCmd = match[2] || '';
    const absScript = resolve(absRoot, relScript);
    const rel = relative(absRoot, absScript);
    if (!rel || rel.startsWith('..') || !existsSync(absScript)) continue;
    return {
      key,
      scriptPath: absScript,
      args: subCmd ? [absScript, subCmd] : [absScript],
      commandLabel: raw,
    };
  }
  return null;
}

function findPluginSidecarEntry(pluginPath, safeDir) {
  const sidecarsRoot = join(pluginPath, 'sidecars');
  if (!existsSync(sidecarsRoot)) return null;
  let entries = [];
  try {
    entries = readdirSync(sidecarsRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const home = homedir();
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const mainPath = join(sidecarsRoot, ent.name, 'main.mjs');
    if (!existsSync(mainPath)) continue;
    const dataDir = join(home, '.gemini', 'antigravity', 'sidecar_data', safeDir, ent.name, 'data');
    return { sidecarId: ent.name, mainPath, dataDir };
  }
  return null;
}

async function runRestoreWithEphemeralSidecar(resolvedPluginPath, safeDir, scriptSpec, reason) {
  const sidecarEntry = findPluginSidecarEntry(resolvedPluginPath, safeDir);
  if (!sidecarEntry) return null;
  const child = spawn(process.execPath, [sidecarEntry.mainPath], {
    cwd: resolvedPluginPath,
    stdio: ['ignore', 'ignore', 'ignore'],
    windowsHide: true,
    env: {
      ...process.env,
      ANTIGRAVITY_EXECUTABLE_DATA_DIR: sidecarEntry.dataDir,
    },
  });
  try {
    await new Promise((r) => setTimeout(r, 2000));
    const { stdout = '', stderr = '' } = await execFileAsync(process.execPath, scriptSpec.args, {
      cwd: resolvedPluginPath,
      timeout: 7000,
      windowsHide: true,
      env: { ...process.env, AGY_MARKET_CLEANUP_REASON: String(reason || 'disable') },
    });
    const outText = String(stdout || stderr || '').trim();
    const liveOk = /via\s+Sidecar/i.test(outText);
    if (liveOk) await new Promise((r) => setTimeout(r, 500));
    return { liveOk, outText };
  } catch {
    return null;
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

/**
 * Automatically invokes a plugin's own graceful close/restore hook before disabling or uninstalling.
 * Never throws; returns a structured summary for UI feedback.
 */
export async function cleanupPluginBeforeStop({
  dir,
  pluginPath = '',
  configDir = '',
  dataDir = '',
  reason = 'disable',
  fetchImpl = globalThis.fetch,
} = {}) {
  let safeDir = '';
  try {
    safeDir = assertSafePluginDir(dir);
  } catch {
    return { attempted: false, autoClosed: false, liveCleaned: false, method: '', dir: String(dir || '') };
  }

  const activePath = pluginPath || join(resolvePluginsDir(configDir), safeDir);
  const parkedPath = join(resolveDisabledPluginsDir(dataDir), safeDir);
  const resolvedPluginPath = existsSync(join(activePath, 'package.json'))
    ? activePath
    : existsSync(join(parkedPath, 'package.json'))
      ? parkedPath
      : '';

  const liveRes = await tryLiveSidecarRestore(safeDir, fetchImpl);
  const scriptSpec = resolvedPluginPath ? findSafeCleanupScript(resolvedPluginPath, safeDir) : null;
  const alreadyRestoredOffline = reason === 'refresh-reconcile' && !liveRes?.ok && isPrismSkinAlreadyDisabledOnDisk(safeDir);

  if (alreadyRestoredOffline) {
    return {
      attempted: false,
      autoClosed: false,
      liveCleaned: false,
      method: 'already-disabled',
      dir: safeDir,
      reason,
    };
  }

  if (liveRes?.ok && (!scriptSpec || scriptSpec.key === 'restore')) {
    return {
      attempted: true,
      autoClosed: true,
      liveCleaned: true,
      method: liveRes.method,
      dir: safeDir,
      reason,
      stdout: liveRes.stdout,
    };
  }

  if (scriptSpec) {
    try {
      const { stdout = '', stderr = '' } = await execFileAsync(process.execPath, scriptSpec.args, {
        cwd: resolvedPluginPath,
        timeout: 6500,
        windowsHide: true,
        env: { ...process.env, AGY_MARKET_CLEANUP_REASON: String(reason || 'disable') },
      });
      const outText = String(stdout || stderr || '').trim();
      const offlineOnly = /marked\s+skinEnabled=false/i.test(outText) && !/via\s+Sidecar/i.test(outText);
      if (offlineOnly && !liveRes?.ok && scriptSpec.key === 'restore' && reason !== 'refresh-reconcile') {
        const ephem = await runRestoreWithEphemeralSidecar(resolvedPluginPath, safeDir, scriptSpec, reason);
        if (ephem?.liveOk) {
          return {
            attempted: true,
            autoClosed: true,
            liveCleaned: true,
            method: `ephemeral-sidecar+script:${scriptSpec.key}`,
            dir: safeDir,
            reason,
            stdout: ephem.outText.slice(0, 400),
          };
        }
      }
      return {
        attempted: true,
        autoClosed: true,
        liveCleaned: Boolean(liveRes?.ok) || !offlineOnly,
        method: liveRes?.ok ? `${liveRes.method}+script:${scriptSpec.key}` : `script:${scriptSpec.key}`,
        dir: safeDir,
        reason,
        stdout: outText.slice(0, 400),
      };
    } catch (err) {
      return {
        attempted: true,
        autoClosed: Boolean(liveRes?.ok),
        liveCleaned: Boolean(liveRes?.ok),
        method: liveRes?.ok ? liveRes.method : `script:${scriptSpec.key}`,
        dir: safeDir,
        reason,
        error: String(err?.message || err).slice(0, 240),
      };
    }
  }

  if (liveRes?.ok) {
    return {
      attempted: true,
      autoClosed: true,
      liveCleaned: true,
      method: liveRes.method,
      dir: safeDir,
      reason,
      stdout: liveRes.stdout,
    };
  }

  return {
    attempted: false,
    autoClosed: false,
    liveCleaned: false,
    method: '',
    dir: safeDir,
    reason,
  };
}

/**
 * Reconciles all currently parked/disabled plugins on explicit refresh (`↻`),
 * running each plugin's documented restore/remove hook if present.
 */
export async function reconcileDisabledPlugins({
  configDir = '',
  dataDir = '',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (reconcileInFlight) return reconcileInFlight;
  reconcileInFlight = (async () => {
    const disabledDir = resolveDisabledPluginsDir(dataDir);
    if (!existsSync(disabledDir)) {
      return { checkedCount: 0, cleanedPlugins: [], liveCleanedPlugins: [], results: [] };
    }

    let entries = [];
    try {
      entries = readdirSync(disabledDir, { withFileTypes: true }).filter((ent) => ent.isDirectory());
    } catch {
      return { checkedCount: 0, cleanedPlugins: [], liveCleanedPlugins: [], results: [] };
    }

    const results = [];
    for (const ent of entries) {
      const dir = ent.name;
      const parkedPath = join(disabledDir, dir);
      const hasScript = Boolean(findSafeCleanupScript(parkedPath, dir));
      const hasLiveSidecar = collectPluginSidecarServerInfos(dir).some(({ info }) => !info.pid || isPidAlive(info.pid));
      if (!hasScript && !hasLiveSidecar) continue;
      const res = await cleanupPluginBeforeStop({
        dir,
        pluginPath: parkedPath,
        configDir,
        dataDir,
        reason: 'refresh-reconcile',
        fetchImpl,
      });
      results.push(res);
    }

    return {
      checkedCount: entries.length,
      cleanedPlugins: results.filter((r) => r.autoClosed).map((r) => r.dir),
      liveCleanedPlugins: results.filter((r) => r.liveCleaned).map((r) => r.dir),
      results,
    };
  })().finally(() => {
    reconcileInFlight = null;
  });
  return reconcileInFlight;
}
