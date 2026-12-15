export const PACK_BYTE_LIMIT = 256 * 1024;
export const REFERENCE_IDS = Object.freeze(['battlegrounds.cards', 'battlegrounds.patch', 'battlegrounds.trends']);

const EDITION_RE = /^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}$/;
const PUBLISHER_RE = /^[a-z0-9]+([.-][a-z0-9]+)*$/;
const MODULE_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const UNSAFE_TEXT_RE = /[<>\\\u0000-\u0008\u000b\u000c\u000e-\u001f]|(?:[a-z]+:|^|\s|\.\.)\/|(?:javascript|data|file):/i;
const VALID_INPUTS = new Set(['sample', 'image', 'window', 'connector']);
const VALID_OPS = new Set(['changed', 'eq', 'gt', 'crossDownTo']);

const ROOT_KEYS = new Set([
  'format', 'version', 'publisherId', 'moduleId', 'edition', 'hostVersions',
  'capabilities', 'remix', 'derivedFrom', 'title', 'summary', 'recipe', 'examples',
]);
const RECIPE_KEYS = new Set(['reader', 'context', 'feedback', 'references', 'proactive', 'rules']);
const READER_KEYS = new Set(['kind', 'version', 'inputs', 'fields', 'rows', 'target']);
const TARGET_KEYS = new Set(['name', 'windows', 'hint']);
const ROW_KEYS = new Set(['id', 'hint', 'when']);
const RULE_KEYS = new Set(['id', 'all', 'frequency', 'cooldownMs', 'ttlMs', 'sampleLine']);
const EXAMPLE_KEYS = new Set(['name', 'steps']);
const STEP_KEYS = new Set(['atMs', 'facts', 'rows', 'expect']);
const DERIVED_KEYS = new Set(['qualifiedId', 'edition', 'credit']);

export class ModuleValidationError extends Error {
  constructor(path, message) {
    super(`${path}: ${message}`);
    this.name = 'ModuleValidationError';
    this.path = path;
  }
}

function fail(path, message) {
  throw new ModuleValidationError(path, message);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertOnlyKeys(obj, allowed, path) {
  for (const key of Reflect.ownKeys(obj)) {
    if (typeof key !== 'string' || Object.hasOwn(Object.prototype, key)) {
      fail(path ? `${path}.${String(key)}` : String(key), 'Choose a different field name.');
    }
    if (!allowed.has(key)) {
      fail(path ? `${path}.${key}` : key, 'Remove this unsupported field.');
    }
  }
}

function assertPlainText(value, path, maxLength, pattern = /\S/) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    fail(path, `Provide plain text up to ${maxLength} characters.`);
  }
  if (!pattern.test(value)) {
    fail(path, 'Use the expected identifier or format.');
  }
  if (UNSAFE_TEXT_RE.test(value)) {
    fail(path, 'Use plain text without markup, paths, or external URLs (avoid <, >, \\, or scheme:/).');
  }
  return value;
}

function assertSafeInteger(value, path, min, max) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    fail(path, `Use an integer in the range ${min} to ${max}.`);
  }
  return value;
}

function assertFiniteNumber(value, path, min = -Number.MAX_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(path, `Use a number in the range ${min} to ${max}.`);
  }
  return value;
}

export function validFact(spec, value) {
  switch (spec.type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'text':
      return typeof value === 'string' && value.length <= 512 && Boolean(value.trim()) && !value.includes('\0') && !UNSAFE_TEXT_RE.test(value);
    case 'choice':
      return typeof value === 'string' && spec.values.includes(value);
    case 'integer':
    case 'number':
      return (
        typeof value === 'number'
        && Number.isFinite(value)
        && value >= spec.min
        && value <= spec.max
        && (spec.type !== 'integer' || Number.isSafeInteger(value))
      );
    default:
      return false;
  }
}

/** Recursively sort object keys so packed `.heymod` bytes are 100% deterministic. */
export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

/**
 * Validate a HeySimp v2 `module.json` document with full host-parity checks
 * (schema, bounds, plain-text safety, cross-field semantics, and example validity).
 */
