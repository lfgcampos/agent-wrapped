import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { createInterface } from 'node:readline';
import * as zlib from 'node:zlib';
import type { Signals, TranscriptFile, UsageRecord } from '../../types.js';
import { onOrAfter } from '../../stats.js';

export type Zlib = Partial<Pick<typeof zlib, 'createZstdDecompress'>>;

export const THREAD_ID_RE = /^[\w-]{1,64}$/;

/** Yields nothing for a `.zst` file when zstd is unavailable. Throws on an unreadable file. */
export async function* readLines(path: string, z: Zlib = zlib): AsyncGenerator<string> {
  const zst = path.endsWith('.zst');
  if (zst && typeof z.createZstdDecompress !== 'function') return;
  const file = createReadStream(path);
  const stream = zst ? pipeline(file, z.createZstdDecompress!(), () => {}) : file;
  try {
    yield* createInterface({ input: stream, crlfDelay: Infinity });
  } finally {
    file.destroy();
    stream.destroy();
  }
}

interface Tokens {
  input: number;
  cached: number;
  output: number;
  reasoning: number;
  total: number;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function tokens(value: any): Tokens | null {
  if (value === null || typeof value !== 'object') return null;
  return {
    input: num(value.input_tokens),
    cached: num(value.cached_input_tokens),
    output: num(value.output_tokens),
    reasoning: num(value.reasoning_output_tokens),
    total: num(value.total_tokens),
  };
}

const FIELDS: ReadonlyArray<keyof Tokens> = ['input', 'cached', 'output', 'reasoning', 'total'];

function difference(total: Tokens, prev: Tokens): Tokens {
  const out = { ...total };
  for (const f of FIELDS) out[f] = total[f] - prev[f];
  return out;
}

const RELEVANT_RE = /token_count|turn_context|function_call|custom_tool_call|user_message|session_meta/;

interface Shared {
  seen: Set<string>;
  toolCallIds: Set<string>;
  messages: Set<string>;
  out: UsageRecord[];
  signals: Signals;
  sessionCalls: Map<string, number>;
  toolCounts: Map<string, number>;
}

async function parseFile(file: TranscriptFile, shared: Shared, z: Zlib, cutoff: string | undefined): Promise<void> {
  const { seen, toolCallIds, messages, out, signals, sessionCalls, toolCounts } = shared;
  let threadId = '';
  let model = '';
  let previous: Tokens | null = null;
  let count = 0;
  const waiting: Array<{ record: UsageRecord; key: string }> = [];
  const keep = (record: UsageRecord, key: string): void => {
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    if (threadId && onOrAfter(record.ts, cutoff)) sessionCalls.set(threadId, (sessionCalls.get(threadId) ?? 0) + 1);
    out.push(record);
  };
  for await (const line of readLines(file.path, z)) {
    if (!RELEVANT_RE.test(line)) continue;
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const payload = parsed?.payload;
    const ts = typeof parsed?.timestamp === 'string' ? parsed.timestamp : '';
    if (parsed?.type === 'session_meta') {
      if (!threadId && typeof payload?.id === 'string' && THREAD_ID_RE.test(payload.id)) threadId = payload.id;
    } else if (parsed?.type === 'turn_context') {
      if (typeof payload?.model === 'string' && payload.model) {
        model = payload.model;
        for (const { record, key } of waiting.splice(0)) {
          record.model = model;
          keep(record, key);
        }
      }
    } else if (parsed?.type === 'response_item') {
      if (payload?.type !== 'function_call' && payload?.type !== 'custom_tool_call') continue;
      if (typeof payload.name !== 'string') continue;
      if (!onOrAfter(ts, cutoff)) continue;
      if (typeof payload.call_id === 'string') {
        const key = `${ts}|${payload.call_id}`;
        if (toolCallIds.has(key)) continue;
        toolCallIds.add(key);
      }
      const name = payload.name.startsWith('mcp__') ? 'MCP tool' : payload.name;
      toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1);
    } else if (parsed?.type === 'event_msg') {
      if (payload?.type === 'user_message') {
        if (!onOrAfter(ts, cutoff)) continue;
        if (ts) {
          const key = `${ts}|${typeof payload.message === 'string' ? payload.message : ''}`;
          if (messages.has(key)) continue;
          messages.add(key);
        }
        signals.userMessages++;
        continue;
      }
      if (payload?.type !== 'token_count') continue;
      const total = tokens(payload.info?.total_token_usage);
      const last = tokens(payload.info?.last_token_usage);
      if (!payload.info || typeof payload.info !== 'object') continue;
      let usage = last;
      if (total && previous) {
        if (FIELDS.every((f) => total[f] === previous![f])) continue;
        const reset = FIELDS.some((f) => total[f] < previous![f]);
        if (!reset && !last) usage = difference(total, previous);
      }
      if (total) previous = total;
      else if (previous && last) for (const f of FIELDS) previous[f] += last[f];
      if (!usage || FIELDS.every((f) => usage![f] === 0)) continue;
      const basis = total ?? usage;
      const key = ts ? `${ts}|${FIELDS.map((f) => basis[f]).join('|')}` : '';
      if (key && seen.has(key)) continue;
      const record: UsageRecord = {
        id: `${threadId}:${count++}`,
        ts,
        model,
        input: Math.max(0, usage.input - usage.cached),
        output: usage.output,
        cacheCreate: 0,
        cacheRead: usage.cached,
        project: file.project,
        isSubagent: file.fromSubagentDir,
        skill: null,
      };
      if (model) keep(record, key);
      else waiting.push({ record, key });
    }
  }
}

export async function parseAllWith(
  files: TranscriptFile[],
  z: Zlib,
  cutoff?: string,
): Promise<{ records: UsageRecord[]; signals: Signals }> {
  const signals: Signals = { toolCounts: {}, userMessages: 0, limitEvents: [], overloads: 0, sessionCalls: {} };
  const sessionCalls = new Map<string, number>();
  const toolCounts = new Map<string, number>();
  const shared: Shared = { seen: new Set(), toolCallIds: new Set(), messages: new Set(), out: [], signals, sessionCalls, toolCounts };
  let firstError: unknown;
  let failures = 0;
  for (const file of files) {
    try {
      await parseFile(file, shared, z, cutoff);
    } catch (error) {
      // one unreadable file must not remove the card; a file that fails mid-stream keeps the records read before the failure
      if (failures++ === 0) firstError = error;
    }
  }
  // Every file failed and none left a record: the source failed. Resolving empty
  // would report it as a brand-new install. An empty file list resolves empty.
  if (files.length > 0 && failures === files.length && shared.out.length === 0) throw firstError;
  signals.sessionCalls = Object.fromEntries(sessionCalls);
  signals.toolCounts = Object.fromEntries(toolCounts);
  return { records: shared.out, signals };
}

export function parseAll(files: TranscriptFile[], cutoff?: string): ReturnType<typeof parseAllWith> {
  return parseAllWith(files, zlib, cutoff);
}
