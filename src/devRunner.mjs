import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { CONNECTOR_PROTOCOL_VERSION, parseConnectorOutput } from './protocol.mjs';
import { validateModule } from './moduleValidator.mjs';

/** Select the single connector matching `moduleId` (or sole generic `connector.*`) and reject ambiguity/mismatch. */
export function selectConnectorName(candidates, moduleId) {
  if (!candidates.length) return null;
  const sorted = [...candidates].sort();
  if (moduleId) {
    const expectedPrefix = `${String(moduleId).toLowerCase()}-connector.`;
    const exact = sorted.filter((name) => name.toLowerCase().startsWith(expectedPrefix));
    if (exact.length > 1) {
      throw new Error(`Multiple connector files match module "${moduleId}" (${exact.join(', ')}). Clean dist/ and rebuild.`);
    }
    if (exact.length === 1) return exact[0];
  }
  if (sorted.length > 1) {
    throw new Error(
      `Multiple connector files found (${sorted.join(', ')})${moduleId ? ` and none matches "${moduleId}-connector"` : ''}. Clean dist/ and rebuild.`,
    );
  }
  const sole = sorted[0];
  if (moduleId && /-connector\.(cjs|mjs|js)$/i.test(sole)) {
    throw new Error(`Connector "${sole}" does not match module ID "${moduleId}". Clean dist/ and rebuild.`);
  }
  return sole;
}

/** Locate a connector entry point inside a module repository folder. */
export function findConnectorEntry(dir, moduleId) {
  const distDir = join(dir, 'dist');
  if (existsSync(distDir) && statSync(distDir).isDirectory()) {
    const candidates = readdirSync(distDir).filter((name) => /connector\.(cjs|mjs|js)$/i.test(name));
    const found = selectConnectorName(candidates, moduleId);
    if (found) return join(distDir, found);
  }
  for (const rel of ['src/connector.mjs', 'src/connector.cjs', 'src/connector.ts', 'connector.cjs', 'connector.mjs']) {
    const full = join(dir, rel);
    if (existsSync(full) && statSync(full).isFile()) return full;
  }
  return null;
}

/** Validate a live frame's facts & rows against module.json's reader spec and host bounds. Returns list of warnings. */
export function checkLiveFrame(doc, frame) {
  const warnings = [];
  const fields = doc.recipe?.reader?.fields ?? {};
  const rowList = doc.recipe?.reader?.rows ?? [];
  const rowById = new Map(rowList.map((r) => [r.id, r]));

  for (const [key, val] of Object.entries(frame.facts ?? {})) {
    const spec = fields[key];
    if (!spec) {
      warnings.push(`undeclared fact "${key}" (add to recipe.reader.fields)`);
      continue;
    }
    if (val === null || val === undefined) continue;
    if (spec.type === 'integer' && (typeof val !== 'number' || !Number.isSafeInteger(val) || val < spec.min || val > spec.max)) {
      warnings.push(`fact "${key}"=${JSON.stringify(val)} outside integer [${spec.min}..${spec.max}]`);
    } else if (spec.type === 'number' && (typeof val !== 'number' || !Number.isFinite(val) || val < spec.min || val > spec.max)) {
      warnings.push(`fact "${key}"=${JSON.stringify(val)} outside number [${spec.min}..${spec.max}]`);
    } else if (spec.type === 'boolean' && typeof val !== 'boolean') {
      warnings.push(`fact "${key}" expected boolean, got ${typeof val}`);
    } else if (spec.type === 'choice' && (typeof val !== 'string' || !spec.values.includes(val))) {
      warnings.push(`fact "${key}"=${JSON.stringify(val)} not in choice [${spec.values.join(', ')}]`);
    } else if (spec.type === 'text' && (typeof val !== 'string' || !val.trim() || val.length > 512 || val.includes('\0'))) {
      warnings.push(`fact "${key}" must be non-empty text up to 512 characters without null bytes`);
    }
  }
  const phase = frame.facts?.phase;
  for (const [key, slots] of Object.entries(frame.rows ?? {})) {
    const spec = rowById.get(key);
    if (!spec) {
      warnings.push(`undeclared row "${key}" (add to recipe.reader.rows)`);
      continue;
    }
    if (!Array.isArray(slots)) {
      warnings.push(`row "${key}" must be an array of strings or nulls`);
      continue;
    }
    if (slots.length > 16) {
      warnings.push(`row "${key}" has ${slots.length} items (host limit is 16)`);
    }
    if (spec.when && phase != null && phase !== spec.when) {
      warnings.push(`row "${key}" is only valid in phase "${spec.when}" (got "${String(phase)}")`);
    }
    for (let i = 0; i < slots.length; i++) {
      const item = slots[i];
      if (item === null) continue;
      if (typeof item !== 'string' || !item.trim() || item.length > 120 || item.includes('\0')) {
        warnings.push(`row "${key}[${i}]" must be null or non-empty text up to 120 characters without null bytes`);
      }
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
  const entry = opts.connector ? resolve(opts.connector) : findConnectorEntry(folder, validated.document.moduleId);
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
  let droppedFrames = 0;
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
      if (warnings.length) {
        droppedFrames++;
        for (const w of warnings) log(`[dev]   DROPPED (host discards this entire frame): ${w}`);
      }
      if (opts.once) stop();
    }
  });

  child.stderr.on('data', (chunk) => {
    for (const errLine of String(chunk).split(/\r?\n/)) {
      if (errLine.trim()) log(`[connector stderr] ${errLine}`);
    }
  });

  const defaultConfig = {};
  for (const setting of validated.document.recipe?.reader?.settings ?? []) {
    if (setting.default !== undefined) defaultConfig[setting.id] = setting.default;
  }
  child.stdin.write(JSON.stringify({
    protocol: CONNECTOR_PROTOCOL_VERSION,
    type: 'start',
    runId: 'dev-run',
    sourceId: 'dev',
    generation: 1,
    config: { ...defaultConfig, ...(opts.demo ? { demo: true } : {}), ...(opts.config ?? {}) },
  }) + '\n');

  const timeoutMs = opts.timeoutMs ?? (opts.once ? 5000 : 0);
  const timer = timeoutMs > 0 ? setTimeout(() => stop(), timeoutMs) : null;

  await new Promise((res) => child.once('exit', () => res()));
  if (timer) clearTimeout(timer);
  process.removeListener('SIGINT', onSigInt);
  rl.close();
  return { framesSeen, droppedFrames, warnings: warningsSeen };
}
