# HeySimp Module Connector Protocol v1

A **Connector** is an optional local sensor process shipped by a HeySimp module repository (for example, `heysimp-battlegrounds` tailing Hearthstone's `Power.log`, or a League of Legends Live Client Data API reader).

HeySimp runs connectors with explicit user approval using `ELECTRON_RUN_AS_NODE=1` (or Node.js) and communicates strictly via **newline-delimited UTF-8 JSON (JSONL)** over `stdin` and `stdout`.

## Principles

- **Sensor-first design:** Connectors should observe official local logs, local read-only game APIs, or local state files. Never inject into game memory or automate game inputs.
- **Explicit user trust & integrity:** Because a connector executes local Node.js code under the user's account, HeySimp requires an explicit executable-connector trust confirmation on install, pins the connector's SHA-256 digest (failing closed if modified on disk), and scrubs host secrets from `process.env` before spawning.
- **Host validates and timestamps every frame:** HeySimp validates every `frame` message against the module's declared `recipe.reader.fields` and `recipe.reader.rows` schema and stamps live frame times onto the host's own monotonic clock before anything reaches the UI or an adviser.
- **Clean shutdown:** Sending `{"type":"stop"}` or closing `stdin` must immediately stop timers/watchers and exit cleanly with code `0`.

## Host -> Connector (`stdin`)

One JSON object per line:

```json
{"protocol":1,"type":"start","runId":"run-123","sourceId":"src-1","generation":1,"config":{}}
{"protocol":1,"type":"stop"}
```

## Connector -> Host (`stdout`)

One JSON object per line (max 128 KiB per line). Log diagnostic output to `stderr`, never `stdout`.

### 1. `ready` (sent once on startup)
```json
{"protocol":1,"type":"ready","name":"Hearthstone Power.log","version":"1.3.0"}
```

### 2. `frame` (emitted whenever live state changes)
```json
{
  "protocol": 1,
  "type": "frame",
  "sequence": 12,
  "atMs": 1734130000000,
  "facts": { "phase": "recruit", "turn": 5, "tier": 3, "gold": 7, "hp": 32 },
  "rows": { "warband": ["Brann Bronzebeard 2/4"], "shop": ["Murloc Warleader 3/3"] },
  "extraContext": "Hero: Shudderwock. Hero Power: Snicker-snack (0g).",
  "notes": ["Rival tiers seen: Tier 2", "Brann Bronzebeard: Battlecries trigger twice."]
}
```
- `facts`: key/value map matching `recipe.reader.fields` (`number | boolean | string | null`).
- `rows` (optional): named slot arrays matching `recipe.reader.rows` (`(string | null)[]`).
- `extraContext` (optional): short plain-text metadata (up to 1,500 chars) appended to adviser context.
- `notes` (optional): up to 16 short local reference lines shown in HeySimp's `Board & notes` drawer.

### 3. `status` (human-readable connection/waiting status)
```json
{"protocol":1,"type":"status","message":"Connected to Hearthstone — start a Battlegrounds match."}
{"protocol":1,"type":"status","message":null}
```

### 4. `stale` (signals that an initial reading is stale/truncated and should not be shown as live)
```json
{"protocol":1,"type":"stale","message":"Hearthstone Power.log hit its 10 MB limit — restart Hearthstone once."}
```

### 5. `error` (recoverable or fatal connector failure)
```json
{"protocol":1,"type":"error","message":"Could not locate Hearthstone Logs folder.","fatal":false}
```

## Using the SDK Helper

```js
import { runConnector } from '@heysimp/module-sdk';

runConnector({
  name: 'My Game Sensor',
  version: '1.0.0',
  start(ctx) {
    ctx.status('Waiting for match...');
    // Call ctx.frame({ facts, rows, extraContext, notes }) on updates
    return () => {
      // Clean up watchers/timers on stop
    };
  },
});
```
