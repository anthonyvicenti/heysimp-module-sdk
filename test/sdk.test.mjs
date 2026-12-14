import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  packModule,
  parseConnectorOutput,
  replayModule,
  runConnector,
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
