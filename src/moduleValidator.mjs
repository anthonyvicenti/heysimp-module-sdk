export const PACK_BYTE_LIMIT = 256 * 1024;
const EDITION_RE = /^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/;
const ID_RE = /^[a-z0-9][a-z0-9.-]{0,62}[a-z0-9]$/;
const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const VALID_INPUTS = new Set(['sample', 'image', 'window', 'connector']);
const VALID_OPS = new Set(['changed', 'eq', 'gt', 'crossDownTo']);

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

/** Validate a HeySimp v2 `module.json` document and return normalized metadata. */
export function validateModule(raw) {
  let doc = raw;
  if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
    if (bytes.length > PACK_BYTE_LIMIT) fail('$', 'Module exceeds 256 KiB pack limit.');
    try {
      doc = JSON.parse(bytes.toString('utf8'));
    } catch {
      fail('$', 'Invalid JSON.');
    }
  }
  if (!isRecord(doc)) fail('$', 'Module root must be a JSON object.');
  if (doc.format !== 'heysimp.module') fail('format', 'Must be "heysimp.module".');
  if (doc.version !== 2) fail('version', 'Must be 2.');
  if (typeof doc.publisherId !== 'string' || !ID_RE.test(doc.publisherId)) {
    fail('publisherId', 'Use lowercase letters, digits, dots, or dashes (2-64 chars).');
  }
  if (typeof doc.moduleId !== 'string' || !ID_RE.test(doc.moduleId)) {
    fail('moduleId', 'Use lowercase letters, digits, dots, or dashes (2-64 chars).');
  }
  if (typeof doc.edition !== 'string' || !EDITION_RE.test(doc.edition)) {
    fail('edition', 'Use three-part numeric version like 1.0.0.');
  }
  if (!Array.isArray(doc.hostVersions) || !doc.hostVersions.includes(2)) {
    fail('hostVersions', 'Must include host version 2.');
  }
  if (!Array.isArray(doc.capabilities) || doc.capabilities.length !== 1 || doc.capabilities[0] !== 'activity') {
    fail('capabilities', 'Must be ["activity"].');
  }
  if (typeof doc.title !== 'string' || !doc.title.trim() || doc.title.length > 80) {
    fail('title', 'Provide a title up to 80 characters.');
  }
  if (typeof doc.summary !== 'string' || !doc.summary.trim() || doc.summary.length > 300) {
    fail('summary', 'Provide a summary up to 300 characters.');
  }
  if (!isRecord(doc.recipe)) fail('recipe', 'Missing recipe object.');
  const { reader, context, feedback, rules } = doc.recipe;
  if (!isRecord(reader)) fail('recipe.reader', 'Missing reader spec.');
  if (reader.kind !== 'visual' && reader.kind !== 'facts') {
    fail('recipe.reader.kind', 'Must be "visual" or "facts".');
  }
  if (reader.version !== 1) fail('recipe.reader.version', 'Must be 1.');
  if (!Array.isArray(reader.inputs) || !reader.inputs.length || reader.inputs.some((i) => !VALID_INPUTS.has(i))) {
    fail('recipe.reader.inputs', 'Include at least one of sample, image, window, connector.');
  }
  if (!isRecord(reader.fields) || !Object.keys(reader.fields).length) {
    fail('recipe.reader.fields', 'Define at least one field.');
  }
  for (const [name, spec] of Object.entries(reader.fields)) {
    if (!FIELD_RE.test(name)) fail(`recipe.reader.fields.${name}`, 'Invalid field name.');
    if (!isRecord(spec) || !['integer', 'number', 'boolean', 'text', 'choice'].includes(spec.type)) {
      fail(`recipe.reader.fields.${name}`, 'Unsupported field type.');
    }
    if (spec.type === 'choice' && (!Array.isArray(spec.values) || !spec.values.length)) {
      fail(`recipe.reader.fields.${name}.values`, 'Choice field needs values.');
    }
  }
  const rowIds = new Set();
  if (reader.rows !== undefined) {
    if (!Array.isArray(reader.rows)) fail('recipe.reader.rows', 'Rows must be an array.');
    for (let i = 0; i < reader.rows.length; i++) {
      const row = reader.rows[i];
      if (!isRecord(row) || typeof row.id !== 'string' || !FIELD_RE.test(row.id) || typeof row.hint !== 'string') {
        fail(`recipe.reader.rows[${i}]`, 'Each row needs a valid id and hint.');
      }
      rowIds.add(row.id);
    }
  }
  if (typeof context !== 'string' || !context.trim() || context.length > 2048) {
    fail('recipe.context', 'Provide context text up to 2048 characters.');
  }
  if (typeof feedback !== 'string' || !feedback.trim() || feedback.length > 1024) {
    fail('recipe.feedback', 'Provide feedback text up to 1024 characters.');
  }
  if (!Array.isArray(rules)) fail('recipe.rules', 'Rules must be an array.');
  const ruleIds = new Set();
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isRecord(rule) || typeof rule.id !== 'string' || !rule.id.trim()) {
      fail(`recipe.rules[${i}].id`, 'Missing rule id.');
    }
    if (ruleIds.has(rule.id)) fail(`recipe.rules[${i}].id`, 'Duplicate rule id.');
    ruleIds.add(rule.id);
    if (!Array.isArray(rule.all) || !rule.all.length) fail(`recipe.rules[${i}].all`, 'Rule needs at least one predicate.');
    for (let j = 0; j < rule.all.length; j++) {
      const pred = rule.all[j];
      if (!isRecord(pred) || !Object.hasOwn(reader.fields, pred.field) || !VALID_OPS.has(pred.op)) {
        fail(`recipe.rules[${i}].all[${j}]`, 'Predicate must reference a declared field and valid operator.');
      }
    }
  }
  if (!Array.isArray(doc.examples) || !doc.examples.length) {
    fail('examples', 'Include at least one scripted replay example.');
  }
  let totalSteps = 0;
  for (let i = 0; i < doc.examples.length; i++) {
    const ex = doc.examples[i];
    if (!isRecord(ex) || typeof ex.name !== 'string' || !Array.isArray(ex.steps) || !ex.steps.length) {
      fail(`examples[${i}]`, 'Example needs name and steps.');
    }
    for (let s = 0; s < ex.steps.length; s++) {
      totalSteps++;
      const step = ex.steps[s];
      if (!isRecord(step) || typeof step.atMs !== 'number' || !isRecord(step.facts) || !Array.isArray(step.expect)) {
        fail(`examples[${i}].steps[${s}]`, 'Step needs atMs, facts, and expect.');
      }
      for (const expectedId of step.expect) {
        if (!ruleIds.has(expectedId)) {
          fail(`examples[${i}].steps[${s}].expect`, `Unknown rule id "${expectedId}".`);
        }
      }
    }
  }
  if (totalSteps > 256) fail('examples', 'At most 256 steps allowed across all examples.');

  return {
    qualifiedId: `${doc.publisherId}.${doc.moduleId}`,
    document: doc,
    inputs: [...reader.inputs],
    fields: Object.keys(reader.fields),
    rows: [...rowIds],
  };
}

