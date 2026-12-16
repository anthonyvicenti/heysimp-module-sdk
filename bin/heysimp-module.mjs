#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { detectFeatureCompatibility, moduleJsonSchema, packModule, replayModule, validateModule } from '../src/moduleValidator.mjs';
import { runDevInspector } from '../src/devRunner.mjs';

function usage() {
  console.error(
    'Usage:\n' +
    '  heysimp-module init <dir> [--publisher <id>] [--id <moduleId>] [--name "<Title>"] [--connector | --hybrid]\n' +
    '  heysimp-module check <dir>\n' +
    '  heysimp-module replay <dir>\n' +
    '  heysimp-module pack <dir> [--out <file.heymod>]\n' +
    '  heysimp-module dev <dir> [--once] [--demo] [--connector <script>]\n' +
    '  heysimp-module schema [out.json]',
  );
  process.exit(1);
}

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--connector' && (!args[i + 1] || args[i + 1].startsWith('--'))) {
      flags.connector = true;
    } else if (arg === '--hybrid') {
      flags.hybrid = true;
    } else if (arg === '--once') {
      flags.once = true;
    } else if (arg === '--demo') {
      flags.demo = true;
    } else if (arg.startsWith('--') && i + 1 < args.length) {
      flags[arg.slice(2)] = args[++i];
    }
  }
  return flags;
}

const [command, target, ...rest] = process.argv.slice(2);
if (!command || !['init', 'check', 'replay', 'pack', 'dev', 'schema'].includes(command)) usage();
if (command !== 'schema' && !target) usage();
const flags = parseFlags(rest);
const dir = target ? resolve(target) : process.cwd();

try {
  if (command === 'init') {
    if (existsSync(join(dir, 'module.json'))) {
      throw new Error(`module.json already exists in ${dir}`);
    }
    const publisherId = (flags.publisher || 'community.creator').toLowerCase();
    const moduleId = (flags.id || 'my-activity').toLowerCase();
    const title = flags.name || 'My HeySimp Activity';
    const hasConnector = Boolean(flags.connector || flags.hybrid);
    const kind = flags.hybrid ? 'visual' : hasConnector ? 'facts' : 'visual';
    const inputs = flags.hybrid
      ? ['sample', 'image', 'window', 'connector']
      : hasConnector
        ? ['sample', 'connector']
        : ['sample', 'image', 'window'];
    const doc = {
      format: 'heysimp.module',
      version: 2,
      publisherId,
      moduleId,
      edition: '1.0.0',
      hostVersions: [2],
      minAppVersion: '0.5.27',
      capabilities: ['activity'],
      remix: 'with-credit',
      title,
      summary: `Live companion activity for ${title}.`,
      recipe: {
        reader: {
          kind,
          version: 1,
          inputs,
          fields: {
            phase: { type: 'choice', values: ['idle', 'active', 'end'] },
            score: { type: 'integer', min: 0, max: 99999 },
          },
          target: {
            name: title,
            windows: [moduleId],
            hint: `Open ${title} so HeySimp can follow along.`,
          },
        },
        context: `Follow ${title} closely. Only describe facts present in the reading.`,
        feedback: 'Keep callouts brief, helpful, and natural.',
        replyTimeoutMs: 25000,
        rules: [
          {
            id: 'entered-active',
            all: [
              { field: 'phase', op: 'changed' },
              { field: 'phase', op: 'eq', value: 'active' },
            ],
            frequency: 'oncePerRun',
            ttlMs: 5000,
            sampleLine: 'Game on — let us see how this round plays out!',
          },
        ],
      },
      examples: [
        {
          name: 'Match start',
          steps: [
            { atMs: 0, facts: { phase: 'idle', score: 0 }, expect: [] },
            { atMs: 1000, facts: { phase: 'active', score: 10 }, expect: ['entered-active'] },
            { atMs: 2000, facts: { phase: 'active', score: 20 }, expect: [] },
          ],
        },
      ],
    };
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'module.json'), JSON.stringify(doc, null, 2) + '\n', 'utf8');
    if (hasConnector) {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(
        join(dir, 'src', 'connector.mjs'),
        `// Self-contained HeySimp Connector Protocol v1 script (zero runtime dependencies so it runs in isolated profiles).
import { createInterface } from 'node:readline';

let sequence = 0;
let stopFn = null;
const emit = (payload) => process.stdout.write(JSON.stringify({ protocol: 1, ...payload }) + '\\n');

emit({ type: 'ready', name: ${JSON.stringify(title)}, version: '1.0.0' });

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'start' && !stopFn) {
    emit({ type: 'status', message: 'Connected — waiting for live state.' });
    if (msg.config?.demo === true) {
      const demoFrames = [
        { facts: { phase: 'idle', score: 0 } },
        { facts: { phase: 'active', score: 10 }, notes: ['Demo frame triggered entered-active rule.'] },
        { facts: { phase: 'active', score: 20 } },
      ];
      for (const item of demoFrames) {
        emit({ type: 'frame', sequence: ++sequence, atMs: Date.now() + sequence * 1000, ...item });
      }
    }
    const timer = setInterval(() => {
      // TODO: Read your app's log file or read-only local API and emit frames on state changes.
    }, 5000);
    stopFn = () => clearInterval(timer);
  } else if (msg.type === 'stop') {
    stopFn?.();
    rl.close();
    process.exit(0);
  }
});
rl.on('close', () => {
  stopFn?.();
  process.exit(0);
});
`,
        'utf8',
      );
    }
    console.log(`Initialized HeySimp module in ${dir}`);
    process.exit(0);
  }

  if (command === 'schema') {
    const schemaJson = JSON.stringify(moduleJsonSchema(), null, 2) + '\n';
    if (target) {
      const outPath = resolve(target);
      writeFileSync(outPath, schemaJson, 'utf8');
      console.log(`Wrote JSON Schema -> ${outPath}`);
    } else {
      process.stdout.write(schemaJson);
    }
    process.exit(0);
  }

  if (command === 'dev') {
    const result = await runDevInspector(dir, {
      once: flags.once === true,
      demo: flags.demo === true,
      connector: typeof flags.connector === 'string' ? flags.connector : undefined,
    });
    if (flags.once && (result.framesSeen === 0 || result.droppedFrames === result.framesSeen)) process.exit(1);
    process.exit(0);
  }

  const raw = readFileSync(join(dir, 'module.json'));
  if (command === 'check') {
    const info = validateModule(raw);
    console.log(`${info.qualifiedId} · ${info.document.edition} · ${info.inputs.join(', ')}`);
    const compat = detectFeatureCompatibility(info.document);
    if (compat.minRecommendedAppVersion && !info.document.minAppVersion) {
      console.warn(
        `Note: uses newer features (${compat.features.join(', ')}). Consider adding "minAppVersion": "${compat.minRecommendedAppVersion}" to module.json.`,
      );
    }
  } else if (command === 'replay') {
    const info = validateModule(raw);
    const trace = replayModule(info);
    for (const step of trace) {
      console.log(`examples[${step.example}].steps[${step.step}] · ${step.ok ? 'OK' : 'FAIL'} · ${step.reason}`);
    }
    if (trace.some((step) => !step.ok)) process.exit(1);
  } else if (command === 'pack') {
    const packed = packModule(raw);
    const outPath = flags.out ? resolve(flags.out) : join(dir, `${packed.document.moduleId}.heymod`);
    writeFileSync(outPath, packed.bytes);
    console.log(`Packed ${packed.bytes.length} bytes -> ${outPath}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
