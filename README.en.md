<div align="center">

<img src="assets/logo.png" alt="AGY Market Logo" width="84" />

# AGY Market (`agy-market`)

**Community Plugin Marketplace for Google Antigravity**

[简体中文](./README.md) · **English** · [Submit a Plugin](https://github.com/azwosile/agy-market-catalog/blob/main/docs/SUBMISSION_GUIDE.en.md) · [Plugin Catalog](https://github.com/azwosile/agy-market-catalog) · [Architecture Spec](./AGENTS.md)

</div>

AGY Market is a visual plugin marketplace built into the Google Antigravity right Sidebar for browsing, searching, installing, updating, toggling, and uninstalling community plugins.

---

## Quick Install

Requires **Node.js >= 22.0.0** for `npx`, or use the standalone shell installers.

```bash
# Cross-platform (recommended)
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

### How to Open
- Ask Antigravity to "open plugin market", or click `[AGY Market](sidecar://agy-market/market_pane/)`
- Click **`+` → `Plugins` → `AGY Market`** in the right Sidebar
- Native management page: `[AGY Market](customization://agy-market)`

---

## Key Features

- **Browse & Search**: 15 curated categories, quality-based sorting, bilingual search, and rich README previews.
- **One-Click Install, Update & Uninstall**: Single and batch updates with SHA-256 verification, system proxy detection, and optional release mirror acceleration.
- **Install from GitHub URL**: Paste any repository, branch, monorepo subdirectory, or release URL to inspect and install plugins directly.
- **Toggle & Favorites**: Enable or disable installed plugins directly from cards, pin favorites, and filter installed extensions in real time.
- **Local Conflict Diagnostics**: Detects duplicate plugin names, Windows symlinks, MCP key collisions, and skill shadowing with one-click fixes.
- **Transparent Capability Badges**: Displays plugin capabilities (declarative skills, global rules, Sidebar panels, local/remote MCP, lifecycle hooks, host UI enhancements) before installation and prompts on capability changes during updates.
- **Dual-Track Catalog & Custom Feeds**: Loads the verified Track 1 catalog by default, with optional Track 2 community discovery and custom `index.json` feeds.

---

## Install from a GitHub URL

- **In the Sidebar**: Click **`Add URL`** and paste any GitHub URL (repo root, `/tree/<branch>/<subpath>`, `/releases/tag/<tag>`, or `.tar.gz` asset).
- **Via CLI**:

```bash
# Inspect and install any GitHub plugin repository
npx --yes github:azwosile/agy-market add https://github.com/<owner>/<repo>

# Target a monorepo subdirectory with scoped isolation
npx --yes github:azwosile/agy-market add https://github.com/<owner>/<repo> --subpath plugins/<name> --isolate --yes
```

---

## CLI Commands

```bash
npx --yes github:azwosile/agy-market install              # Install or update AGY Market
npx --yes github:azwosile/agy-market add <github-url>     # Install a plugin from a GitHub URL
npx --yes github:azwosile/agy-market uninstall <dir>      # Uninstall an installed plugin
npx --yes github:azwosile/agy-market status               # Show paths and installed plugins
npx --yes github:azwosile/agy-market doctor               # Run installation health checks
```

---

## Local Development

```bash
npm run build          # Bundle single-file Sidebar UI and static site
npm run install:local  # Copy-install into ~/.gemini/config/plugins/agy-market
npm run pack:release   # Build dist/agy-market.tar.gz and .sha256
npm test               # Run unit and integration tests
```

---

## Docs & License

- [Plugin Submission Guide](https://github.com/azwosile/agy-market-catalog/blob/main/docs/SUBMISSION_GUIDE.en.md) — submit plugins to [azwosile/agy-market-catalog](https://github.com/azwosile/agy-market-catalog)
- [Client Architecture Spec (`AGENTS.md`)](./AGENTS.md) · [Cross-Repo Contracts (`../AGENTS.md`)](../AGENTS.md)
- License: [MIT License](./LICENSE)
