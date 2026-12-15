import type { Readable, Writable } from 'node:stream';

export const CONNECTOR_PROTOCOL_VERSION: 1;
export const MAX_CONNECTOR_LINE_BYTES: number;
export const PACK_BYTE_LIMIT: number;
export const REFERENCE_ID_RE: RegExp;
export const UNSAFE_TEXT_RE: RegExp;

export type FactValue = number | boolean | string | null;
export type FactsMap = Record<string, FactValue>;
export type RowsMap = Record<string, (string | null)[]>;

export interface ConnectorFrameInput {
  atMs?: number;
  facts: FactsMap;
  rows?: RowsMap;
  extraContext?: string;
  notes?: string[];
}

export interface ConnectorContext {
  runId: string;
  sourceId: string;
  generation: number;
  config: Record<string, unknown>;
  frame(data: ConnectorFrameInput): void;
  status(message: string | null): void;
  stale(message: string): void;
  error(message: string, fatal?: boolean): void;
}

export interface ConnectorDefinition {
  name: string;
  version?: string;
  start(ctx: ConnectorContext): (() => void) | void | Promise<(() => void) | void>;
}

export interface ConnectorIO {
  input: Readable;
  output: Writable;
  exit?: (code: number) => void;
}

export type ConnectorOutputMessage =
  | { protocol: 1; type: 'ready'; name: string; version: string }
  | { protocol: 1; type: 'frame'; sequence: number; atMs: number; facts: FactsMap; rows?: RowsMap; extraContext?: string; notes?: string[] }
  | { protocol: 1; type: 'status'; message: string | null }
  | { protocol: 1; type: 'stale'; message: string }
  | { protocol: 1; type: 'error'; message: string; fatal: boolean };

export function parseConnectorOutput(line: string): ConnectorOutputMessage | null;
export function runConnector(definition: ConnectorDefinition, io?: ConnectorIO): { stop(): void };

export class ModuleValidationError extends Error {
  readonly path: string;
  constructor(path: string, message: string);
}

export interface ValidatedModule {
  qualifiedId: string;
  document: Record<string, unknown>;
  inputs: string[];
  fields: string[];
  rows: string[];
}

export interface ReplayStepResult {
  example: number;
  step: number;
  matched: string[];
  expected: string[];
  ok: boolean;
  reason: string;
}

export interface FeatureCompatibility {
  features: string[];
  minRecommendedAppVersion: string | null;
}

export function canonicalize<T>(value: T): T;
export function validFact(spec: Record<string, unknown>, value: unknown): boolean;
export function validateModule(raw: string | Buffer | Uint8Array | Record<string, unknown>): ValidatedModule;
export function replayModule(validated: ValidatedModule | Record<string, unknown>): ReplayStepResult[];
export function packModule(raw: string | Buffer | Uint8Array | Record<string, unknown>): ValidatedModule & { bytes: Buffer };
export function detectFeatureCompatibility(doc: Record<string, unknown>): FeatureCompatibility;
export function moduleJsonSchema(): Record<string, unknown>;
export function selectConnectorName(candidates: readonly string[], moduleId?: string): string | null;
export function findConnectorEntry(dir: string, moduleId?: string): string | null;
export function checkLiveFrame(doc: Record<string, unknown>, frame: { facts?: FactsMap; rows?: RowsMap }): string[];
export function runDevInspector(
  dir: string,
  opts?: { once?: boolean; demo?: boolean; connector?: string; config?: Record<string, unknown>; timeoutMs?: number; log?: (line: string) => void },
): Promise<{ framesSeen: number; droppedFrames: number; warnings: string[] }>;
