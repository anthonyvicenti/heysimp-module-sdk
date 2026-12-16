export const PACK_BYTE_LIMIT = 256 * 1024;
export const REFERENCE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

const EDITION_RE = /^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}$/;
const PUBLISHER_RE = /^[a-z0-9]+([.-][a-z0-9]+)*$/;
const MODULE_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const LONE_SURROGATE_OR_NUL_RE = /[\u0000\ud800-\udfff]/u;
export const UNSAFE_TEXT_RE =
  /[<>\\\u0000-\u0008\u000b\u000c\u000e-\u001f]|(?:[a-z][a-z0-9+.-]*:|^|\s|\.\.)\/|\b(?:javascript|vbscript|data|file):(?=\S)/i;

const VALID_INPUTS = new Set(['sample', 'image', 'window', 'connector']);
const VALID_OPS = new Set([
  'changed', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'crossDownTo', 'crossBelow', 'crossAbove',
]);
const NUMERIC_OPS = new Set(['gt', 'gte', 'lt', 'lte', 'crossDownTo', 'crossBelow', 'crossAbove']);
const EDGE_OPS = new Set(['changed', 'crossDownTo', 'crossBelow', 'crossAbove']);

const ROOT_KEYS = new Set([
  'format', 'version', 'publisherId', 'moduleId', 'edition', 'hostVersions', 'minAppVersion',
  'capabilities', 'remix', 'derivedFrom', 'title', 'summary', 'recipe', 'examples',
]);
const RECIPE_KEYS = new Set([
  'reader', 'context', 'feedback', 'references', 'proactive', 'sessionMinutes', 'replyTimeoutMs', 'roundEnd', 'rules',
]);
const READER_KEYS = new Set(['kind', 'version', 'inputs', 'fields', 'rows', 'target', 'settings']);
const TARGET_KEYS = new Set(['name', 'windows', 'hint']);
const ROW_KEYS = new Set(['id', 'hint', 'when']);
const RULE_KEYS = new Set(['id', 'all', 'any', 'frequency', 'cooldownMs', 'ttlMs', 'replyTimeoutMs', 'sampleLine']);
const ROUND_END_KEYS = new Set(['field', 'value']);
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
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function checkUniqueKeys(source) {
  const stack = [];
  for (const [token] of source.matchAll(/[{}]|"(?:[^"\\]|\\.)*"\s*:?/g)) {
    if (token === '{') stack.push(new Set());
    else if (token === '}') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1);
      if (keys?.has(key)) fail(key, 'Remove the duplicate JSON field.');
      keys?.add(key);
    }
  }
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

function assertDenseArray(value, path, min, max, label = 'entries') {
  if (!Array.isArray(value) || value.length < min || value.length > max
    || Reflect.ownKeys(value).length !== value.length + 1) {
    fail(path, `Expected a dense list of ${min} to ${max} ${label}.`);
  }
}

function assertPlainText(value, path, maxLength, pattern = /\S/) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength || LONE_SURROGATE_OR_NUL_RE.test(value)) {
    fail(path, `Provide valid UTF-8 plain text up to ${maxLength} characters.`);
  }
  if (!pattern.test(value)) {
    fail(path, 'Use the expected identifier or format.');
  }
  const bad = UNSAFE_TEXT_RE.exec(value);
  if (bad) {
    fail(path, `Use plain text without markup, paths, or external URLs (disallowed token "${bad[0]}").`);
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
      return typeof value === 'string' && value.length <= 512 && Boolean(value.trim()) && !value.includes('\0');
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
  return value === 0 ? 0 : value;
}

/**
 * Validate a HeySimp v2 `module.json` document with full host-parity checks
 * (schema, bounds, plain-text safety, cross-field semantics, and example validity).
 */
