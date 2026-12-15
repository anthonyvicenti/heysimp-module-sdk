import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  checkLiveFrame,
  findConnectorEntry,
  packModule,
  parseConnectorOutput,
  replayModule,
  runConnector,
  runDevInspector,
  selectConnectorName,
  validateModule,
} from '../src/index.mjs';

const CLI = resolve('bin/heysimp-module.mjs');

test('CLI init, check, replay, and pack produce deterministic .heymod bytes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heysimp-sdk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const proj = join(dir, 'demo');

  execFileSync(process.execPath, [CLI, 'init', proj, '--publisher', 'acme', '--id', 'demo', '--name', 'Demo Game', '--connector']);
  execFileSync(process.execPath, [CLI, 'check', proj]);
  execFileSync(process.execPath, [CLI, 'replay', proj]);
  execFileSync(process.execPath, [CLI, 'pack', proj]);

  const raw = readFileSync(join(proj, 'module.json'));
  const packed = readFileSync(join(proj, 'demo.heymod'));
  const validated = validateModule(packed);
  assert.equal(validated.qualifiedId, 'acme.demo');
  assert.ok(validated.inputs.includes('connector'));
  assert.deepEqual(packed, packModule(raw).bytes);
  assert.ok(replayModule(validated).every((s) => s.ok));
});

test('runConnector speaks Connector Protocol v1 over stdio JSON-lines', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const emitted = [];
  output.setEncoding('utf8');
  output.on('data', (chunk) => {
    for (const line of chunk.split(/\r?\n/)) {
      if (line.trim()) emitted.push(parseConnectorOutput(line));
    }
  });
  let stopped = false;
  let exitCode = null;
  runConnector(
    {
      name: 'Test Sensor',
      version: '1.2.3',
      start(ctx) {
        ctx.status('Waiting for match');
        ctx.frame({ facts: { phase: 'recruit', turn: 2 }, rows: { warband: ['Alleycat 1/1'] }, notes: ['Note A'] });
        return () => { stopped = true; };
      },
    },
    { input, output, exit: (code) => { exitCode = code; } },
  );

  input.write(JSON.stringify({ protocol: 1, type: 'start', runId: 'r1', sourceId: 's1', generation: 1 }) + '\n');
  await new Promise((r) => setImmediate(r));
  input.write(JSON.stringify({ protocol: 1, type: 'stop' }) + '\n');
  await new Promise((r) => setImmediate(r));

  assert.equal(stopped, true);
  assert.equal(exitCode, 0);
  assert.equal(emitted[0].type, 'ready');
  assert.equal(emitted[0].name, 'Test Sensor');
  assert.equal(emitted[1].type, 'status');
  assert.equal(emitted[1].message, 'Waiting for match');
  assert.equal(emitted[2].type, 'frame');
  assert.equal(emitted[2].facts.turn, 2);
  assert.deepEqual(emitted[2].notes, ['Note A']);
});

test('runDevInspector spawns a module connector and validates live frames against module.json', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heysimp-dev-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [CLI, 'init', dir, '--publisher', 'acme', '--id', 'devtest', '--name', 'Dev Test', '--connector']);
  writeFileSync(
    join(dir, 'src', 'connector.mjs'),
    `import { createInterface } from 'node:readline';
const emit = (o) => process.stdout.write(JSON.stringify({ protocol: 1, ...o }) + '\\n');
emit({ type: 'ready', name: 'Dev Sensor', version: '1.0.0' });
const rl = createInterface({ input: process.stdin });
rl.on('line', (l) => {
  const m = JSON.parse(l);
  if (m.type === 'start') emit({ type: 'frame', atMs: 1000, facts: { phase: 'active', score: 42 }, notes: ['Live!'] });
  if (m.type === 'stop') process.exit(0);
});`,
    'utf8',
  );
  const logs = [];
  const res = await runDevInspector(dir, { once: true, log: (l) => logs.push(l) });
  assert.equal(res.framesSeen, 1);
  assert.deepEqual(res.warnings, []);
  assert.ok(logs.some((l) => l.includes('frame #1')));

  const doc = JSON.parse(readFileSync(join(dir, 'module.json'), 'utf8'));
  const badWarnings = checkLiveFrame(doc, { facts: { phase: 'bogus', undeclared: 1 } });
  assert.equal(badWarnings.length, 2);
});

