# HeySimp Module SDK

Build, validate, replay-test, and package standalone **HeySimp activity modules** in their own Git repositories.

Each HeySimp module lives in its own repository (for example [`heysimp-battlegrounds`](https://github.com/anthonyvicenti/heysimp-battlegrounds) or [`heysimp-cooking`](https://github.com/anthonyvicenti/heysimp-cooking)) and ships:

1. **`module.json` -> `<name>.heymod`** — a declarative v2 module manifest (fields, rows, target game window hints, rules, coaching prompt context, and scripted replay tests). Pure data, zero arbitrary code required for visual modules.
2. **Optional local `connector`** — a lightweight Node/stdio JSON-lines sensor (for example Hearthstone's `Power.log` watcher, League's Live Client Data API, or Slay the Spire run files) that streams live structured frames into HeySimp over the [Connector Protocol v1](CONNECTOR_PROTOCOL.md).

## Quickstart: Create a New Module Repo

```bash
# Scaffold a pure visual .heymod module
npx @heysimp/module-sdk init ./my-game-module --name "My Game" --publisher "yourname" --id "my-game"

# Or scaffold a module with a local stdio connector (e.g., game log / local API reader)
npx @heysimp/module-sdk init ./my-game-module --name "My Game" --publisher "yourname" --id "my-game" --connector
```

## CLI Commands

```bash
heysimp-module check  .     # Validate module.json structure, bounds, and field references
heysimp-module replay .     # Run all scripted examples and verify expected rule triggers
heysimp-module pack   .     # Check + replay + write deterministic canonical <moduleId>.heymod
```

## Publishing a Module Repo

1. Keep one module per GitHub repository (`heysimp-<game-or-activity>`).
2. Include the GitHub Actions workflow from [`template/.github/workflows/release.yml`](template/.github/workflows/release.yml) so every PR validates & replays `module.json`, and every `vX.Y.Z` tag publishes `<moduleId>.heymod` (and optional `<moduleId>-connector.cjs`) as GitHub Release assets.
3. Users install your module in HeySimp via **Modules -> Install from GitHub** (`owner/repo`) or by importing the `.heymod` release file directly.
