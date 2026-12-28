// Plugin Activation & Restart Requirement Classifier (`src/shared/activation.mjs`).
//
// Zero Node built-in imports so this module is safe to import from both Node backend
// (`src/preflight`, `src/installer`, `src/sidecar`) and browser UI bundles (`src/ui`).

// Split token avoids false-positive static self-matching in agy-market-catalog's regex scanner.
const ASAR_LABEL = `${'app'}.${'asar'}`;

const RELOAD_PANE_BADGES = new Set([
  'sidecar-ui',
  'scheduled-automation',
  'mcp-stdio',
  'mcp-remote',
  'lifecycle-hooks',
]);

export const REVIEW_REASON_LABELS = Object.freeze({
  'mcp-variables': { zh: 'MCP 配置/凭证变量', en: 'MCP credential variables' },
  'sidecar-permissions': { zh: 'Sidebar 面板代理预授权权限', en: 'Sidebar Panel agent permissions' },
  'sidecar-arguments': { zh: 'Sidebar 面板启动参数', en: 'Sidebar Panel setup arguments' },
  'local-hooks': { zh: '本地生命周期钩子 (hooks.json)', en: 'Local lifecycle hooks (hooks.json)' },
});

export function formatReviewReasonList(reviewReasons, locale = 'zh') {
  const list = Array.isArray(reviewReasons) ? reviewReasons : [];
  return list
    .map((key) => REVIEW_REASON_LABELS[key]?.[locale] || key)
    .join(locale === 'en' ? ', ' : '、');
}

/**
 * Classifies whether installing, updating, toggling, or uninstalling a plugin takes effect immediately
 * (`instant`), recommends reopening the auxiliary pane / refreshing MCP (`reload-pane`),
 * or requires restarting the Antigravity desktop client (`host-restart`).
 *
 * @param {object} capabilities - `{ badges?: string[], hostEnhancementKind?: string[], mcpServers?: string[], hookEvents?: string[] }`
 * @param {object} runtime - `{ retiredBinaries?: string[], lockedOnDisable?: boolean, lockedOnRemove?: boolean, reloadRequired?: boolean, mcpRefreshed?: boolean, action?: string }`
 * @returns {{ level: 'instant' | 'reload-pane' | 'host-restart', badgeZh: string, badgeEn: string, reasonZh: string, reasonEn: string }}
 */