test('validateModule enforces host-parity plain-text, moduleId, and reader input rules', () => {
  const base = {
    format: 'heysimp.module',
    version: 2,
    publisherId: 'acme.studio',
    moduleId: 'demo-game',
    edition: '1.0.0',
    hostVersions: [2],
    capabilities: ['activity'],
    title: 'Demo Game',
    summary: 'Follow a demo game cleanly.',
    recipe: {
      reader: {
        kind: 'facts',
        version: 1,
        inputs: ['sample', 'connector'],
        fields: {
          phase: { type: 'choice', values: ['idle', 'active'] },
          hp: { type: 'integer', min: 0, max: 100 },
        },
      },
      context: 'Keep advice concise and factual.',
      feedback: 'One short recommendation.',
      rules: [
        {
          id: 'low-hp',
          all: [{ field: 'hp', op: 'eq', value: 1 }],
          frequency: 'perOccurrence',
          ttlMs: 5000,
          sampleLine: 'Hanging on at one health!',
        },
      ],
    },
    examples: [
      {
        name: 'Rising edge level rule',
        steps: [
          { atMs: 0, facts: { phase: 'active', hp: 10 }, expect: [] },
          { atMs: 1000, facts: { phase: 'active', hp: 1 }, expect: ['low-hp'] },
          { atMs: 2000, facts: { phase: 'idle', hp: 1 }, expect: [] },
        ],
      },
    ],
  };

  assert.equal(validateModule(base).qualifiedId, 'acme.studio.demo-game');
  assert.ok(replayModule(base).every((step) => step.ok));

  // Hybrid visual + connector is valid when image/window is also present.
  const hybrid = structuredClone(base);
  hybrid.recipe.reader.kind = 'visual';
  hybrid.recipe.reader.inputs = ['sample', 'image', 'window', 'connector'];
  assert.equal(validateModule(hybrid).inputs.length, 4);

  // Visual without any visual input (connector-only) fails, matching host.
  const badVisual = structuredClone(base);
  badVisual.recipe.reader.kind = 'visual';
  badVisual.recipe.reader.inputs = ['sample', 'connector'];
  assert.throws(() => validateModule(badVisual), /recipe\.reader\.inputs/);

  // Facts with window input fails, matching host.
  const badFacts = structuredClone(base);
  badFacts.recipe.reader.inputs = ['sample', 'window', 'connector'];
  assert.throws(() => validateModule(badFacts), /recipe\.reader\.inputs/);

  // Dots in moduleId fail, matching host.
  assert.throws(() => validateModule({ ...base, moduleId: 'bad.id' }), /moduleId/);

  // Markup/URLs/angle brackets fail, matching host plain-text guard.
  assert.throws(() => validateModule({ ...base, title: 'HP < 10' }), /title/);
  assert.throws(() => validateModule({ ...base, summary: 'See https://example.com' }), /summary/);

  // Unknown properties fail closed.
  assert.throws(() => validateModule({ ...base, extra: true }), /extra/);

  // Cooldown on oncePerRun fails.
  const badRule = structuredClone(base);
  badRule.recipe.rules[0].frequency = 'oncePerRun';
  badRule.recipe.rules[0].cooldownMs = 1000;
  assert.throws(() => validateModule(badRule), /cooldownMs/);

  // Optional proactive mode supports 'rules' and 'changes' and rejects other values.
  const rulesOnly = structuredClone(base);
  rulesOnly.recipe.proactive = 'rules';
  assert.equal(validateModule(rulesOnly).qualifiedId, 'acme.studio.demo-game');
  const ongoing = structuredClone(base);
  ongoing.recipe.proactive = 'changes';
  assert.equal(validateModule(ongoing).qualifiedId, 'acme.studio.demo-game');
  const badProactive = structuredClone(base);
  badProactive.recipe.proactive = 'always';
  assert.throws(() => validateModule(badProactive), /recipe\.proactive/);
});

test('init --connector generates a self-contained script that runs from an isolated directory without node_modules', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heysimp-isolated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const proj = join(dir, 'proj');
  const isolated = join(dir, 'clean-profile');
  mkdirSync(isolated, { recursive: true });

  execFileSync(process.execPath, [CLI, 'init', proj, '--publisher', 'acme', '--id', 'isolated-mod', '--name', 'Isolated Mod', '--connector']);
  const copied = join(isolated, 'connector.mjs');
  copyFileSync(join(proj, 'src', 'connector.mjs'), copied);

  const logs = [];
  const res = await runDevInspector(proj, { once: true, demo: true, connector: copied, log: (l) => logs.push(l) });
  assert.ok(res.framesSeen >= 1);
  assert.deepEqual(res.warnings, []);
  assert.ok(logs.some((l) => l.includes('ready: Isolated Mod')));
});

test('checkLiveFrame enforces host row count, string length, and phase bounds and findConnectorEntry matches moduleId', (t) => {
  const doc = {
    recipe: {
      reader: {
        fields: {
          phase: { type: 'choice', values: ['lobby', 'play'] },
          note: { type: 'text' },
        },
        rows: [{ id: 'items', when: 'play', hint: 'Visible items' }],
      },
    },
  };

  assert.deepEqual(checkLiveFrame(doc, { facts: { phase: 'play', note: 'ok' }, rows: { items: Array(16).fill('x') } }), []);
  const tooMany = checkLiveFrame(doc, { facts: { phase: 'play' }, rows: { items: Array(17).fill('x') } });
  assert.ok(tooMany.some((w) => w.includes('host limit is 16')));
  const wrongPhase = checkLiveFrame(doc, { facts: { phase: 'lobby' }, rows: { items: ['a'] } });
  assert.ok(wrongPhase.some((w) => w.includes('only valid in phase "play"')));
  const longSlot = checkLiveFrame(doc, { facts: { phase: 'play' }, rows: { items: ['a'.repeat(121)] } });
  assert.ok(longSlot.some((w) => w.includes('up to 120 characters')));
  const emptyText = checkLiveFrame(doc, { facts: { note: '   ' } });
  assert.ok(emptyText.some((w) => w.includes('non-empty text')));

  // Connector matching by moduleId rejects stale mismatches and selects exact match.
  assert.equal(selectConnectorName(['my-game-connector.cjs', 'speedrun-connector.cjs'], 'speedrun'), 'speedrun-connector.cjs');
  assert.throws(() => selectConnectorName(['my-game-connector.cjs'], 'speedrun'), /does not match module ID/);
  assert.throws(() => selectConnectorName(['speedrun-connector.cjs', 'speedrun-connector.mjs'], 'speedrun'), /Multiple connector files match/);

  const dir = mkdtempSync(join(tmpdir(), 'heysimp-find-conn-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'dist', 'my-game-connector.cjs'), '// stale\n', 'utf8');
  writeFileSync(join(dir, 'dist', 'speedrun-connector.cjs'), '// fresh\n', 'utf8');
  assert.equal(findConnectorEntry(dir, 'speedrun'), join(dir, 'dist', 'speedrun-connector.cjs'));
});
