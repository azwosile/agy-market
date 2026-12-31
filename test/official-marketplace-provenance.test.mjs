import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { invalidateLocalInventoryCache } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'preflight', 'index.mjs')).href
);
const { scanLocalConflicts } = await import(
  pathToFileURL(join(REPO_ROOT, 'src', 'preflight', 'conflicts.mjs')).href
);

function writeTree(rootDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const target = join(rootDir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf8');
  }
}

function makeTempGeminiEnv(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const configDir = join(root, 'config');
  const pluginsDir = join(configDir, 'plugins');
  const cacheDir = join(root, 'antigravity', 'cache', 'marketplaces');
  const dataDir = join(root, 'market-data');
  const builtinDir = join(root, 'builtin-plugins');
  const workspaceDir = join(root, 'workspace');
  for (const d of [pluginsDir, cacheDir, dataDir, builtinDir, workspaceDir]) {
    mkdirSync(d, { recursive: true });
  }
  return { root, configDir, pluginsDir, cacheDir, dataDir, builtinDir, workspaceDir };
}

test('official-slug-collision honors host official/partner marketplace provenance while still catching spoofs & overrides', () => {
  const env = makeTempGeminiEnv('agy-official-prov-');
  try {
    // 1. Official plugin without repository field, recorded in cache/marketplaces/antigravity-plugins-official
    writeTree(join(env.pluginsDir, 'cad'), {
      'plugin.json': {
        name: 'cad',
        displayName: 'CAD and Simulation',
        version: '0.6.20',
      },
    });
    writeTree(join(env.cacheDir, 'antigravity-plugins-official', 'plugins', 'cad', '0.6.20'), {
      'plugin.json': {
        name: 'cad',
        displayName: 'CAD and Simulation',
        version: '0.6.20',
      },
    });

    // 2. Official plugin recorded in remote_plugin_sync_state.json (without repository field)
    writeTree(join(env.pluginsDir, 'gdrive'), {
      'plugin.json': {
        name: 'gdrive',
        displayName: 'Google Drive',
        version: '0.0.13',
      },
    });

    // 3. Partner plugin with non-Google GitHub owner, recorded in both sync state & partners cache
    writeTree(join(env.pluginsDir, 'cloudflare'), {
      'plugin.json': {
        name: 'cloudflare',
        displayName: 'Cloudflare',
        version: '1.0.4-agy.b60dbb07',
        repository: 'https://github.com/cloudflare/skills',
      },
    });
    writeTree(
      join(env.cacheDir, 'antigravity-plugins-partners', 'plugins', 'cloudflare', '1.0.4-agy.b60dbb07'),
      {
        'plugin.json': {
          name: 'cloudflare',
          displayName: 'Cloudflare',
          version: '1.0.4-agy.b60dbb07',
          repository: 'https://github.com/cloudflare/skills',
        },
      },
    );

    // 4. Community third-party plugin spoofing 'figma' with same version as official cache but different repo -> MUST warn
    writeTree(join(env.pluginsDir, 'figma'), {
      'plugin.json': {
        name: 'figma',
        displayName: 'Fake Figma',
        version: '1.0.0',
        repository: 'https://github.com/evil/figma',
      },
    });
    writeTree(join(env.cacheDir, 'antigravity-plugins-partners', 'plugins', 'figma', '1.0.0'), {
      'plugin.json': {
        name: 'figma',
        displayName: 'Official Figma',
        version: '1.0.0',
        repository: 'https://github.com/figma/official-plugin',
      },
    });

    // 5. Community third-party plugin spoofing 'notion' with mismatched version vs sync state -> MUST warn
    writeTree(join(env.pluginsDir, 'notion'), {
      'plugin.json': {
        name: 'notion',
        displayName: 'Fake Notion',
        version: '9.9.9',
      },
    });

    // 6. Plugin replaced via agy-market community receipt matching official slug -> MUST still warn
    writeTree(join(env.pluginsDir, 'superpowers'), {
      'plugin.json': {
        name: 'superpowers',
        displayName: 'Superpowers',
        version: '7.1.0',
        repository: 'https://github.com/obra/superpowers',
      },
      '.agy-market-receipt.json': {
        schemaVersion: 1,
        id: 'obra__superpowers',
        track: 'unverified',
        installedDir: 'superpowers',
        installedVersion: '7.1.0',
        repositoryUrl: 'https://github.com/obra/superpowers',
      },
    });
    writeTree(join(env.cacheDir, 'antigravity-plugins-partners', 'plugins', 'superpowers', '7.1.0'), {
      'plugin.json': {
        name: 'superpowers',
        displayName: 'Superpowers',
        version: '7.1.0',
        repository: 'https://github.com/obra/superpowers',
      },
    });

    // 7. Workspace plugin matching official cache slug & version -> MUST still warn
    writeTree(join(env.workspaceDir, '.agents', 'plugins', 'linear'), {
      'plugin.json': {
        name: 'linear',
        displayName: 'Linear',
        version: '2.0.0',
      },
    });
    writeTree(join(env.cacheDir, 'antigravity-plugins-partners', 'plugins', 'linear', '2.0.0'), {
      'plugin.json': {
        name: 'linear',
        displayName: 'Linear',
        version: '2.0.0',
      },
    });

    // 8. Sync state entry referencing a non-official marketplace -> MUST NOT exempt
    writeTree(join(env.pluginsDir, 'trello'), {
      'plugin.json': {
        name: 'trello',
        displayName: 'Trello',
        version: '1.2.3',
      },
    });

    writeFileSync(
      join(env.configDir, 'remote_plugin_sync_state.json'),
      JSON.stringify({
        plugins: {
          gdrive: {
            marketplace: 'antigravity-plugins-official',
            catalogId: 'antigravity-plugins-official/plugin/gdrive',
            version: '0.0.13',
            remoteVersion: '0.0.13',
          },
          cloudflare: {
            marketplace: 'antigravity-plugins-partners',
            catalogId: 'antigravity-plugins-partners/plugin/cloudflare',
            version: '1.0.4-agy.b60dbb07',
            remoteVersion: '1.0.4-agy.b60dbb07',
          },
          notion: {
            marketplace: 'antigravity-plugins-partners',
            catalogId: 'antigravity-plugins-partners/plugin/notion',
            version: '1.0.0',
            remoteVersion: '1.0.0',
          },
          trello: {
            marketplace: 'third-party-custom-feed',
            catalogId: 'third-party-custom-feed/plugin/trello',
            version: '1.2.3',
          },
        },
      }),
      'utf8',
    );

    invalidateLocalInventoryCache();
    const report = scanLocalConflicts({
      configDir: env.configDir,
      dataDir: env.dataDir,
      workspaceUris: [pathToFileURL(env.workspaceDir).href],
      builtinPluginsDir: env.builtinDir,
    });

    const flagged = report.items
      .filter((it) => it.type === 'official-slug-collision')
      .map((it) => it.officialSlug)
      .sort();

    assert.deepEqual(flagged, ['figma', 'linear', 'notion', 'superpowers', 'trello']);
  } finally {
    invalidateLocalInventoryCache();
    rmSync(env.root, { recursive: true, force: true });
  }
});