export function validateModule(raw) {
  let doc = raw;
  if (typeof raw === 'string' || Buffer.isBuffer(raw) || raw instanceof Uint8Array) {
    let text;
    if (typeof raw === 'string') {
      if (raw.length > PACK_BYTE_LIMIT || Buffer.byteLength(raw, 'utf8') > PACK_BYTE_LIMIT) {
        fail('$', 'Module exceeds 256 KiB pack limit.');
      }
      text = raw;
    } else {
      if (raw.byteLength > PACK_BYTE_LIMIT) fail('$', 'Module exceeds 256 KiB pack limit.');
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      } catch {
        fail('$', 'Use valid UTF-8 text.');
      }
    }
    try {
      doc = JSON.parse(text);
    } catch {
      fail('$', 'Invalid JSON.');
    }
    checkUniqueKeys(text);
  }
  if (!isRecord(doc)) fail('$', 'Module root must be a JSON object.');
  assertOnlyKeys(doc, ROOT_KEYS, '');

  if (doc.format !== 'heysimp.module') fail('format', 'Must be "heysimp.module".');
  if (doc.version !== 2) fail('version', 'Unsupported version. Must be 2.');

  assertPlainText(doc.publisherId, 'publisherId', 128, PUBLISHER_RE);
  assertPlainText(doc.moduleId, 'moduleId', 128, MODULE_ID_RE);
  assertPlainText(doc.edition, 'edition', 64, EDITION_RE);

  assertDenseArray(doc.hostVersions, 'hostVersions', 1, 1);
  if (doc.hostVersions[0] !== 2) fail('hostVersions[0]', 'Must be 2.');
  if (doc.minAppVersion !== undefined) {
    assertPlainText(doc.minAppVersion, 'minAppVersion', 64, EDITION_RE);
  }
  assertDenseArray(doc.capabilities, 'capabilities', 1, 1);
  if (doc.capabilities[0] !== 'activity') fail('capabilities[0]', 'Must be "activity".');
  if (doc.remix !== undefined && doc.remix !== 'closed' && doc.remix !== 'with-credit') {
    fail('remix', 'Must be "closed" or "with-credit".');
  }

  const qualifiedId = `${doc.publisherId}.${doc.moduleId}`;
  if (qualifiedId.length > 128) fail('moduleId', 'Combined publisherId.moduleId exceeds 128 characters.');
  if (doc.derivedFrom !== undefined) {
    if (!isRecord(doc.derivedFrom)) fail('derivedFrom', 'Must be an object.');
    assertOnlyKeys(doc.derivedFrom, DERIVED_KEYS, 'derivedFrom');
    assertPlainText(doc.derivedFrom.qualifiedId, 'derivedFrom.qualifiedId', 128, PUBLISHER_RE);
    if (!doc.derivedFrom.qualifiedId.includes('.')) {
      fail('derivedFrom.qualifiedId', 'Use a qualified identifier containing a dot (publisher.module).');
    }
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
  const { reader, context, feedback, references, proactive, sessionMinutes, replyTimeoutMs, roundEnd, rules } = doc.recipe;

  if (!isRecord(reader)) fail('recipe.reader', 'Missing reader spec.');
  assertOnlyKeys(reader, READER_KEYS, 'recipe.reader');
  if (reader.kind !== 'visual' && reader.kind !== 'facts') {
    fail('recipe.reader.kind', 'Must be "visual" or "facts".');
  }
  if (reader.version !== 1) fail('recipe.reader.version', 'Must be 1.');

  assertDenseArray(reader.inputs, 'recipe.reader.inputs', 1, 4, 'inputs');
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
      assertDenseArray(reader.target.windows, 'recipe.reader.target.windows', 1, 8, 'window patterns');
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

  if (reader.settings !== undefined) {
    assertDenseArray(reader.settings, 'recipe.reader.settings', 0, 12, 'settings');
    if (reader.settings.length > 0 && !reader.inputs.includes('connector')) {
      fail('recipe.reader.settings', 'Connector settings require "connector" in reader.inputs.');
    }
    const settingIds = new Set();
    for (let i = 0; i < reader.settings.length; i++) {
      const spath = `recipe.reader.settings[${i}]`;
      const setting = reader.settings[i];
      if (!isRecord(setting)) fail(spath, 'Setting must be an object.');
      if (setting.type === 'boolean') {
        assertOnlyKeys(setting, new Set(['id', 'type', 'label', 'description', 'default']), spath);
        if (setting.default !== undefined && typeof setting.default !== 'boolean') {
          fail(`${spath}.default`, 'Boolean setting default must be true or false.');
        }
      } else if (setting.type === 'text' || setting.type === 'path') {
        assertOnlyKeys(setting, new Set(['id', 'type', 'label', 'description', 'default']), spath);
        if (setting.default !== undefined) assertPlainText(setting.default, `${spath}.default`, 240);
      } else if (setting.type === 'number') {
        assertOnlyKeys(setting, new Set(['id', 'type', 'label', 'description', 'min', 'max', 'default']), spath);
        if (setting.min !== undefined) assertFiniteNumber(setting.min, `${spath}.min`);
        if (setting.max !== undefined) assertFiniteNumber(setting.max, `${spath}.max`);
        if (setting.min !== undefined && setting.max !== undefined && setting.min > setting.max) {
          fail(spath, 'Set a minimum value less than or equal to the maximum.');
        }
        if (setting.default !== undefined) {
          assertFiniteNumber(setting.default, `${spath}.default`);
          if ((setting.min !== undefined && setting.default < setting.min)
            || (setting.max !== undefined && setting.default > setting.max)) {
            fail(`${spath}.default`, 'Default value must be within the declared number range.');
          }
        }
      } else if (setting.type === 'choice') {
        assertOnlyKeys(setting, new Set(['id', 'type', 'label', 'description', 'values', 'default']), spath);
        assertDenseArray(setting.values, `${spath}.values`, 1, 32, 'choices');
        const seenChoices = new Set();
        setting.values.forEach((v, idx) => {
          assertPlainText(v, `${spath}.values[${idx}]`, 80);
          if (seenChoices.has(v)) fail(`${spath}.values[${idx}]`, 'Remove duplicate choice value.');
          seenChoices.add(v);
        });
        if (setting.default !== undefined) {
          assertPlainText(setting.default, `${spath}.default`, 80);
          if (!setting.values.includes(setting.default)) {
            fail(`${spath}.default`, 'Default value must be one of the declared choices.');
          }
        }
      } else {
        fail(`${spath}.type`, 'Setting type must be boolean, text, path, number, or choice.');
      }
      assertPlainText(setting.id, `${spath}.id`, 64, FIELD_RE);
      if (settingIds.has(setting.id) || Object.hasOwn(Object.prototype, setting.id)) {
        fail(`${spath}.id`, 'Choose a distinct setting identifier.');
      }
      settingIds.add(setting.id);
      assertPlainText(setting.label, `${spath}.label`, 80);
      if (setting.description !== undefined) assertPlainText(setting.description, `${spath}.description`, 240);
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
      assertOnlyKeys(spec, new Set(['type', 'min', 'max', 'label', 'hudPriority', 'volatile']), fpath);
      assertFiniteNumber(spec.min, `${fpath}.min`);
      assertFiniteNumber(spec.max, `${fpath}.max`);
      if (spec.type === 'integer') {
        assertSafeInteger(spec.min, `${fpath}.min`, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
        assertSafeInteger(spec.max, `${fpath}.max`, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      }
      if (spec.min > spec.max) fail(fpath, 'min must be less than or equal to max.');
    } else if (spec.type === 'choice') {
      assertOnlyKeys(spec, new Set(['type', 'values', 'label', 'hudPriority', 'volatile']), fpath);
      assertDenseArray(spec.values, `${fpath}.values`, 1, 64, 'choice values');
      const seenVals = new Set();
      spec.values.forEach((v, idx) => {
        assertPlainText(v, `${fpath}.values[${idx}]`, 80);
        if (seenVals.has(v)) fail(`${fpath}.values[${idx}]`, 'Remove duplicate choice value.');
        seenVals.add(v);
      });
    } else if (spec.type === 'boolean' || spec.type === 'text') {
      assertOnlyKeys(spec, new Set(['type', 'label', 'hudPriority', 'volatile']), fpath);
    } else {
      fail(fpath, 'Unsupported field type.');
    }
    if (spec.label !== undefined) assertPlainText(spec.label, `${fpath}.label`, 40);
    if (spec.hudPriority !== undefined) assertSafeInteger(spec.hudPriority, `${fpath}.hudPriority`, 1, 32);
    if (spec.volatile !== undefined && typeof spec.volatile !== 'boolean') {
      fail(`${fpath}.volatile`, 'volatile must be true or false.');
    }
  }

  const rowIds = new Set();
  const rowSpecs = [];
  if (reader.rows !== undefined) {
    assertDenseArray(reader.rows, 'recipe.reader.rows', 0, 8, 'rows');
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
    assertDenseArray(references, 'recipe.references', 0, 8, 'references');
    const seenRefs = new Set();
    references.forEach((ref, idx) => {
      assertPlainText(ref, `recipe.references[${idx}]`, 64, REFERENCE_ID_RE);
      if (seenRefs.has(ref)) fail(`recipe.references[${idx}]`, 'Remove duplicate reference.');
      seenRefs.add(ref);
    });
  }

  if (proactive !== undefined && proactive !== 'rules' && proactive !== 'changes') {
    fail('recipe.proactive', 'Choose "rules" or "changes".');
  }
  if (sessionMinutes !== undefined) {
    assertSafeInteger(sessionMinutes, 'recipe.sessionMinutes', 5, 480);
  }
  if (replyTimeoutMs !== undefined) {
    assertSafeInteger(replyTimeoutMs, 'recipe.replyTimeoutMs', 1000, 30000);
  }
  if (roundEnd !== undefined) {
    if (!isRecord(roundEnd)) fail('recipe.roundEnd', 'roundEnd must be an object.');
    assertOnlyKeys(roundEnd, ROUND_END_KEYS, 'recipe.roundEnd');
    assertPlainText(roundEnd.field, 'recipe.roundEnd.field', 64, FIELD_RE);
    if (!Object.hasOwn(reader.fields, roundEnd.field)) {
      fail('recipe.roundEnd.field', 'Choose a declared field.');
    }
    if (typeof roundEnd.value === 'string') assertPlainText(roundEnd.value, 'recipe.roundEnd.value', 512);
    if (!validFact(reader.fields[roundEnd.field], roundEnd.value)) {
      fail('recipe.roundEnd.value', 'Use a value within the declared field range or choices.');
    }
  }

  assertDenseArray(rules, 'recipe.rules', 1, 32, 'rules');
  const ruleIds = new Set();
  for (let i = 0; i < rules.length; i++) {
    const rpath = `recipe.rules[${i}]`;
    const rule = rules[i];
    if (!isRecord(rule)) fail(rpath, 'Rule must be an object.');
    assertOnlyKeys(rule, RULE_KEYS, rpath);
    assertPlainText(rule.id, `${rpath}.id`, 64, FIELD_RE);
    if (ruleIds.has(rule.id)) fail(`${rpath}.id`, 'Use a unique rule name.');
    ruleIds.add(rule.id);

    if (rule.frequency !== 'oncePerRun' && rule.frequency !== 'oncePerMatch' && rule.frequency !== 'perOccurrence') {
      fail(`${rpath}.frequency`, 'Choose oncePerRun, oncePerMatch, or perOccurrence.');
    }
    if (rule.frequency === 'oncePerMatch' && roundEnd === undefined) {
      fail(`${rpath}.frequency`, 'oncePerMatch requires recipe.roundEnd to declare when a round or match ends.');
    }
    if (rule.cooldownMs !== undefined) {
      if (rule.frequency !== 'perOccurrence') {
        fail(`${rpath}.cooldownMs`, 'Only recurring events have a cooldown.');
      }
      assertSafeInteger(rule.cooldownMs, `${rpath}.cooldownMs`, 0, 86_400_000);
    }
    assertSafeInteger(rule.ttlMs, `${rpath}.ttlMs`, 1000, 30000);
    if (rule.replyTimeoutMs !== undefined) {
      assertSafeInteger(rule.replyTimeoutMs, `${rpath}.replyTimeoutMs`, 1000, 30000);
    }
    assertPlainText(rule.sampleLine, `${rpath}.sampleLine`, 240);

    if (rule.all === undefined && rule.any === undefined) {
      fail(rpath, 'Add at least one condition under all or any.');
    }
    const validatePredicateBranch = (branchName, list) => {
      if (list === undefined) return;
      assertDenseArray(list, `${rpath}.${branchName}`, 1, 8, 'predicates');
      const seenPred = new Set();
      for (let j = 0; j < list.length; j++) {
        const ppath = `${rpath}.${branchName}[${j}]`;
        const pred = list[j];
        if (!isRecord(pred) || typeof pred.op !== 'string' || !VALID_OPS.has(pred.op)) {
          fail(ppath, `Use a supported predicate operator (${[...VALID_OPS].join(', ')}).`);
        }
        if (pred.op === 'changed') {
          assertOnlyKeys(pred, new Set(['op', 'field']), ppath);
        } else {
          assertOnlyKeys(pred, new Set(['op', 'field', 'value']), ppath);
        }
        assertPlainText(pred.field, `${ppath}.field`, 64, FIELD_RE);
        if (!Object.hasOwn(reader.fields, pred.field)) {
          fail(`${ppath}.field`, 'Choose a declared field.');
        }
        const spec = reader.fields[pred.field];
        if (NUMERIC_OPS.has(pred.op)) {
          assertFiniteNumber(pred.value, `${ppath}.value`);
          if (spec.type !== 'integer' && spec.type !== 'number') {
            fail(`${ppath}.op`, `Operator "${pred.op}" requires a numeric field.`);
          }
          if (!validFact(spec, pred.value)) {
            fail(`${ppath}.value`, 'Use a value within the declared field range.');
          }
        } else if (pred.op === 'eq' || pred.op === 'neq') {
          if (typeof pred.value === 'string') assertPlainText(pred.value, `${ppath}.value`, 512);
          if (!validFact(spec, pred.value)) {
            fail(`${ppath}.value`, 'Use a value within the declared field range or choices.');
          }
        }
        const predKey = JSON.stringify(canonicalize(pred));
        if (seenPred.has(predKey)) fail(ppath, 'Remove duplicate predicate.');
        seenPred.add(predKey);
      }
    };
    validatePredicateBranch('all', rule.all);
    validatePredicateBranch('any', rule.any);
  }

  assertDenseArray(doc.examples, 'examples', 1, 256, 'scripted replay examples');
  let totalSteps = 0;
  for (let i = 0; i < doc.examples.length; i++) {
    const epath = `examples[${i}]`;
    const ex = doc.examples[i];
    if (!isRecord(ex)) fail(epath, 'Example must be an object.');
    assertOnlyKeys(ex, EXAMPLE_KEYS, epath);
    assertPlainText(ex.name, `${epath}.name`, 80);
    assertDenseArray(ex.steps, `${epath}.steps`, 1, 256, 'steps');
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
        if (typeof v === 'string') assertPlainText(v, `${spath}.facts.${k}`, 512);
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
          assertDenseArray(slots, `${spath}.rows.${k}`, 0, 16, 'slots');
          slots.forEach((slot, idx) => {
            if (slot !== null) assertPlainText(slot, `${spath}.rows.${k}[${idx}]`, 120);
          });
        }
      }

      assertDenseArray(step.expect, `${spath}.expect`, 0, 32, 'expected rule IDs');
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
    case 'crossBelow':
      return typeof past === 'number' && typeof value === 'number' && past >= pred.value && value < pred.value;
    case 'crossAbove':
      return typeof past === 'number' && typeof value === 'number' && past <= pred.value && value > pred.value;
    case 'eq':
      return value === pred.value;
    case 'neq':
      return value !== pred.value;
    case 'gt':
      return typeof value === 'number' && value > pred.value;
    case 'gte':
      return typeof value === 'number' && value >= pred.value;
    case 'lt':
      return typeof value === 'number' && value < pred.value;
    case 'lte':
      return typeof value === 'number' && value <= pred.value;
    default:
      return false;
  }
}