export function validateModule(raw) {
  let doc = raw;
  if (typeof raw === 'string' || Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    const bytes = Buffer.isBuffer(raw)
      ? raw
      : raw instanceof Uint8Array
        ? Buffer.from(raw)
        : Buffer.from(raw, 'utf8');
    if (bytes.length > PACK_BYTE_LIMIT) fail('$', 'Module exceeds 256 KiB pack limit.');
    try {
      doc = JSON.parse(bytes.toString('utf8'));
    } catch {
      fail('$', 'Invalid JSON.');
    }
  }
  if (!isRecord(doc)) fail('$', 'Module root must be a JSON object.');
  assertOnlyKeys(doc, ROOT_KEYS, '');

  if (doc.format !== 'heysimp.module') fail('format', 'Must be "heysimp.module".');
  if (doc.version !== 2) fail('version', 'Unsupported version. Must be 2.');

  assertPlainText(doc.publisherId, 'publisherId', 128, PUBLISHER_RE);
  assertPlainText(doc.moduleId, 'moduleId', 128, MODULE_ID_RE);
  assertPlainText(doc.edition, 'edition', 64, EDITION_RE);

  if (!Array.isArray(doc.hostVersions) || doc.hostVersions.length !== 1 || doc.hostVersions[0] !== 2) {
    fail('hostVersions', 'Must be [2].');
  }
  if (!Array.isArray(doc.capabilities) || doc.capabilities.length !== 1 || doc.capabilities[0] !== 'activity') {
    fail('capabilities', 'Must be ["activity"].');
  }
  if (doc.remix !== undefined && doc.remix !== 'closed' && doc.remix !== 'with-credit') {
    fail('remix', 'Must be "closed" or "with-credit".');
  }

  const qualifiedId = `${doc.publisherId}.${doc.moduleId}`;
  if (doc.derivedFrom !== undefined) {
    if (!isRecord(doc.derivedFrom)) fail('derivedFrom', 'Must be an object.');
    assertOnlyKeys(doc.derivedFrom, DERIVED_KEYS, 'derivedFrom');
    assertPlainText(doc.derivedFrom.qualifiedId, 'derivedFrom.qualifiedId', 128, PUBLISHER_RE);
    assertPlainText(doc.derivedFrom.edition, 'derivedFrom.edition', 64, EDITION_RE);
    assertPlainText(doc.derivedFrom.credit, 'derivedFrom.credit', 120);
    if (doc.derivedFrom.qualifiedId === qualifiedId) {
      fail('derivedFrom.qualifiedId', 'A remix needs its own identity.');
    }
  }

  assertPlainText(doc.title, 'title', 80);
  assertPlainText(doc.summary, 'summary', 300);

  if (!isRecord(doc.recipe)) fail('recipe', 'Missing recipe object.');
  assertOnlyKeys(doc.recipe, RECIPE_KEYS, 'recipe');
  const { reader, context, feedback, references, proactive, rules } = doc.recipe;

  if (!isRecord(reader)) fail('recipe.reader', 'Missing reader spec.');
  assertOnlyKeys(reader, READER_KEYS, 'recipe.reader');
  if (reader.kind !== 'visual' && reader.kind !== 'facts') {
    fail('recipe.reader.kind', 'Must be "visual" or "facts".');
  }
  if (reader.version !== 1) fail('recipe.reader.version', 'Must be 1.');

  if (!Array.isArray(reader.inputs) || reader.inputs.length < 1 || reader.inputs.length > 4) {
    fail('recipe.reader.inputs', 'Provide 1 to 4 unique inputs.');
  }
  const seenInputs = new Set();
  for (let i = 0; i < reader.inputs.length; i++) {
    const inp = reader.inputs[i];
    if (typeof inp !== 'string' || !VALID_INPUTS.has(inp)) {
      fail(`recipe.reader.inputs[${i}]`, 'Use sample, image, window, or connector.');
    }
    if (seenInputs.has(inp)) fail(`recipe.reader.inputs[${i}]`, 'Remove duplicate input.');
    seenInputs.add(inp);
  }
  const allowedInputs = reader.kind === 'visual' ? ['sample', 'image', 'window', 'connector'] : ['sample', 'connector'];
  const visualConnectorOnly = reader.kind === 'visual'
    && reader.inputs.includes('connector')
    && !reader.inputs.includes('image')
    && !reader.inputs.includes('window');
  if (!reader.inputs.includes('sample') || visualConnectorOnly || !reader.inputs.every((i) => allowedInputs.includes(i))) {
    fail(
      'recipe.reader.inputs',
      visualConnectorOnly
        ? 'Use reader kind "facts" for a connector-only module, or add image or window for hybrid visual support.'
        : `Include sample and use only ${allowedInputs.join(', ')}.`,
    );
  }

  if (reader.target !== undefined) {
    if (!isRecord(reader.target)) fail('recipe.reader.target', 'Target must be an object.');
    assertOnlyKeys(reader.target, TARGET_KEYS, 'recipe.reader.target');
    assertPlainText(reader.target.name, 'recipe.reader.target.name', 80);
    if (reader.target.windows !== undefined) {
      if (!Array.isArray(reader.target.windows) || reader.target.windows.length < 1 || reader.target.windows.length > 8) {
        fail('recipe.reader.target.windows', 'Provide 1 to 8 window title substrings.');
      }
      const seenWin = new Set();
      reader.target.windows.forEach((w, idx) => {
        assertPlainText(w, `recipe.reader.target.windows[${idx}]`, 80);
        if (seenWin.has(w)) fail(`recipe.reader.target.windows[${idx}]`, 'Remove duplicate window pattern.');
        seenWin.add(w);
      });
    }
    if (reader.target.hint !== undefined) {
      assertPlainText(reader.target.hint, 'recipe.reader.target.hint', 240);
    }
  }

  if (!isRecord(reader.fields)) fail('recipe.reader.fields', 'Define 1 to 32 fields.');
  const fieldEntries = Object.entries(reader.fields);
  if (fieldEntries.length < 1 || fieldEntries.length > 32) {
    fail('recipe.reader.fields', 'Define 1 to 32 fields.');
  }
  for (const [name, spec] of fieldEntries) {
    const fpath = `recipe.reader.fields.${name}`;
    if (!FIELD_RE.test(name) || name.length > 64 || Object.hasOwn(Object.prototype, name)) {
      fail(fpath, 'Invalid field name.');
    }
    if (!isRecord(spec)) fail(fpath, 'Field spec must be an object.');
    if (spec.type === 'integer' || spec.type === 'number') {
      assertOnlyKeys(spec, new Set(['type', 'min', 'max']), fpath);
      assertFiniteNumber(spec.min, `${fpath}.min`);
      assertFiniteNumber(spec.max, `${fpath}.max`);
      if (spec.type === 'integer') {
        assertSafeInteger(spec.min, `${fpath}.min`, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
        assertSafeInteger(spec.max, `${fpath}.max`, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      }
      if (spec.min > spec.max) fail(fpath, 'min must be less than or equal to max.');
    } else if (spec.type === 'choice') {
      assertOnlyKeys(spec, new Set(['type', 'values']), fpath);
      if (!Array.isArray(spec.values) || spec.values.length < 1 || spec.values.length > 64) {
        fail(`${fpath}.values`, 'Choice field needs 1 to 64 unique values.');
      }
      const seenVals = new Set();
      spec.values.forEach((v, idx) => {
        assertPlainText(v, `${fpath}.values[${idx}]`, 80);
        if (seenVals.has(v)) fail(`${fpath}.values[${idx}]`, 'Remove duplicate choice value.');
        seenVals.add(v);
      });
    } else if (spec.type === 'boolean' || spec.type === 'text') {
      assertOnlyKeys(spec, new Set(['type']), fpath);
    } else {
      fail(fpath, 'Unsupported field type.');
    }
  }

  const rowIds = new Set();
  const rowSpecs = [];
  if (reader.rows !== undefined) {
    if (!Array.isArray(reader.rows) || reader.rows.length > 8) {
      fail('recipe.reader.rows', 'Rows must be an array of at most 8 entries.');
    }
    for (let i = 0; i < reader.rows.length; i++) {
      const rpath = `recipe.reader.rows[${i}]`;
      const row = reader.rows[i];
      if (!isRecord(row)) fail(rpath, 'Row must be an object.');
      assertOnlyKeys(row, ROW_KEYS, rpath);
      assertPlainText(row.id, `${rpath}.id`, 64, FIELD_RE);
      assertPlainText(row.hint, `${rpath}.hint`, 256);
      if (rowIds.has(row.id) || Object.hasOwn(reader.fields, row.id) || Object.hasOwn(Object.prototype, row.id)) {
        fail(`${rpath}.id`, 'Choose a distinct row identifier.');
      }
      if (row.when !== undefined) {
        assertPlainText(row.when, `${rpath}.when`, 80);
        if (reader.fields.phase?.type !== 'choice' || !reader.fields.phase.values.includes(row.when)) {
          fail(`${rpath}.when`, 'Choose one of the declared phase values.');
        }
      }
      rowIds.add(row.id);
      rowSpecs.push(row);
    }
  }

  assertPlainText(context, 'recipe.context', 2048);
  assertPlainText(feedback, 'recipe.feedback', 1024);

  if (references !== undefined) {
    if (!Array.isArray(references) || references.length > REFERENCE_IDS.length) {
      fail('recipe.references', 'Invalid references list.');
    }
    const seenRefs = new Set();
    references.forEach((ref, idx) => {
      if (typeof ref !== 'string' || !REFERENCE_IDS.includes(ref)) {
        fail(`recipe.references[${idx}]`, `Unsupported reference id "${String(ref)}".`);
      }
      if (seenRefs.has(ref)) fail(`recipe.references[${idx}]`, 'Remove duplicate reference.');
      seenRefs.add(ref);
    });
  }

  if (proactive !== undefined && proactive !== 'rules' && proactive !== 'changes') {
    fail('recipe.proactive', 'Choose "rules" or "changes".');
  }

  if (!Array.isArray(rules) || rules.length < 1 || rules.length > 32) {
    fail('recipe.rules', 'Provide 1 to 32 rules.');
  }
  const ruleIds = new Set();
  for (let i = 0; i < rules.length; i++) {
    const rpath = `recipe.rules[${i}]`;
    const rule = rules[i];
    if (!isRecord(rule)) fail(rpath, 'Rule must be an object.');
    assertOnlyKeys(rule, RULE_KEYS, rpath);
    assertPlainText(rule.id, `${rpath}.id`, 64, FIELD_RE);
    if (ruleIds.has(rule.id)) fail(`${rpath}.id`, 'Use a unique rule name.');
    ruleIds.add(rule.id);

    if (rule.frequency !== 'oncePerRun' && rule.frequency !== 'perOccurrence') {
      fail(`${rpath}.frequency`, 'Choose oncePerRun or perOccurrence.');
    }
    if (rule.cooldownMs !== undefined) {
      if (rule.frequency !== 'perOccurrence') {
        fail(`${rpath}.cooldownMs`, 'Only recurring events have a cooldown.');
      }
      assertSafeInteger(rule.cooldownMs, `${rpath}.cooldownMs`, 0, 86_400_000);
    }
    assertSafeInteger(rule.ttlMs, `${rpath}.ttlMs`, 1000, 30000);
    assertPlainText(rule.sampleLine, `${rpath}.sampleLine`, 240);

    if (!Array.isArray(rule.all) || rule.all.length < 1 || rule.all.length > 8) {
      fail(`${rpath}.all`, 'Rule needs 1 to 8 predicates.');
    }
    const seenPred = new Set();
    for (let j = 0; j < rule.all.length; j++) {
      const ppath = `${rpath}.all[${j}]`;
      const pred = rule.all[j];
      if (!isRecord(pred) || typeof pred.op !== 'string' || !VALID_OPS.has(pred.op)) {
        fail(ppath, 'Use a supported predicate operator (changed, eq, gt, crossDownTo).');
      }
      if (pred.op === 'changed') {
        assertOnlyKeys(pred, new Set(['op', 'field']), ppath);
      } else {
        assertOnlyKeys(pred, new Set(['op', 'field', 'value']), ppath);
      }
      if (typeof pred.field !== 'string' || !Object.hasOwn(reader.fields, pred.field)) {
        fail(`${ppath}.field`, 'Choose a declared field.');
      }
      const spec = reader.fields[pred.field];
      if (pred.op === 'gt' || pred.op === 'crossDownTo') {
        if (spec.type !== 'integer' && spec.type !== 'number') {
          fail(`${ppath}.value`, `Operator "${pred.op}" requires a numeric field.`);
        }
        if (!validFact(spec, pred.value)) {
          fail(`${ppath}.value`, 'Use a value within the declared field range.');
        }
      } else if (pred.op === 'eq') {
        if (!validFact(spec, pred.value)) {
          fail(`${ppath}.value`, 'Use a value within the declared field range or choices.');
        }
      }
      const predKey = JSON.stringify(canonicalize(pred));
      if (seenPred.has(predKey)) fail(ppath, 'Remove duplicate predicate.');
      seenPred.add(predKey);
    }
  }

  if (!Array.isArray(doc.examples) || doc.examples.length < 1 || doc.examples.length > 256) {
    fail('examples', 'Include 1 to 256 scripted replay examples.');
  }
  let totalSteps = 0;
  for (let i = 0; i < doc.examples.length; i++) {
    const epath = `examples[${i}]`;
    const ex = doc.examples[i];
    if (!isRecord(ex)) fail(epath, 'Example must be an object.');
    assertOnlyKeys(ex, EXAMPLE_KEYS, epath);
    assertPlainText(ex.name, `${epath}.name`, 80);
    if (!Array.isArray(ex.steps) || ex.steps.length < 1 || ex.steps.length > 256) {
      fail(`${epath}.steps`, 'Example needs 1 to 256 steps.');
    }
    totalSteps += ex.steps.length;
    if (totalSteps > 256) fail(`${epath}.steps`, 'Keep at most 256 steps across all examples.');

    let lastAtMs = -1;
    for (let s = 0; s < ex.steps.length; s++) {
      const spath = `${epath}.steps[${s}]`;
      const step = ex.steps[s];
      if (!isRecord(step)) fail(spath, 'Step must be an object.');
      assertOnlyKeys(step, STEP_KEYS, spath);
      assertSafeInteger(step.atMs, `${spath}.atMs`, 0, 86_400_000);
      if (step.atMs <= lastAtMs) {
        fail(`${spath}.atMs`, 'Move the step after the preceding observation.');
      }
      lastAtMs = step.atMs;

      if (!isRecord(step.facts) || Object.keys(step.facts).length > 32) {
        fail(`${spath}.facts`, 'Step facts must be an object of at most 32 fields.');
      }
      for (const [k, v] of Object.entries(step.facts)) {
        if (!Object.hasOwn(reader.fields, k) || (v !== null && !validFact(reader.fields[k], v))) {
          fail(`${spath}.facts.${k}`, 'Choose a declared field and an allowed value or null.');
        }
      }

      if (step.rows !== undefined) {
        if (!isRecord(step.rows) || Object.keys(step.rows).length > 8) {
          fail(`${spath}.rows`, 'Step rows must be an object of at most 8 rows.');
        }
        for (const [k, slots] of Object.entries(step.rows)) {
          const rowDef = rowSpecs.find((r) => r.id === k);
          if (!rowDef || (rowDef.when !== undefined && rowDef.when !== step.facts.phase)) {
            fail(`${spath}.rows.${k}`, 'Choose a row visible in this phase.');
          }
          if (!Array.isArray(slots) || slots.length > 16) {
            fail(`${spath}.rows.${k}`, 'Row must have at most 16 slots.');
          }
          slots.forEach((slot, idx) => {
            if (slot !== null) assertPlainText(slot, `${spath}.rows.${k}[${idx}]`, 120);
          });
        }
      }

      if (!Array.isArray(step.expect) || step.expect.length > 32) {
        fail(`${spath}.expect`, 'Step expect must be an array of at most 32 rule IDs.');
      }
      const seenExpect = new Set();
      step.expect.forEach((expectedId, idx) => {
        if (typeof expectedId !== 'string' || !ruleIds.has(expectedId)) {
          fail(`${spath}.expect[${idx}]`, `Choose a declared rule ID (unknown "${String(expectedId)}").`);
        }
        if (seenExpect.has(expectedId)) fail(`${spath}.expect[${idx}]`, 'Remove duplicate expected rule ID.');
        seenExpect.add(expectedId);
      });
    }
  }

  const canonical = canonicalize(doc);
  if (Buffer.byteLength(JSON.stringify(canonical), 'utf8') > PACK_BYTE_LIMIT) {
    fail('$', 'Document exceeds 256 KiB.');
  }

  return {
    qualifiedId,
    document: canonical,
    inputs: [...reader.inputs],
    fields: Object.keys(reader.fields),
    rows: [...rowIds],
  };
}

function testPredicate(pred, before, current) {
  const past = before[pred.field];
  const value = current[pred.field];
  if (value == null) return false;
  switch (pred.op) {
    case 'changed':
      return past != null && past !== value;
    case 'crossDownTo':
      return typeof past === 'number' && past > pred.value && value === pred.value;
    case 'eq':
      return value === pred.value;
    case 'gt':
      return typeof value === 'number' && value > pred.value;
    default:
      return false;
  }
}

/**
 * Evaluate all scripted replay examples using exact host `evidence.ts` semantics
 * (deduplicated readings, pending partial holding with TTL, rising-edge level rules).
 */
export function replayModule(validated) {
  const info = validated.document ? validated : validateModule(validated);
  const doc = info.document;
  const fieldNames = Object.keys(doc.recipe.reader.fields);
  const rowDefs = doc.recipe.reader.rows ?? [];
  const rules = doc.recipe.rules;
  const results = [];

  for (let exIdx = 0; exIdx < doc.examples.length; exIdx++) {
    const example = doc.examples[exIdx];
    let previous = null;
    let lastReading = null;
    let ruleState = new Map();

    for (let stepIdx = 0; stepIdx < example.steps.length; stepIdx++) {
      const step = example.steps[stepIdx];
      const atMs = step.atMs;
      const facts = Object.fromEntries(
        fieldNames.map((key) => [key, Object.hasOwn(step.facts, key) ? step.facts[key] : null]),
      );
      const rows = {};
      for (const row of rowDefs) {
        if (step.rows && Object.hasOwn(step.rows, row.id)) {
          if (row.when && !facts.phase) continue;
          rows[row.id] = [...step.rows[row.id]];
        }
      }
      const reading = JSON.stringify({ facts, rows });
      const matched = [];
      let reason;

      if (lastReading === reading) {
        reason = 'Same reading. No new change.';
      } else {
        lastReading = reading;
        const nextRules = new Map();
        reason = !previous ? 'First reading. Waiting for a change.' : 'No matching change.';
        for (const rule of rules) {
          const memory = ruleState.get(rule.id);
          const result = { active: false, fired: memory?.fired };
          nextRules.set(rule.id, result);
          if (rule.frequency === 'oncePerRun' && result.fired !== undefined) {
            reason = 'Already celebrated this run.';
            continue;
          }
          const held = memory?.pending && memory.pending.until > atMs ? memory.pending : undefined;
          const before = held?.before ?? previous ?? {};
          const until = held?.until ?? atMs + rule.ttlMs;
          const partial = rule.all.some((p) => facts[p.field] == null);
          if (partial) {
            if (previous && rule.all.every((p) => facts[p.field] == null || testPredicate(p, before, facts))) {
              result.pending = { before, until };
            }
            result.active = Boolean(memory?.active);
            reason = 'Uncertain reading. Waiting for confirmation.';
            continue;
          }
          result.active = rule.all.every((p) => testPredicate(p, before, facts));
          const edge = rule.all.some((p) => p.op === 'changed' || p.op === 'crossDownTo');
          if (!previous || !result.active || (!edge && memory?.active)) continue;
          if (atMs >= until) {
            reason = 'Moment expired.';
            continue;
          }
          if (result.fired !== undefined && atMs - result.fired < (rule.cooldownMs ?? 0)) {
            reason = 'Cooling down.';
            continue;
          }
          result.fired = atMs;
          matched.push(rule.id);
        }
        ruleState = nextRules;
        previous = facts;
        if (matched.length) reason = `Matched ${matched.join(', ')}`;
      }

      const ok = step.expect.length === matched.length && step.expect.every((id) => matched.includes(id));
      results.push({
        example: exIdx,
        step: stepIdx,
        matched,
        expected: step.expect,
        ok,
        reason: ok ? reason : `expected [${step.expect.join(',')}], got [${matched.join(',')}] (${reason})`,
      });
    }
  }
  return results;
}

/** Validate, replay-verify, and pack a module document into deterministic UTF-8 `.heymod` bytes. */
export function packModule(raw) {
  const validated = validateModule(raw);
  const trace = replayModule(validated);
  const failed = trace.find((step) => !step.ok);
  if (failed) {
    fail(`examples[${failed.example}].steps[${failed.step}]`, failed.reason);
  }
  const json = JSON.stringify(canonicalize(validated.document));
  const bytes = Buffer.from(json, 'utf8');
  if (bytes.length > PACK_BYTE_LIMIT) fail('$', 'Packed .heymod exceeds 256 KiB limit.');
  return { ...validated, bytes };
}