/** Evaluate all scripted replay examples against declared rules. */
export function replayModule(validated) {
  const doc = validated.document ?? validateModule(validated).document;
  const rules = doc.recipe.rules;
  const results = [];

  for (let exIdx = 0; exIdx < doc.examples.length; exIdx++) {
    const example = doc.examples[exIdx];
    const firedOnce = new Set();
    const lastFiredAt = new Map();
    const ruleBefore = new Map();

    for (let stepIdx = 0; stepIdx < example.steps.length; stepIdx++) {
      const step = example.steps[stepIdx];
      const facts = step.facts;
      const matched = [];

      for (const rule of rules) {
        const allKnown = rule.all.every((pred) => facts[pred.field] !== null && facts[pred.field] !== undefined);
        if (!allKnown) continue;
        const prevFacts = ruleBefore.get(rule.id) ?? {};
        if (rule.frequency === 'oncePerRun' && firedOnce.has(rule.id)) {
          ruleBefore.set(rule.id, facts);
          continue;
        }
        const last = lastFiredAt.get(rule.id);
        if (rule.cooldownMs && last !== undefined && step.atMs - last < rule.cooldownMs) {
          ruleBefore.set(rule.id, facts);
          continue;
        }

        const allMatch = rule.all.every((pred) => {
          const cur = facts[pred.field];
          const prev = prevFacts[pred.field];
          if (cur === null || cur === undefined) return false;
          switch (pred.op) {
            case 'eq':
              return cur === pred.value;
            case 'gt':
              return typeof cur === 'number' && typeof pred.value === 'number' && cur > pred.value;
            case 'changed':
              return prev !== undefined && prev !== null && cur !== prev;
            case 'crossDownTo':
              return typeof prev === 'number' && typeof cur === 'number' && typeof pred.value === 'number'
                && prev > pred.value && cur === pred.value;
            default:
              return false;
          }
        });

        ruleBefore.set(rule.id, facts);
        if (allMatch) {
          matched.push(rule.id);
          if (rule.frequency === 'oncePerRun') firedOnce.add(rule.id);
          lastFiredAt.set(rule.id, step.atMs);
        }
      }

      const expected = [...step.expect].sort().join(',');
      const actual = [...matched].sort().join(',');
      results.push({
        example: exIdx,
        step: stepIdx,
        matched,
        expected: step.expect,
        ok: expected === actual,
        reason: expected === actual ? 'matched expected rules' : `expected [${expected}], got [${actual}]`,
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
