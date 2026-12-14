import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { CONNECTOR_PROTOCOL_VERSION, parseConnectorOutput } from './protocol.mjs';
import { validateModule } from './moduleValidator.mjs';

/** Locate a connector entry point inside a module repository folder. */
export function findConnectorEntry(dir) {
  const distDir = join(dir, 'dist');
  if (existsSync(distDir) && statSync(distDir).isDirectory()) {
    const found = readdirSync(distDir).find((name) => /connector\.(cjs|mjs|js)$/i.test(name));
    if (found) return join(distDir, found);
  }
  for (const rel of ['src/connector.mjs', 'src/connector.cjs', 'src/connector.ts', 'connector.cjs', 'connector.mjs']) {
    const full = join(dir, rel);
    if (existsSync(full) && statSync(full).isFile()) return full;
  }
  return null;
}

/** Validate a live frame's facts & rows against module.json's reader spec. Returns list of warnings. */
export function checkLiveFrame(doc, frame) {
  const warnings = [];
  const fields = doc.recipe?.reader?.fields ?? {};
  const rowSpecs = new Set((doc.recipe?.reader?.rows ?? []).map((r) => r.id));

  for (const [key, val] of Object.entries(frame.facts ?? {})) {
    const spec = fields[key];
    if (!spec) {
      warnings.push(`undeclared fact "${key}" (add to recipe.reader.fields)`);
      continue;
    }
    if (val === null || val === undefined) continue;
    if (spec.type === 'integer' && (typeof val !== 'number' || !Number.isInteger(val) || val < spec.min || val > spec.max)) {
      warnings.push(`fact "${key}"=${JSON.stringify(val)} outside integer [${spec.min}..${spec.max}]`);
    } else if (spec.type === 'number' && (typeof val !== 'number' || val < spec.min || val > spec.max)) {
      warnings.push(`fact "${key}"=${JSON.stringify(val)} outside number [${spec.min}..${spec.max}]`);
    } else if (spec.type === 'boolean' && typeof val !== 'boolean') {
      warnings.push(`fact "${key}" expected boolean, got ${typeof val}`);
    } else if (spec.type === 'choice' && !spec.values.includes(val)) {
      warnings.push(`fact "${key}"=${JSON.stringify(val)} not in choice [${spec.values.join(', ')}]`);
    }
  }
  for (const key of Object.keys(frame.rows ?? {})) {
    if (!rowSpecs.has(key)) {
      warnings.push(`undeclared row "${key}" (add to recipe.reader.rows)`);
    }
  }
  return warnings;
}

/**
 * Spawn a module's connector live in the terminal, validating every frame
 * against module.json and printing statuses, facts, notes, and warnings.
 */
export async function runDevInspector(dir, opts = {}) {
  const folder = resolve(dir);
  const validated = validateModule(readFileSync(join(folder, 'module.json')));
  const entry = opts.connector ? resolve(opts.connector) : findConnectorEntry(folder);
  const log = opts.log ?? ((line) => console.log(line));
  if (!entry) {
    throw new Error(`No connector found in ${folder} (checked dist/*-connector.cjs and src/connector.{mjs,cjs,ts}).`);
  }

  log(`[dev] Module: ${validated.qualifiedId} v${validated.document.edition}`);
  log(`[dev] Connector: ${entry}`);

  const args = entry.endsWith('.ts') ? ['--experimental-strip-types', entry] : [entry];
  const child = spawn(process.execPath, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });

  let framesSeen = 0;
  const warningsSeen = [];
  let finished = false;

  const stop = () => {
    if (finished) return;
    finished = true;
    try {
      child.stdin.write(JSON.stringify({ protocol: CONNECTOR_PROTOCOL_VERSION, type: 'stop' }) + '\n');
      child.stdin.end();
    } catch { /* ignore */ }
    setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
    }, 800).unref();
  };

  const onSigInt = () => stop();
  if (!opts.once) process.once('SIGINT', onSigInt);

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const msg = parseConnectorOutput(line);
    if (!msg) {
      log(`[dev] ! ignored invalid stdout line: ${line.slice(0, 120)}`);
      return;
    }
    if (msg.type === 'ready') {
      log(`[dev] ready: ${msg.name} v${msg.version}`);
    } else if (msg.type === 'status') {
      log(`[dev] status: ${msg.message ?? '(cleared)'}`);
    } else if (msg.type === 'stale') {
      log(`[dev] stale: ${msg.message}`);
    } else if (msg.type === 'error') {
      log(`[dev] error${msg.fatal ? ' (fatal)' : ''}: ${msg.message}`);
    } else if (msg.type === 'frame') {
      framesSeen++;
      const warnings = checkLiveFrame(validated.document, msg);
      warningsSeen.push(...warnings);
      log(`[dev] frame #${framesSeen}: facts=${JSON.stringify(msg.facts)}${msg.rows ? ` rows=${JSON.stringify(msg.rows)}` : ''}`);
      if (msg.extraContext) log(`[dev]   extraContext: ${msg.extraContext}`);
      if (msg.notes?.length) log(`[dev]   notes (${msg.notes.length}): ${msg.notes.join(' | ')}`);
      for (const w of warnings) log(`[dev]   WARN: ${w}`);
      if (opts.once) stop();
    }
  });

  child.stderr.on('data', (chunk) => {
    for (const errLine of String(chunk).split(/\r?\n/)) {
      if (errLine.trim()) log(`[connector stderr] ${errLine}`);
    }
  });

  child.stdin.write(JSON.stringify({
    protocol: CONNECTOR_PROTOCOL_VERSION,
    type: 'start',
    runId: 'dev-run',
    sourceId: 'dev',
    generation: 1,
    config: opts.config ?? {},
  }) + '\n');

  const timeoutMs = opts.timeoutMs ?? (opts.once ? 5000 : 0);
  const timer = timeoutMs > 0 ? setTimeout(() => stop(), timeoutMs) : null;

  await new Promise((res) => child.once('exit', () => res()));
  if (timer) clearTimeout(timer);
  process.removeListener('SIGINT', onSigInt);
  rl.close();
  return { framesSeen, warnings: warningsSeen };
}
