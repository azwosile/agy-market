<div align="center">

<img src="assets/logo.png" alt="AGY Market Logo" width="84" />

# AGY Market (`agy-market`)

**Google Antigravity 社区插件市场**

**简体中文** · [English](./README.en.md) · [申请收录插件](https://github.com/azwosile/agy-market-catalog/blob/main/docs/SUBMISSION_GUIDE.md) · [插件目录仓库](https://github.com/azwosile/agy-market-catalog) · [架构规范](./AGENTS.md)

</div>

AGY Market 是运行在 Antigravity 右侧 Sidebar 中的可视化插件市场，支持浏览、搜索、安装、更新、启停与卸载社区插件。

---

## 快速安装

需要 **Node.js >= 22.0.0**（使用 `npx` 时），或直接运行系统脚本。

```bash
# 全平台通用（推荐）
npx --yes github:azwosile/agy-market
```

```powershell
# Windows PowerShell
irm https://raw.githubusercontent.com/azwosile/agy-market/main/scripts/install.ps1 | iex
```

```sh
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/azwosile/agy-market/main/scripts/install.sh | sh
```

### 打开方式
- 在 Antigravity 对话中发送「打开插件市场」，或点击 `[AGY Market](sidecar://agy-market/market_pane/)`
- 点击右侧 Sidebar 顶部 **`+` → `Plugins` → `AGY Market`**
- 原生管理入口：`[AGY Market](customization://agy-market)`

---

## 主要功能

- **分类浏览与搜索**：内置 15 个插件分类，默认按综合质量排序，支持中英文关键词检索与多语言 README 预览。
- **一键安装、更新与卸载**：支持单个及批量更新，下载包均做 SHA-256 校验，支持自定义 GitHub Release 镜像加速与系统代理。
- **GitHub 链接直接安装**：无需等待目录收录，粘贴仓库、分支、子目录或 Release 链接即可预检安装，兼容 Monorepo 多插件布局。
- **启停与收藏管理**：卡片内直接切换插件启用/停用状态，支持收藏夹与已安装列表实时筛选。
- **本地冲突诊断**：检测同名插件、符号链接、MCP 命名冲突与技能覆盖，并提供一键修复。
- **透明能力徽章**：安装前展示插件能力（纯声明式技能、常驻规则、Sidebar 侧边栏、本地/远程 MCP、生命周期钩子、宿主界面增强），版本升级新增权限时提示确认。
- **双轨目录与自定义源**：默认加载 Track 1 认证目录，可按需开启 Track 2 社区自动发现或添加团队自定义 `index.json` 源。

---

## 通过 GitHub 链接安装插件

- **界面操作**：点击顶栏 **`链接添加`**，粘贴任意 GitHub 链接（仓库主页、`/tree/<branch>/<subpath>`、`/releases/tag/<tag>` 或 `.tar.gz` 直链）即可预检安装。
- **命令行**：

```bash
# 预检并安装任意 GitHub 插件仓库
npx --yes github:azwosile/agy-market add https://github.com/<owner>/<repo>

# 指定 Monorepo 子目录并隔离命名安装
npx --yes github:azwosile/agy-market add https://github.com/<owner>/<repo> --subpath plugins/<name> --isolate --yes
```

---

## 常用 CLI 命令

```bash
npx --yes github:azwosile/agy-market install              # 安装或更新 AGY Market
npx --yes github:azwosile/agy-market add <github-url>     # 通过 GitHub 链接安装插件
npx --yes github:azwosile/agy-market uninstall <dir>      # 卸载已安装插件
npx --yes github:azwosile/agy-market status               # 查看路径与已安装插件状态
npx --yes github:azwosile/agy-market doctor               # 运行环境与安装健康检查
```

---

## 本地开发

```bash
npm run build          # 编译单文件 Sidebar UI 与静态展示站
npm run install:local  # 复制安装到本地 ~/.gemini/config/plugins/agy-market
npm run pack:release   # 生成 dist/agy-market.tar.gz 与 .sha256
npm test               # 运行单元测试与集成测试
```

---

## 相关文档与许可证

- [申请收录插件教程](https://github.com/azwosile/agy-market-catalog/blob/main/docs/SUBMISSION_GUIDE.md) — 提交插件到 [azwosile/agy-market-catalog](https://github.com/azwosile/agy-market-catalog)
- [客户端架构规范 (`AGENTS.md`)](./AGENTS.md) · [跨仓库协议 (`../AGENTS.md`)](../AGENTS.md)
- 许可证：[MIT License](./LICENSE)