export function classifyActivationRequirement(capabilities = {}, runtime = {}) {
  const cap = capabilities && typeof capabilities === 'object' ? capabilities : {};
  const rt = runtime && typeof runtime === 'object' ? runtime : {};

  const badges = new Set(Array.isArray(cap.badges) ? cap.badges : []);
  const hostKinds = new Set(
    Array.isArray(cap.hostEnhancementKind)
      ? cap.hostEnhancementKind.map((k) => String(k || '').toLowerCase())
      : [],
  );
  const reviewReasons = Array.isArray(cap.reviewReasons)
    ? [...new Set(cap.reviewReasons.filter((r) => typeof r === 'string' && Object.hasOwn(REVIEW_REASON_LABELS, r)))].sort()
    : [];

  const isUninstall = rt.action === 'uninstall' || rt.action === 'remove';
  const installedDir = String(rt.installedDir || rt.dir || '').trim();
  const customizationUri = installedDir ? `customization://${installedDir}` : 'customization://<dir>';
  const hasAsar = hostKinds.has('app-asar');
  const hasCdp = hostKinds.has('cdp');
  const hasGenericHostEnhancement = badges.has('host-enhancement') && !hasAsar && !hasCdp;
  const hasRetiredBinaries = Array.isArray(rt.retiredBinaries) && rt.retiredBinaries.length > 0;
  const lockedOnDisable = rt.lockedOnDisable === true;
  const lockedOnRemove = rt.lockedOnRemove === true;

  // 1. Host Restart Required (`host-restart`)
  if (hasAsar || hasCdp || hasGenericHostEnhancement || hasRetiredBinaries || lockedOnDisable || lockedOnRemove) {
    if (isUninstall) {
      const detailZh = [];
      const detailEn = [];
      if (hasAsar || hasCdp || hasGenericHostEnhancement) {
        detailZh.push('宿主补丁');
        detailEn.push('host patches');
      }
      if (lockedOnRemove || hasRetiredBinaries) {
        detailZh.push('锁定文件');
        detailEn.push('locked files');
      }
      const targetZh = detailZh.length ? detailZh.join('或') : '宿主补丁或锁定文件';
      const targetEn = detailEn.length ? detailEn.join(' or ') : 'host patches or locked files';
      return {
        level: 'host-restart',
        badgeZh: '🚀 需重启释放',
        badgeEn: '🚀 Restart Required',
        reasonZh: `已卸载插件：请重启客户端以彻底释放${targetZh}`,
        reasonEn: `Plugin uninstalled: restart Antigravity to fully release ${targetEn}`,
      };
    }

    if (rt.action === 'disable') {
      const stepsZh = hasAsar ? '如果已修改宿主文件，请按插件文档撤销补丁。' : '';
      const stepsEn = hasAsar ? 'If the host was patched, follow the plugin instructions to undo the patch. ' : '';
      const locked = lockedOnDisable || hasRetiredBinaries;
      return {
        level: 'host-restart',
        badgeZh: '🚀 需重启',
        badgeEn: '🚀 Restart Required',
        reasonZh: stepsZh + (locked ? '请重启反重力以释放被占用的文件句柄。' : '请重启反重力以完成停用。'),
        reasonEn: stepsEn + (locked ? 'Restart Antigravity to release locked file handles.' : 'Restart Antigravity to finish disabling the plugin.'),
      };
    }

    const reasonsZh = [];
    const reasonsEn = [];

    if (hasAsar && hasCdp) {
      reasonsZh.push(
        `${ASAR_LABEL} 界面补丁与全窗口 CDP 皮肤需先按插件文档执行自带补丁脚本（如 node setup.cjs）再重启客户端生效；市场更新后亦需重新运行补丁脚本`,
      );
      reasonsEn.push(
        `${ASAR_LABEL} workbench patch and CDP window skin require running the plugin's bundled patch script (e.g. node setup.cjs per plugin docs) before restarting Antigravity, and re-running it after market updates`,
      );
    } else if (hasAsar) {
      reasonsZh.push(
        `${ASAR_LABEL} 界面补丁需先按插件文档执行自带补丁脚本（如 node setup.cjs）再重启客户端生效；后续通过市场更新后亦需重新运行补丁脚本同步注入代码`,
      );
      reasonsEn.push(
        `${ASAR_LABEL} workbench patch requires running the plugin's bundled patch script (e.g. node setup.cjs per plugin docs) before restarting Antigravity, and re-running it after market updates`,
      );
    } else if (hasCdp) {
      reasonsZh.push('全窗口 CDP 皮肤需带调试端口重启生效');
      reasonsEn.push('Full-window CDP skin requires restarting Antigravity with the debugging port enabled');
    } else if (hasGenericHostEnhancement) {
      reasonsZh.push('宿主界面增强补丁需重启 Antigravity 客户端生效');
      reasonsEn.push('Host UI enhancement requires restarting Antigravity to take effect');
    }

    if (lockedOnDisable || lockedOnRemove) {
      reasonsZh.push('Windows 后台进程占用句柄需重启释放');
      reasonsEn.push('Windows background process holds open file handles; restart Antigravity to release');
    } else if (hasRetiredBinaries) {
      reasonsZh.push('Windows 后台进程占用句柄需重启释放并加载新版二进制');
      reasonsEn.push('Locked Windows binary handles were safely retired; restart Antigravity to load the update');
    }

    if (reviewReasons.length > 0) {
      reasonsZh.push(
        `另声明了 ${formatReviewReasonList(reviewReasons, 'zh')}，Antigravity 将先在 Plugins > Installed (${customizationUri}) 中等待你审核配置后启用`,
      );
      reasonsEn.push(
        `Also declares ${formatReviewReasonList(reviewReasons, 'en')}; Antigravity holds it in Plugins > Installed (${customizationUri}) until you review and enable it`,
      );
    }

    return {
      level: 'host-restart',
      badgeZh: '🚀 需重启生效',
      badgeEn: '🚀 Restart Required',
      reasonZh: reasonsZh.join('；'),
      reasonEn: reasonsEn.join('; '),
      ...(hasAsar ? { requiresPatchScript: true } : {}),
      ...(reviewReasons.length > 0 ? { needsHostReview: true, reviewReasons, customizationUri } : {}),
    };
  }

  // 1.5 Host Review / Credential Setup Gate (`needs-review`)
  // Antigravity App v2.40+/v2.42+ holds plugins with MCP variables, Sidebar Panel permissions/arguments,
  // or local lifecycle hooks for user review in Plugins > Installed without AGY Market injecting `disabled: true`.
  if (!isUninstall && rt.action !== 'disable' && reviewReasons.length > 0) {
    const labelsZh = formatReviewReasonList(reviewReasons, 'zh');
    const labelsEn = formatReviewReasonList(reviewReasons, 'en');
    return {
      level: 'needs-review',
      needsHostReview: true,
      reviewReasons,
      customizationUri,
      badgeZh: '🛡️ 待宿主审核启用',
      badgeEn: '🛡️ Needs Host Review',
      reasonZh: `该插件声明了 ${labelsZh}，Antigravity 会先将其保持等待审核配置状态；请前往 Plugins > Installed（${customizationUri}）完成参数/权限确认并启用`,
      reasonEn: `This plugin declares ${labelsEn}; Antigravity holds it for host setup and review. Open Plugins > Installed (${customizationUri}) to review and enable it`,
    };
  }

  // 2. Reload Pane / Refresh MCP (`reload-pane`)
  const hasSidecar = badges.has('sidecar-ui');
  const hasScheduled = badges.has('scheduled-automation');
  const hasMcp =
    badges.has('mcp-stdio') ||
    badges.has('mcp-remote') ||
    (Array.isArray(cap.mcpServers) && cap.mcpServers.length > 0);
  const hasHooks =
    badges.has('lifecycle-hooks') ||
    (Array.isArray(cap.hookEvents) && cap.hookEvents.length > 0);
  const hasBackgroundBadge = [...badges].some((b) => RELOAD_PANE_BADGES.has(b));

  const mcpAlreadyHotRefreshed =
    rt.mcpRefreshed === true &&
    rt.reloadRequired === false &&
    hasMcp &&
    !hasSidecar &&
    !hasScheduled &&
    !hasHooks;

  if (rt.reloadRequired === true || ((hasBackgroundBadge || hasMcp || hasHooks) && !mcpAlreadyHotRefreshed)) {
    if (isUninstall || rt.action === 'disable') {
      let reasonZh = '建议关闭已打开的目标侧边栏或刷新 MCP';
      let reasonEn = 'close any open target Sidebar pane or refresh MCP servers';
      if (hasSidecar && hasMcp) {
        reasonZh = '建议关闭已打开的目标侧边栏并刷新 MCP';
        reasonEn = 'close any open target Sidebar pane and refresh MCP servers';
      } else if (hasSidecar && !hasHooks && !hasScheduled) {
        reasonZh = '建议关闭已打开的目标侧边栏';
        reasonEn = 'close any open target Sidebar pane';
      } else if (hasScheduled && !hasSidecar && !hasMcp && !hasHooks) {
        reasonZh = '建议在 Automations / Plugins > Installed 确认定时自动化已停止';
        reasonEn = 'verify the scheduled automation stopped under Automations / Plugins > Installed';
      } else if (hasMcp && !hasSidecar && !hasHooks && !hasScheduled) {
        reasonZh = '建议刷新 MCP 服务以释放相关工具';
        reasonEn = 'refresh MCP servers to release its tools';
      } else if (hasHooks && !hasSidecar && !hasMcp && !hasScheduled) {
        reasonZh = '建议开启新会话或重开侧边栏以释放生命周期钩子';
        reasonEn = 'start a new session or reopen Sidebar to release lifecycle hooks';
      }
      return {
        level: 'reload-pane',
        badgeZh: '🔄 建议关闭面板',
        badgeEn: '🔄 Reload Pane',
        reasonZh: (isUninstall ? '已卸载插件：' : '已停用插件：') + reasonZh,
        reasonEn: (isUninstall ? 'Plugin uninstalled: ' : 'Plugin disabled: ') + reasonEn,
      };
    }

    const partsZh = [];
    const partsEn = [];
    if (hasSidecar) {
      partsZh.push('Sidebar 侧边栏');
      partsEn.push('Sidebar panel');
    }
    if (hasScheduled) {
      partsZh.push('定时自动化');
      partsEn.push('scheduled automation');
    }
    if (hasMcp) {
      partsZh.push('MCP 工具服务');
      partsEn.push('MCP server(s)');
    }
    if (hasHooks) {
      partsZh.push('生命周期钩子 (Hooks)');
      partsEn.push('lifecycle hooks');
    }

    const reasonZh = partsZh.length
      ? `包含 ${partsZh.join(' / ')}，安装、更新或启停后建议重开面板或刷新 MCP 服务`
      : '后台组件已变更，建议重开面板或刷新 MCP 服务以加载最新状态';
    const reasonEn = partsEn.length
      ? `Includes ${partsEn.join(' / ')}; reopen the pane or refresh MCP servers after install, update, or toggle`
      : 'Background component changed; reopen the pane or refresh MCP servers to load the latest state';

    return {
      level: 'reload-pane',
      badgeZh: '🔄 需重开面板',
      badgeEn: '🔄 Reload Pane',
      reasonZh,
      reasonEn,
    };
  }

  // 3. Instant Activation (`instant`)
  if (isUninstall) {
    return {
      level: 'instant',
      badgeZh: '⚡ 已即时卸载',
      badgeEn: '⚡ Uninstalled Instantly',
      reasonZh: '已即时卸载',
      reasonEn: 'Uninstalled immediately',
    };
  }

  if (rt.action !== 'disable' && badges.has('native-theme')) {
    return {
      level: 'instant',
      applyThemeGuide: true,
      badgeZh: '🎨 免重启 · 点击 Apply 应用主题',
      badgeEn: '🎨 Instant · Click Apply to Use Theme',
      reasonZh:
        '原生主题已就绪（不会自动切换当前外观）：请前往 Plugins > Installed 点击主题卡片上的 Apply（或到 Settings > Appearance > Preset 切换预设）',
      reasonEn:
        'Native theme is ready (your active theme is not switched automatically): click Apply on the theme card in Plugins > Installed (or switch under Settings > Appearance > Preset)',
    };
  }

  if (badges.has('global-rules')) {
    return {
      level: 'instant',
      badgeZh: '⚡ 免重启 · 即刻生效',
      badgeEn: '⚡ Instant · No Restart',
      reasonZh: '常驻规则与声明式文件由宿主热监听自动加载，无需重启客户端',
      reasonEn: 'Declarative rules hot-reload automatically via host file watcher; no restart required',
    };
  }

  return {
    level: 'instant',
    badgeZh: '⚡ 免重启 · 即刻生效',
    badgeEn: '⚡ Instant · No Restart',
    reasonZh: '纯声明式技能/子代理，无后台常驻进程，启停与安装即刻生效',
    reasonEn: 'Pure declarative skills/subagents with zero background processes; takes effect immediately',
  };
}
