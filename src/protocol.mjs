import { createInterface } from 'node:readline';

export const CONNECTOR_PROTOCOL_VERSION = 1;
export const MAX_CONNECTOR_LINE_BYTES = 128 * 1024;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validate a message emitted by a connector on stdout. Returns normalized message or null. */
export function parseConnectorOutput(line) {
  if (typeof line !== 'string' || !line.trim()) return null;
  if (Buffer.byteLength(line, 'utf8') > MAX_CONNECTOR_LINE_BYTES) return null;
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.protocol !== CONNECTOR_PROTOCOL_VERSION || typeof parsed.type !== 'string') {
    return null;
  }
  switch (parsed.type) {
    case 'ready':
      if (typeof parsed.name !== 'string' || !parsed.name.trim()) return null;
      return {
        protocol: 1,
        type: 'ready',
        name: parsed.name.trim().slice(0, 120),
        version: typeof parsed.version === 'string' ? parsed.version.trim().slice(0, 40) : '1.0.0',
      };
    case 'frame': {
      if (!isRecord(parsed.facts)) return null;
      const sequence = typeof parsed.sequence === 'number' && Number.isSafeInteger(parsed.sequence) && parsed.sequence > 0
        ? parsed.sequence
        : 1;
      const atMs = typeof parsed.atMs === 'number' && Number.isFinite(parsed.atMs) ? parsed.atMs : Date.now();
      const rows = isRecord(parsed.rows) ? parsed.rows : undefined;
      const extraContext = typeof parsed.extraContext === 'string'
        ? parsed.extraContext.trim().slice(0, 1500)
        : undefined;
      const notes = Array.isArray(parsed.notes)
        ? parsed.notes
            .filter((item) => typeof item === 'string' && item.trim().length > 0)
            .slice(0, 16)
            .map((item) => item.trim().slice(0, 300))
        : undefined;
      return {
        protocol: 1,
        type: 'frame',
        sequence,
        atMs,
        facts: parsed.facts,
        ...(rows ? { rows } : {}),
        ...(extraContext ? { extraContext } : {}),
        ...(notes?.length ? { notes } : {}),
      };
    }
    case 'status':
      if (parsed.message !== null && typeof parsed.message !== 'string') return null;
      return {
        protocol: 1,
        type: 'status',
        message: parsed.message === null ? null : parsed.message.trim().slice(0, 400),
      };
    case 'stale':
      if (typeof parsed.message !== 'string' || !parsed.message.trim()) return null;
      return {
        protocol: 1,
        type: 'stale',
        message: parsed.message.trim().slice(0, 400),
      };
    case 'error':
      if (typeof parsed.message !== 'string' || !parsed.message.trim()) return null;
      return {
        protocol: 1,
        type: 'error',
        message: parsed.message.trim().slice(0, 400),
        fatal: parsed.fatal === true,
      };
    default:
      return null;
  }
}

/**
 * Run a read-only HeySimp connector over stdio JSON-lines (stdin/stdout).
 * Handles start/stop lifecycle, sequence numbering, and clean shutdown on EOF.
 */
export function runConnector(definition, io = { input: process.stdin, output: process.stdout, exit: (code) => process.exit(code) }) {
  let sequence = 0;
  let started = false;
  let stopFn = null;
  let stopped = false;

  function emit(payload) {
    if (stopped || io.output.destroyed || io.output.writableEnded) return;
    io.output.write(JSON.stringify({ protocol: CONNECTOR_PROTOCOL_VERSION, ...payload }) + '\n');
  }

  function shutdown(code = 0) {
    if (stopped) return;
    stopped = true;
    try {
      stopFn?.();
    } catch {
      // Ignore cleanup errors on shutdown.
    }
    stopFn = null;
    rl.close();
    if (typeof io.exit === 'function') io.exit(code);
  }

  const ctx = {
    frame(data) {
      emit({
        type: 'frame',
        sequence: ++sequence,
        atMs: typeof data.atMs === 'number' ? data.atMs : Date.now(),
        facts: data.facts ?? {},
        ...(data.rows ? { rows: data.rows } : {}),
        ...(data.extraContext ? { extraContext: String(data.extraContext).slice(0, 1500) } : {}),
        ...(Array.isArray(data.notes) && data.notes.length ? { notes: data.notes.slice(0, 16) } : {}),
      });
    },
    status(message) {
      emit({ type: 'status', message: message ? String(message).slice(0, 400) : null });
    },
    stale(message) {
      emit({ type: 'stale', message: String(message).slice(0, 400) });
    },
    error(message, fatal = false) {
      emit({ type: 'error', message: String(message).slice(0, 400), fatal: Boolean(fatal) });
      if (fatal) shutdown(1);
    },
  };

  emit({
    type: 'ready',
    name: definition.name || 'HeySimp Connector',
    version: definition.version || '1.0.0',
  });

  const rl = createInterface({ input: io.input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(msg) || typeof msg.type !== 'string') return;
    if (msg.type === 'start' && !started && !stopped) {
      started = true;
      try {
        const result = definition.start({
          ...ctx,
          runId: typeof msg.runId === 'string' ? msg.runId : 'run-1',
          sourceId: typeof msg.sourceId === 'string' ? msg.sourceId : 'connector',
          generation: typeof msg.generation === 'number' ? msg.generation : 1,
          config: isRecord(msg.config) ? msg.config : {},
        });
        if (result && typeof result.then === 'function') {
          result.then(
            (cleanup) => {
              if (stopped) {
                try { if (typeof cleanup === 'function') cleanup(); } catch { /* ignore */ }
                return;
              }
              stopFn = typeof cleanup === 'function' ? cleanup : () => {};
            },
            (err) => {
              ctx.error(err instanceof Error ? err.message : String(err), true);
            },
          );
        } else {
          stopFn = typeof result === 'function' ? result : () => {};
        }
      } catch (err) {
        ctx.error(err instanceof Error ? err.message : String(err), true);
      }
    } else if (msg.type === 'stop') {
      shutdown(0);
    }
  });
  rl.on('close', () => shutdown(0));

  return { stop: () => shutdown(0) };
}