/**
 * Evaluate all scripted replay examples using exact host `evidence.ts` semantics
 * (deduplicated readings, pending partial holding with TTL, rising-edge level rules, all + any).
 */
export function replayModule(validated) {
  const info = validated.document ? validated : validateModule(validated);
  const doc = info.document;
  const fieldNames = Object.keys(doc.recipe.reader.fields);
  const rowDefs = doc.recipe.reader.rows ?? [];
  const rules = doc.recipe.rules;
  const roundEnd = doc.recipe.roundEnd;
  const results = [];

  for (let exIdx = 0; exIdx < doc.examples.length; exIdx++) {
    const example = doc.examples[exIdx];
    let previous = null;
    let lastReading = null;
    let roundEnded = false;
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
        const isRoundEnd = roundEnd !== undefined && facts[roundEnd.field] === roundEnd.value;
        const startedNewRound = Boolean(roundEnd && roundEnded && !isRoundEnd && facts[roundEnd.field] != null);
        const effectivePrevious = startedNewRound ? null : previous;
        const nextRules = new Map();
        reason = !previous
          ? 'First reading. Waiting for a change.'
          : startedNewRound
            ? 'New round. Waiting for a change.'
            : 'No matching change.';
        for (const rule of rules) {
          const rawMemory = ruleState.get(rule.id);
          const memory = startedNewRound
            ? (rule.frequency === 'oncePerMatch'
              ? undefined
              : rawMemory ? { active: false, fired: rawMemory.fired } : undefined)
            : rawMemory;
          const result = { active: false, fired: memory?.fired };
          nextRules.set(rule.id, result);
          if ((rule.frequency === 'oncePerRun' || rule.frequency === 'oncePerMatch') && result.fired !== undefined) {
            reason = rule.frequency === 'oncePerMatch' ? 'Already celebrated this match.' : 'Already celebrated this run.';
            continue;
          }
          const held = memory?.pending && memory.pending.until > atMs ? memory.pending : undefined;
          const before = held?.before ?? effectivePrevious ?? {};
          const until = held?.until ?? atMs + rule.ttlMs;
          const allList = rule.all ?? [];
          const anyList = rule.any ?? [];
          const allFalsified = allList.some((p) => facts[p.field] != null && !testPredicate(p, before, facts));
          const allHasNull = allList.some((p) => facts[p.field] == null);
          const anyPassed = anyList.length === 0 || anyList.some((p) => facts[p.field] != null && testPredicate(p, before, facts));
          const anyUncertain = anyList.length > 0 && !anyPassed && anyList.some((p) => facts[p.field] == null);
          if (!allFalsified && (allHasNull || anyUncertain)) {
            if (effectivePrevious) result.pending = { before, until };
            result.active = Boolean(memory?.active);
            reason = 'Uncertain reading. Waiting for confirmation.';
            continue;
          }
          result.active = !allFalsified && !allHasNull && anyPassed;
          const edge = allList.some((p) => EDGE_OPS.has(p.op))
            || anyList.some((p) => facts[p.field] != null && EDGE_OPS.has(p.op) && testPredicate(p, before, facts));
          if (!effectivePrevious || !result.active || (!edge && memory?.active)) continue;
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
        if (roundEnd) {
          roundEnded = isRoundEnd ? true : (facts[roundEnd.field] == null ? roundEnded : false);
        }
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

/** Detect newer v2 schema features so authoring tools can recommend setting `minAppVersion`. */
export function detectFeatureCompatibility(doc) {
  const v0526 = [];
  const v0527 = [];
  const recipe = doc?.recipe ?? {};
  const reader = recipe.reader ?? {};
  if (recipe.proactive !== undefined) v0526.push('recipe.proactive');
  if (recipe.sessionMinutes !== undefined) v0526.push('recipe.sessionMinutes');
  if (recipe.replyTimeoutMs !== undefined) v0527.push('recipe.replyTimeoutMs');
  if (recipe.roundEnd !== undefined) v0527.push('recipe.roundEnd');
  if (Array.isArray(reader.settings) && reader.settings.length > 0) {
    v0526.push('recipe.reader.settings');
    for (const s of reader.settings) {
      if (s?.type === 'number' || s?.type === 'path') v0527.push(`setting:${s.type}`);
    }
  }
  for (const spec of Object.values(reader.fields ?? {})) {
    if (spec?.label !== undefined || spec?.hudPriority !== undefined || spec?.volatile !== undefined) {
      v0527.push('recipe.reader.fields.presentation');
    }
  }
  const v13Ops = new Set(['neq', 'gte', 'lt', 'lte', 'crossBelow', 'crossAbove']);
  for (const rule of recipe.rules ?? []) {
    if (rule.frequency === 'oncePerMatch') v0527.push('recipe.rules[].oncePerMatch');
    if (rule.replyTimeoutMs !== undefined) v0527.push('recipe.rules[].replyTimeoutMs');
    if (Array.isArray(rule.any) && rule.any.length > 0) v0526.push('recipe.rules[].any');
    for (const pred of [...(rule.all ?? []), ...(rule.any ?? [])]) {
      if (v13Ops.has(pred.op)) v0526.push(`op:${pred.op}`);
    }
  }
  const unique = [...new Set([...v0526, ...v0527])];
  return {
    features: unique,
    minRecommendedAppVersion: v0527.length ? '0.5.27' : v0526.length ? '0.5.26' : null,
  };
}

/** JSON Schema (Draft 2020-12) for IDE validation and autocomplete of `module.json`. */
export function moduleJsonSchema() {
  const id = { type: 'string', maxLength: 64, pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' };
  const edition = { type: 'string', maxLength: 64, pattern: '^(0|[1-9][0-9]*)(\\.(0|[1-9][0-9]*)){2}$' };
  const numeric = { type: 'number', minimum: -9007199254740991, maximum: 9007199254740991 };
  const scalar = { anyOf: [numeric, { type: 'boolean' }, { type: 'string', maxLength: 512, pattern: '\\S' }] };
  const predicate = {
    anyOf: [
      { type: 'object', required: ['op', 'field'], additionalProperties: false, properties: { op: { enum: ['changed'] }, field: id } },
      { type: 'object', required: ['op', 'field', 'value'], additionalProperties: false, properties: { op: { enum: ['eq', 'neq'] }, field: id, value: scalar } },
      {
        type: 'object',
        required: ['op', 'field', 'value'],
        additionalProperties: false,
        properties: {
          op: { enum: ['gt', 'gte', 'lt', 'lte', 'crossDownTo', 'crossBelow', 'crossAbove'] },
          field: id,
          value: numeric,
        },
      },
    ],
  };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'HeySimp Activity Module v2',
    type: 'object',
    additionalProperties: false,
    required: ['format', 'version', 'publisherId', 'moduleId', 'edition', 'hostVersions', 'capabilities', 'title', 'summary', 'recipe', 'examples'],
    properties: {
      format: { const: 'heysimp.module' },
      version: { const: 2 },
      publisherId: { type: 'string', maxLength: 128, pattern: '^[a-z0-9]+([.-][a-z0-9]+)*$' },
      moduleId: { type: 'string', maxLength: 128, pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' },
      edition,
      hostVersions: { type: 'array', minItems: 1, maxItems: 1, items: { const: 2 } },
      minAppVersion: edition,
      capabilities: { type: 'array', minItems: 1, maxItems: 1, items: { const: 'activity' } },
      remix: { enum: ['closed', 'with-credit'] },
      derivedFrom: {
        type: 'object',
        additionalProperties: false,
        required: ['qualifiedId', 'edition', 'credit'],
        properties: {
          qualifiedId: { type: 'string', maxLength: 128, pattern: '^[a-z0-9]+([.-][a-z0-9]+)*\\.[a-z0-9]+([.-][a-z0-9]+)*$' },
          edition,
          credit: { type: 'string', maxLength: 120, pattern: '\\S' },
        },
      },
      title: { type: 'string', maxLength: 80, pattern: '\\S' },
      summary: { type: 'string', maxLength: 300, pattern: '\\S' },
      recipe: {
        type: 'object',
        additionalProperties: false,
        required: ['reader', 'context', 'feedback', 'rules'],
        properties: {
          reader: {
            type: 'object',
            additionalProperties: false,
            required: ['kind', 'version', 'inputs', 'fields'],
            properties: {
              kind: { enum: ['visual', 'facts'] },
              version: { const: 1 },
              inputs: { type: 'array', minItems: 1, maxItems: 4, uniqueItems: true, items: { enum: ['sample', 'image', 'window', 'connector'] } },
              fields: {
                type: 'object',
                minProperties: 1,
                maxProperties: 32,
                propertyNames: id,
                additionalProperties: {
                  anyOf: [
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['type', 'min', 'max'],
                      properties: {
                        type: { enum: ['integer', 'number'] },
                        min: numeric,
                        max: numeric,
                        label: { type: 'string', maxLength: 40, pattern: '\\S' },
                        hudPriority: { type: 'integer', minimum: 1, maximum: 32 },
                        volatile: { type: 'boolean' },
                      },
                    },
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['type', 'values'],
                      properties: {
                        type: { const: 'choice' },
                        values: { type: 'array', minItems: 1, maxItems: 64, uniqueItems: true, items: { type: 'string', maxLength: 80, pattern: '\\S' } },
                        label: { type: 'string', maxLength: 40, pattern: '\\S' },
                        hudPriority: { type: 'integer', minimum: 1, maximum: 32 },
                        volatile: { type: 'boolean' },
                      },
                    },
                    {
                      type: 'object',
                      additionalProperties: false,
                      required: ['type'],
                      properties: {
                        type: { enum: ['boolean', 'text'] },
                        label: { type: 'string', maxLength: 40, pattern: '\\S' },
                        hudPriority: { type: 'integer', minimum: 1, maximum: 32 },
                        volatile: { type: 'boolean' },
                      },
                    },
                  ],
                },
              },
              rows: {
                type: 'array',
                maxItems: 8,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['id', 'hint'],
                  properties: { id, hint: { type: 'string', maxLength: 256, pattern: '\\S' }, when: { type: 'string', maxLength: 80, pattern: '\\S' } },
                },
              },
              target: {
                type: 'object',
                additionalProperties: false,
                required: ['name'],
                properties: {
                  name: { type: 'string', maxLength: 80, pattern: '\\S' },
                  windows: { type: 'array', minItems: 1, maxItems: 8, uniqueItems: true, items: { type: 'string', maxLength: 80, pattern: '\\S' } },
                  hint: { type: 'string', maxLength: 240, pattern: '\\S' },
                },
              },
              settings: {
                type: 'array',
                maxItems: 12,
                items: {
                  anyOf: [
                    { type: 'object', additionalProperties: false, required: ['id', 'type', 'label'], properties: { id, type: { const: 'boolean' }, label: { type: 'string', maxLength: 80, pattern: '\\S' }, description: { type: 'string', maxLength: 240, pattern: '\\S' }, default: { type: 'boolean' } } },
                    { type: 'object', additionalProperties: false, required: ['id', 'type', 'label'], properties: { id, type: { enum: ['text', 'path'] }, label: { type: 'string', maxLength: 80, pattern: '\\S' }, description: { type: 'string', maxLength: 240, pattern: '\\S' }, default: { type: 'string', maxLength: 240, pattern: '\\S' } } },
                    { type: 'object', additionalProperties: false, required: ['id', 'type', 'label'], properties: { id, type: { const: 'number' }, label: { type: 'string', maxLength: 80, pattern: '\\S' }, description: { type: 'string', maxLength: 240, pattern: '\\S' }, min: numeric, max: numeric, default: numeric } },
                    { type: 'object', additionalProperties: false, required: ['id', 'type', 'label', 'values'], properties: { id, type: { const: 'choice' }, label: { type: 'string', maxLength: 80, pattern: '\\S' }, description: { type: 'string', maxLength: 240, pattern: '\\S' }, values: { type: 'array', minItems: 1, maxItems: 32, uniqueItems: true, items: { type: 'string', maxLength: 80, pattern: '\\S' } }, default: { type: 'string', maxLength: 80, pattern: '\\S' } } },
                  ],
                },
              },
            },
          },
          context: { type: 'string', maxLength: 2048, pattern: '\\S' },
          feedback: { type: 'string', maxLength: 1024, pattern: '\\S' },
          references: { type: 'array', maxItems: 8, uniqueItems: true, items: { type: 'string', maxLength: 64, pattern: REFERENCE_ID_RE.source } },
          proactive: { enum: ['rules', 'changes'] },
          sessionMinutes: { type: 'integer', minimum: 5, maximum: 480 },
          replyTimeoutMs: { type: 'integer', minimum: 1000, maximum: 30000 },
          roundEnd: {
            type: 'object',
            additionalProperties: false,
            required: ['field', 'value'],
            properties: { field: id, value: scalar },
          },
          rules: {
            type: 'array',
            minItems: 1,
            maxItems: 32,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'frequency', 'ttlMs', 'sampleLine'],
              properties: {
                id,
                all: { type: 'array', minItems: 1, maxItems: 8, uniqueItems: true, items: predicate },
                any: { type: 'array', minItems: 1, maxItems: 8, uniqueItems: true, items: predicate },
                frequency: { enum: ['oncePerRun', 'oncePerMatch', 'perOccurrence'] },
                cooldownMs: { type: 'integer', minimum: 0, maximum: 86400000 },
                ttlMs: { type: 'integer', minimum: 1000, maximum: 30000 },
                replyTimeoutMs: { type: 'integer', minimum: 1000, maximum: 30000 },
                sampleLine: { type: 'string', maxLength: 240, pattern: '\\S' },
              },
            },
          },
        },
      },
      examples: {
        type: 'array',
        minItems: 1,
        maxItems: 256,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'steps'],
          properties: {
            name: { type: 'string', maxLength: 80, pattern: '\\S' },
            steps: {
              type: 'array',
              minItems: 1,
              maxItems: 256,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['atMs', 'facts', 'expect'],
                properties: {
                  atMs: { type: 'integer', minimum: 0, maximum: 86400000 },
                  facts: { type: 'object', maxProperties: 32, propertyNames: id, additionalProperties: { anyOf: [scalar, { type: 'null' }] } },
                  rows: { type: 'object', maxProperties: 8, propertyNames: id, additionalProperties: { type: 'array', maxItems: 16, items: { anyOf: [{ type: 'string', maxLength: 120, pattern: '\\S' }, { type: 'null' }] } } },
                  expect: { type: 'array', maxItems: 32, uniqueItems: true, items: id },
                },
              },
            },
          },
        },
      },
    },
  };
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
