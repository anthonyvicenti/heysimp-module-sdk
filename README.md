# HeySimp Module SDK

Build, validate, replay-test, live-inspect, and package standalone **HeySimp activity modules** in their own Git repositories.

Each HeySimp module lives in its own repository (for example [`heysimp-battlegrounds`](https://github.com/anthonyvicenti/heysimp-battlegrounds) or [`heysimp-cooking`](https://github.com/anthonyvicenti/heysimp-cooking)) and ships:

1. **`module.json` -> `<name>.heymod`** — a declarative v2 module manifest (fields, rows, target game window hints, rules, coaching prompt context, and scripted replay tests). Pure data, zero arbitrary code required for visual modules.
2. **Optional local `connector`** — a lightweight Node/stdio JSON-lines sensor (for example Hearthstone's `Power.log` watcher, League's Live Client Data API, or Slay the Spire run files) that streams live structured frames into HeySimp over the [Connector Protocol v1](CONNECTOR_PROTOCOL.md).

## Install

Install from GitHub (or npm once published):

```bash
npm install -D github:anthonyvicenti/heysimp-module-sdk
```

Or start from the AI-ready [**`heysimp-module-template`**](https://github.com/anthonyvicenti/heysimp-module-template) repository (**Use this template**).

## Quickstart: Scaffold a New Module

```bash
# Pure declarative visual module (sample + image + window)
npx heysimp-module init ./my-activity --name "My Activity" --publisher "yourname" --id "my-activity"

# Facts + local stdio connector module (sample + connector)
npx heysimp-module init ./my-game --name "My Game" --publisher "yourname" --id "my-game" --connector

# Hybrid visual + connector module (sample + image + window + connector)
npx heysimp-module init ./my-hybrid --name "My Game" --publisher "yourname" --id "my-hybrid" --hybrid
```

## CLI Commands

```bash
heysimp-module check  .     # Host-parity validation of module.json structure, bounds, plain-text safety, and cross-field rules
heysimp-module replay .     # Run all scripted examples with exact host evidence.ts semantics
heysimp-module pack   .     # Check + replay + write deterministic canonical <moduleId>.heymod
heysimp-module dev    .     # Spawn your local connector live in the terminal and validate every emitted frame against module.json
```

## Authoring Rules (Enforced by Both SDK and Host)

- **`reader.kind` & `reader.inputs`**:
  - `kind: "facts"` allows `["sample", "connector"]` (pure connector/replay modules).
  - `kind: "visual"` allows any subset of `["sample", "image", "window", "connector"]`, and must include `"sample"` (plus `"image"` or `"window"` if `"connector"` is included).
- **`moduleId`**: lowercase letters, digits, and hyphens only (`^[a-z0-9]+(-[a-z0-9]+)*$`, no dots).
- **Plain-text safety**: strings in `module.json` cannot contain `<`, `>`, `\`, control characters, or URLs (`http://`, `https://`, `file:`, `data:`, `javascript:`). Write `under 15` instead of `< 15`.

## Publishing a Module Repo

1. Keep one module per GitHub repository (`heysimp-<game-or-activity>`).
2. Include the GitHub Actions workflow from [`template/.github/workflows/release.yml`](template/.github/workflows/release.yml) so every PR validates & replays `module.json`, and every `vX.Y.Z` tag publishes `<moduleId>.heymod` (and optional `<moduleId>-connector.cjs` / `.mjs`) as GitHub Release assets.
3. Users install your module in HeySimp via **Modules -> Install from GitHub** (`owner/repo`), test locally with **Modules -> Load local folder** (with 1-click **Reload connector**), or import `.heymod` directly.
