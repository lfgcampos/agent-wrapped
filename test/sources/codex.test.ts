import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, readFile, readdir, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as zlib from 'node:zlib';
import { PassThrough } from 'node:stream';
import { codex } from '../../src/sources/codex/index.js';
import { parseAllWith, readLines } from '../../src/sources/codex/parse.js';
import { discoverWith, projectKey } from '../../src/sources/codex/discover.js';
import { analyseSource } from '../../src/pipeline.js';
import { computeStats } from '../../src/stats.js';
import { renderTerminal } from '../../src/render-terminal.js';
import { renderJson } from '../../src/run.js';
import type { TranscriptFile } from '../../src/types.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixtureHome = join(repo, 'test', 'fixtures', 'codex');
const NOW = new Date('2026-08-04T12:00:00.000');
const hasZstd = typeof zlib.zstdCompressSync === 'function';
const zst = (text: string): Buffer => zlib.zstdCompressSync(Buffer.from(text));

interface Tok {
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  total_tokens: number;
}

function tok(input: number, cached: number, output: number, reasoning = 0): Tok {
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    output_tokens: output,
    reasoning_output_tokens: reasoning,
    total_tokens: input + output,
  };
}

function line(timestamp: string, type: string, payload: unknown): string {
  return JSON.stringify({ timestamp, type, payload });
}

function meta(id: string, cwd?: unknown, extra: object = {}): string {
  return line('2026-08-01T10:00:00.000Z', 'session_meta', { id, cwd, ...extra });
}

function turn(model: string, ts = '2026-08-01T10:00:01.000Z'): string {
  return line(ts, 'turn_context', { model });
}

function count(ts: string, info: unknown): string {
  return line(ts, 'event_msg', { type: 'token_count', info });
}

function usage(ts: string, total: Tok, last?: Tok): string {
  return count(ts, { total_token_usage: total, ...(last ? { last_token_usage: last } : {}) });
}

async function home(files: Record<string, string | Buffer>): Promise<string> {
  const h = await mkdtemp(join(tmpdir(), 'aw-codex-'));
  for (const [name, body] of Object.entries(files)) {
    const path = join(h, '.codex', 'sessions', '2026', '08', '01', name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
  }
  return h;
}

async function run(files: Record<string, string | Buffer>) {
  const h = await home(files);
  const found = await codex.discover(codex.root(h)!);
  return codex.parse(found.sort((a, b) => a.path.localeCompare(b.path)));
}

function last(ts: string, t: Tok): string {
  return count(ts, { last_token_usage: t });
}

function sessionPath(h: string, name: string): string {
  return join(h, '.codex', 'sessions', '2026', '08', '01', name);
}

test('the source identifies itself', async () => {
  assert.equal(codex.id, 'codex');
  assert.equal(codex.label, 'Codex');
  assert.deepEqual([...codex.unsupported], ['skills', 'limitEvents']);
  assert.equal(codex.pruning, undefined);
  assert.equal(codex.root(fixtureHome), join(fixtureHome, '.codex', 'sessions'));
  assert.equal(codex.root(await mkdtemp(join(tmpdir(), 'aw-empty-'))), null);
  assert.equal(codex.notInstalled, 'No Codex sessions found under ~/.codex/sessions.');
});

const rollout = (id: string, ...events: string[]) => [meta(id, '/r'), turn('m'), ...events].join('\n');

test('rule 1: a zlib without zstd skips a .zst beside a .jsonl and never throws', async () => {
  const t = tok(10, 0, 5);
  const text = rollout('a', usage('2026-08-01T10:00:04.000Z', t, t));
  const h = await home({ 'a.jsonl': text, 'b.jsonl.zst': Buffer.from(text) });
  const files = await discoverWith(codex.root(h)!, {});
  assert.deepEqual(files.map((f) => basename(f.path)), ['a.jsonl']);
  const zstFile: TranscriptFile = { path: sessionPath(h, 'b.jsonl.zst'), size: 0, mtime: 0, project: 'p', fromSubagentDir: false };
  const parsed = await parseAllWith([zstFile], {});
  assert.deepEqual(parsed.records, []);
  assert.deepEqual(parsed.signals.sessionCalls, {});
  const lines: string[] = [];
  for await (const l of readLines(zstFile.path, {})) lines.push(l);
  assert.deepEqual(lines, []);
});

test('parseAllWith rejects when every file of a non-empty list fails to open', async () => {
  const h = await home({});
  const gone = [file(sessionPath(h, 'gone-a.jsonl')), file(sessionPath(h, 'gone-b.jsonl'))];
  await assert.rejects(parseAllWith(gone, zlib), { code: 'ENOENT' });
});

test('parseAllWith resolves when at least one file is read and the others fail to open', async () => {
  const t = tok(10, 0, 5);
  const h = await home({ 'a.jsonl': rollout('a', usage(T4, t, t)) });
  const files = [file(sessionPath(h, 'gone.jsonl')), file(sessionPath(h, 'a.jsonl'))];
  const { records } = await parseAllWith(files, zlib);
  assert.equal(records.length, 1);
});

test('parseAllWith resolves with no records for an empty list', async () => {
  const { records } = await parseAllWith([], zlib);
  assert.deepEqual(records, []);
});

test('rule 1: no file of the codex source imports a named zstd function from node:zlib', async () => {
  const dir = join(repo, 'src', 'sources', 'codex');
  const names = await readdir(dir);
  assert.ok(names.length >= 3);
  for (const name of names) {
    const text = await readFile(join(dir, name), 'utf8');
    assert.doesNotMatch(text, /import\s*(type\s*)?\{[^}]*zstd[^}]*\}\s*from\s*['"](node:)?zlib['"]/i, name);
  }
});

test('rule 1: a compressed rollout is streamed in full', { skip: !hasZstd }, async () => {
  const events = Array.from({ length: 300 }, (_, n) => {
    const t = tok(10 + n, 0, 5 + n);
    return usage(`2026-08-01T10:${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000Z`, t, t);
  });
  const { records, signals } = await run({ 'a.jsonl.zst': zst(rollout('z', ...events)) });
  assert.equal(records.length, 300);
  assert.equal(signals.sessionCalls['z'], 300);
});

test('rule 2: null info, missing last_token_usage and a corrupt .zst never throw', async () => {
  const good = [meta('g', '/r'), turn('m'), usage('2026-08-01T10:00:04.000Z', tok(10, 0, 5), tok(10, 0, 5))].join('\n');
  const bad = [
    meta('b', '/r'),
    turn('m'),
    count('2026-08-01T10:00:05.000Z', null),
    count('2026-08-01T10:00:06.000Z', {}),
    usage('2026-08-01T10:00:07.000Z', tok(10, 0, 5)),
    usage('2026-08-01T10:00:08.000Z', tok(7, 0, 3), tok(7, 0, 3)),
  ].join('\n');
  const { records } = await run({ 'good.jsonl': good, 'bad.jsonl': bad, 'corrupt.jsonl.zst': Buffer.from('not zstd') });
  assert.equal(records.length, 2);
  assert.deepEqual(records.map((r) => r.output).sort(), [3, 5]);
});

test('rule 2: a torn line in the middle and at the end keeps the counted events around it', async () => {
  const torn = '{"timestamp":"2026-08-01T10:00:09.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_tok';
  const { records } = await run({
    'a.jsonl': [
      rollout('a', usage('2026-08-01T10:00:04.000Z', tok(10, 0, 5), tok(10, 0, 5))),
      torn,
      usage('2026-08-01T10:00:05.000Z', tok(30, 0, 9), tok(20, 0, 4)),
      torn,
    ].join('\n'),
  });
  assert.equal(records.length, 2);
});

test('rule 2: a corrupt .zst handed straight to parse is skipped and the good file still counts', async () => {
  const h = await home({
    'good.jsonl': [meta('g', '/r'), turn('m'), usage('2026-08-01T10:00:04.000Z', tok(10, 0, 5), tok(10, 0, 5))].join('\n'),
    'corrupt.jsonl.zst': Buffer.from('not zstd'),
  });
  const dir = join(h, '.codex', 'sessions', '2026', '08', '01');
  const file = (name: string): TranscriptFile => ({ path: join(dir, name), size: 0, mtime: 0, project: 'p', fromSubagentDir: false });
  const { records } = await codex.parse([file('corrupt.jsonl.zst'), file('good.jsonl')]);
  assert.equal(records.length, 1);
});

test('rule 3: a lower total with no last_token_usage emits nothing', async () => {
  const { records } = await run({
    'a.jsonl': [
      meta('a', '/r'),
      turn('m'),
      usage('2026-08-01T10:00:04.000Z', tok(1000, 0, 100), tok(1000, 0, 100)),
      usage('2026-08-01T10:00:05.000Z', tok(300, 0, 30)),
    ].join('\n'),
  });
  assert.equal(records.length, 1);
});

test('rule 3: a repeated total counts once', async () => {
  const t = tok(100, 0, 10);
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), turn('m'), usage('2026-08-01T10:00:04.000Z', t, t), usage('2026-08-01T10:00:05.000Z', t, t)].join('\n'),
  });
  assert.equal(records.length, 1);
});

test('rule 3: the first event emits last_token_usage, never the carried total', async () => {
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), turn('m'), usage('2026-08-01T10:00:04.000Z', tok(5000, 0, 400), tok(100, 0, 7))].join('\n'),
  });
  assert.equal(records[0]!.input, 100);
  assert.equal(records[0]!.output, 7);
});

test('rule 3: a missing last_token_usage becomes the difference of the totals', async () => {
  const { records } = await run({
    'a.jsonl': [
      meta('a', '/r'),
      turn('m'),
      usage('2026-08-01T10:00:04.000Z', tok(100, 0, 10), tok(100, 0, 10)),
      usage('2026-08-01T10:00:05.000Z', tok(250, 50, 30)),
    ].join('\n'),
  });
  assert.equal(records.length, 2);
  assert.equal(records[1]!.input, 100);
  assert.equal(records[1]!.cacheRead, 50);
  assert.equal(records[1]!.output, 20);
});

test('rule 3: a lower total after compaction gives last_token_usage and no negative record', async () => {
  const { records } = await run({
    'a.jsonl': [
      meta('a', '/r'),
      turn('m'),
      usage('2026-08-01T10:00:04.000Z', tok(1000, 0, 100), tok(1000, 0, 100)),
      usage('2026-08-01T10:00:05.000Z', tok(300, 0, 30), tok(300, 0, 30)),
      usage('2026-08-01T10:00:06.000Z', tok(400, 0, 50)),
    ].join('\n'),
  });
  assert.deepEqual(records.map((r) => r.output), [100, 30, 20]);
  assert.ok(records.every((r) => r.input >= 0 && r.output >= 0 && r.cacheRead >= 0));
});

test('rule 4: three shared token_count lines and one distinct line give 4 records', async () => {
  const shared = [1, 2, 3].map((n) => {
    const t = tok(100 * n, 0, 10 * n);
    return usage(`2026-08-01T10:00:0${n}.000Z`, t, t);
  });
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), turn('m'), ...shared].join('\n'),
    'b.jsonl': [meta('b', '/r'), turn('m'), ...shared, usage('2026-08-01T10:00:08.000Z', tok(9000, 0, 90), tok(9000, 0, 90))].join('\n'),
  });
  assert.equal(records.length, 4);
});

test('rule 4: an empty timestamp is always counted', async () => {
  const t = tok(100, 0, 10);
  const body = [meta('a', '/r'), turn('m'), usage('', t, t)].join('\n');
  const { records } = await run({ 'a.jsonl': body, 'b.jsonl': body.replace('"a"', '"b"') });
  assert.equal(records.length, 2);
});

test('rule 5: cache is a subset of input, and never goes negative', async () => {
  const { records } = await run({
    'a.jsonl': [
      meta('a', '/r'),
      turn('m'),
      usage('2026-08-01T10:00:04.000Z', tok(1000, 900, 10), tok(1000, 900, 10)),
      usage('2026-08-01T10:00:05.000Z', tok(1500, 1500, 20), tok(500, 600, 10)),
    ].join('\n'),
  });
  assert.equal(records[1]!.input, 0);
  const stats = computeStats([records[0]!]);
  assert.equal(stats.contextRead, 1000);
  assert.equal(stats.readWriteRatio, 100);
});

test('rule 6: written is output_tokens only, reasoning is not added', async () => {
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), turn('m'), usage('2026-08-01T10:00:04.000Z', tok(10, 0, 7, 99), tok(10, 0, 7, 99))].join('\n'),
  });
  assert.equal(records[0]!.output, 7);
});

test('rule 7: a record before turn_context takes the next model', async () => {
  const t = tok(10, 0, 5);
  const { records, signals } = await run({
    'a.jsonl': [meta('a', '/r'), usage('2026-08-01T10:00:04.000Z', t, t), turn('gpt-late', '2026-08-01T10:00:05.000Z')].join('\n'),
  });
  assert.deepEqual(records.map((r) => r.model), ['gpt-late']);
  assert.deepEqual(signals.sessionCalls, { a: 1 });
});

test('rule 7: a file with no turn_context adds no empty model', async () => {
  const t = tok(10, 0, 5);
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), usage('2026-08-01T10:00:04.000Z', t, t)].join('\n'),
    'b.jsonl': [meta('b', '/r'), turn('m'), usage('2026-08-01T10:00:05.000Z', tok(20, 0, 8), tok(20, 0, 8))].join('\n'),
  });
  assert.equal(records.length, 1);
  assert.deepEqual(computeStats(records).models.map((m) => m.model), ['other model']);
});

test('tool calls are deduplicated by call_id, MCP names fold, and a nameless call is ignored', async () => {
  const call = (name: unknown, id: string, type = 'function_call') =>
    line('2026-08-01T10:00:02.000Z', 'response_item', { type, name, call_id: id });
  const { signals } = await run({
    'a.jsonl': [
      meta('a', '/r'),
      call('shell', 'c1'),
      call('shell', 'c1'),
      call('shell', 'c2', 'custom_tool_call'),
      call('mcp__srv__tool', 'c3'),
      call(undefined, 'c4'),
      line('2026-08-01T10:00:03.000Z', 'event_msg', { type: 'user_message' }),
    ].join('\n'),
  });
  assert.deepEqual(signals.toolCounts, { shell: 2, 'MCP tool': 1 });
  assert.equal(signals.userMessages, 1);
});

test('rule 8: --json holds neither the cwd nor a file path', async () => {
  const outcome = await analyseSource(codex, fixtureHome, { since: null, save: false, now: NOW });
  if (!outcome.ok) throw new Error('expected the codex fixture to succeed');
  const json = renderJson([codex], [outcome]);
  assert.doesNotMatch(json, /secret-repo/);
  assert.doesNotMatch(json, /rollout-/);
  assert.doesNotMatch(json, new RegExp(fixtureHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.deepEqual(Object.keys(outcome.result.signals.sessionCalls).sort(), ['thread-a', 'thread-b', 'thread-c']);
});

test('rule 9: a repository and its worktree are one project', async () => {
  const files = await codex.discover(codex.root(fixtureHome)!);
  assert.equal(files.length, 3);
  assert.equal(new Set(files.map((f) => f.project)).size, 1);
  const outcome = await analyseSource(codex, fixtureHome, { since: null, save: false, now: NOW });
  if (!outcome.ok) throw new Error('expected the codex fixture to succeed');
  assert.equal(outcome.result.stats.repoCount, 1);
});

test('rule 9: parent_thread_id marks a subagent file', async () => {
  const files: TranscriptFile[] = await codex.discover(codex.root(fixtureHome)!);
  assert.deepEqual(files.filter((f) => f.fromSubagentDir).map((f) => basename(f.path)), ['rollout-c.jsonl']);
});

test('rule 9: files without a valid session_meta are skipped, and a bad cwd gets one fixed key', async () => {
  const h = await home({
    'a.jsonl': [turn('m')].join('\n'),
    'b.jsonl': 'not json',
    'c.jsonl': meta('c', 'relative/path'),
    'd.jsonl': meta('d'),
    'e.jsonl': meta('e', '/x/.claude/worktrees/w'),
  });
  const files = await codex.discover(codex.root(h)!);
  assert.deepEqual(files.map((f) => f.project).sort(), ['(unknown)', '(unknown)', '/x']);
});

test('rule 9: discover reads .jsonl.zst first lines', { skip: !hasZstd }, async () => {
  const h = await home({ 'a.jsonl.zst': zst(meta('z', '/r/.worktrees/w')) });
  const files = await codex.discover(codex.root(h)!);
  assert.deepEqual(files.map((f) => f.project), ['/r']);
});

test('the fixture renders with no skills panel, no battle scars and no 0%', async () => {
  const outcome = await analyseSource(codex, fixtureHome, { since: null, save: false, now: NOW });
  if (!outcome.ok) throw new Error('expected the codex fixture to succeed');
  const card = renderTerminal(outcome.result);
  assert.match(card, /CODEX/);
  assert.doesNotMatch(card, /HOW YOU WORK/);
  assert.doesNotMatch(card, /skills used/);
  assert.doesNotMatch(card, /battle scars/i);
  assert.doesNotMatch(card, /(^|[^\d.])0%/m);
});

const T4 = '2026-08-01T10:00:04.000Z';
const T5 = '2026-08-01T10:00:05.000Z';

test('state before drop: a record dropped for lack of a model does not block its copy in another file', async () => {
  const t = tok(10, 0, 5);
  const event = usage(T4, t, t);
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), event].join('\n'),
    'b.jsonl': rollout('b', event),
  });
  assert.equal(records.length, 1);
  assert.equal(records[0]!.model, 'm');
});

test('state before drop: a file whose records are all dropped adds no key to sessionCalls', async () => {
  const t = tok(10, 0, 5);
  const { records, signals } = await run({ 'a.jsonl': [meta('a', '/r'), usage(T4, t, t)].join('\n') });
  assert.equal(records.length, 0);
  assert.deepEqual(signals.sessionCalls, {});
});

test('dedupe: human turns are counted once per timestamp and text across files', async () => {
  const msg = (ts: string, message: string) => line(ts, 'event_msg', { type: 'user_message', message });
  const shared = [msg(T4, 'one'), msg(T5, 'two')];
  const { signals } = await run({
    'a.jsonl': [meta('a', '/r'), ...shared].join('\n'),
    'b.jsonl': [meta('b', '/r'), ...shared, msg('2026-08-01T10:00:06.000Z', 'three')].join('\n'),
  });
  assert.equal(signals.userMessages, 3);
});

test('dedupe: human turns with an empty timestamp are always counted', async () => {
  const body = [meta('a', '/r'), line('', 'event_msg', { type: 'user_message', message: 'x' })].join('\n');
  const { signals } = await run({ 'a.jsonl': body, 'b.jsonl': body });
  assert.equal(signals.userMessages, 2);
});

test('dedupe: a tool call is keyed by timestamp and call_id', async () => {
  const call = (ts: string, id: string) => line(ts, 'response_item', { type: 'function_call', name: 'shell', call_id: id });
  const { signals } = await run({
    'a.jsonl': [meta('a', '/r'), call(T4, 'c1'), call(T5, 'c1'), call(T5, 'c1')].join('\n'),
  });
  assert.deepEqual(signals.toolCounts, { shell: 2 });
});

test('dedupe: an event with last_token_usage and no total counts once', async () => {
  const t = tok(10, 0, 5);
  const { records } = await run({
    'a.jsonl': rollout('a', last(T4, t), last(T4, t)),
    'b.jsonl': rollout('b', last(T4, t)),
  });
  assert.equal(records.length, 1);
});

test('dedupe: an all-zero event adds no call', async () => {
  const zero = tok(0, 0, 0);
  const { records, signals } = await run({ 'a.jsonl': rollout('a', usage(T4, zero, zero), last(T5, zero)) });
  assert.equal(records.length, 0);
  assert.deepEqual(signals.sessionCalls, {});
});

test('rule 4: one timestamp with different totals gives 2 records', async () => {
  const x = tok(100, 0, 10);
  const y = tok(90, 0, 20);
  const { records } = await run({
    'a.jsonl': rollout('a', usage(T4, x, x)),
    'b.jsonl': rollout('b', usage(T4, y, y)),
  });
  assert.equal(records.length, 2);
});

test('rule 3: events that differ only in cached_input_tokens are both counted', async () => {
  const { records } = await run({
    'a.jsonl': rollout('a', usage(T4, tok(100, 0, 10), tok(100, 0, 10)), usage(T5, tok(100, 50, 10), tok(100, 50, 10))),
  });
  assert.equal(records.length, 2);
});

test('rule 3: last_token_usage wins over the difference of the totals when both exist', async () => {
  const { records } = await run({
    'a.jsonl': rollout('a', usage(T4, tok(100, 0, 10), tok(100, 0, 10)), usage(T5, tok(250, 0, 30), tok(120, 0, 15))),
  });
  assert.equal(records[1]!.input, 120);
  assert.equal(records[1]!.output, 15);
});

test('rule 7: each turn_context sets the model of the events after it', async () => {
  const x = tok(10, 0, 5);
  const y = tok(20, 0, 8);
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), turn('m1'), usage(T4, x, x), turn('m2', T5), usage('2026-08-01T10:00:06.000Z', y, y)].join('\n'),
  });
  assert.deepEqual(records.map((r) => r.model), ['m1', 'm2']);
});

test('rule 9: a first line that is not a session_meta with a valid id is skipped, and so is a file too deep', async () => {
  const files = await codex.discover(codex.root(await home({
    'ok.jsonl': meta('ok', '/r'),
    'turn.jsonl': line(T4, 'turn_context', { id: 'x', model: 'm', cwd: '/r' }),
    'noid.jsonl': line(T4, 'session_meta', { cwd: '/r' }),
    'bad-id.jsonl': meta('a/b', '/r'),
    'x/deep.jsonl': meta('deep', '/r'),
  }))!);
  assert.deepEqual(files.map((f) => basename(f.path)), ['ok.jsonl']);
});

test('--since: a file last written before the window is skipped and a fresh file is kept', async () => {
  const x = tok(10, 0, 5);
  const y = tok(20, 0, 8);
  const body = (id: string, t: Tok) => rollout(id, usage('2026-08-03T10:00:04.000Z', t, t));
  const h = await home({ 'old.jsonl': body('old', x), 'new.jsonl': body('new', y) });
  await utimes(sessionPath(h, 'old.jsonl'), new Date('2026-07-01T12:00:00'), new Date('2026-07-01T12:00:00'));
  await utimes(sessionPath(h, 'new.jsonl'), new Date('2026-08-03T12:00:00'), new Date('2026-08-03T12:00:00'));
  const since = new Date('2026-08-02T00:00:00');
  const kept = await analyseSource(codex, h, { since, save: false, now: NOW });
  if (!kept.ok) throw new Error('expected the fresh file to be kept');
  assert.deepEqual(Object.keys(kept.result.signals.sessionCalls), ['new']);
  await utimes(sessionPath(h, 'new.jsonl'), new Date('2026-07-01T12:00:00'), new Date('2026-07-01T12:00:00'));
  const outcome = await analyseSource(codex, h, { since, save: false, now: NOW });
  assert.deepEqual(outcome, { ok: false, reason: 'empty-window', cutoff: '2026-08-02' });
});

test('discover: a rollout older than the minimum mtime is never opened and not returned', async () => {
  const h = await home({ 'old.jsonl.zst': meta('old', '/r'), 'new.jsonl.zst': meta('new', '/r') });
  await utimes(sessionPath(h, 'old.jsonl.zst'), new Date('2026-07-01T12:00:00'), new Date('2026-07-01T12:00:00'));
  await utimes(sessionPath(h, 'new.jsonl.zst'), new Date('2026-08-03T12:00:00'), new Date('2026-08-03T12:00:00'));
  let opened = 0;
  const z = {
    createZstdDecompress: () => {
      opened++;
      return new PassThrough() as unknown as zlib.ZstdDecompress;
    },
  };
  const minMtime = new Date('2026-08-02T00:00:00').getTime();
  const kept = await discoverWith(codex.root(h)!, z, minMtime);
  assert.deepEqual(kept.map((f) => basename(f.path)), ['new.jsonl.zst']);
  assert.equal(opened, 1, 'only the fresh rollout is decompressed');
  opened = 0;
  const all = await discoverWith(codex.root(h)!, z);
  assert.deepEqual(all.map((f) => basename(f.path)).sort(), ['new.jsonl.zst', 'old.jsonl.zst']);
  assert.equal(opened, 2, 'without a minimum mtime every rollout is read');
});

test('analyseSource passes the start of the cutoff local day to discover only on a --since run', async () => {
  const t = tok(10, 0, 5);
  const h = await home({ 'a.jsonl': rollout('a', usage('2026-08-03T10:00:04.000Z', t, t)) });
  const seen: Array<number | undefined> = [];
  const spy = { ...codex, discover: (root: string, minMtime?: number) => (seen.push(minMtime), codex.discover(root, minMtime)) };
  await analyseSource(spy, h, { since: null, save: false, now: NOW });
  await analyseSource(spy, h, { since: new Date('2026-08-02T15:30:00'), save: false, now: NOW });
  assert.deepEqual(seen, [undefined, new Date('2026-08-02T00:00:00').getTime()]);
});

test('--since: a Codex home whose rollouts are all older than the window is empty-window, not not-installed', async () => {
  const h = await home({ 'old.jsonl': rollout('old') });
  await utimes(sessionPath(h, 'old.jsonl'), new Date('2026-07-01T12:00:00'), new Date('2026-07-01T12:00:00'));
  const outcome = await analyseSource(codex, h, { since: new Date('2026-08-02T00:00:00'), save: false, now: NOW });
  assert.deepEqual(outcome, { ok: false, reason: 'empty-window', cutoff: '2026-08-02' });
  const empty = await home({});
  await mkdir(join(empty, '.codex', 'sessions'), { recursive: true });
  const none = await analyseSource(codex, empty, { since: new Date('2026-08-02T00:00:00'), save: false, now: NOW });
  assert.deepEqual(none, { ok: false, reason: 'not-installed' });
});

test('projectKey: an empty cut or a bare worktree folder folds to the part before it', () => {
  assert.equal(projectKey('/.worktrees/w'), '(unknown)');
  assert.equal(projectKey('/.claude/worktrees/w'), '(unknown)');
  assert.equal(projectKey('/r/.worktrees'), '/r');
  assert.equal(projectKey('/r/.claude/worktrees'), '/r');
  assert.equal(projectKey('/r\\.worktrees\\w'), '/r');
  assert.equal(projectKey('/r\\.claude\\worktrees\\w'), '/r');
});

test('rule 8: a thread id with a slash is not accepted', async () => {
  const h = await home({ 'a.jsonl': meta('../x', '/r') });
  assert.deepEqual(await codex.discover(codex.root(h)!), []);
});

test('a home with no subagent thread still prints the subagent lines at 0% today', async () => {
  const fixtureFile = (day: string, name: string) => readFile(join(fixtureHome, '.codex', 'sessions', '2026', '08', day, name), 'utf8');
  const h = await home({
    'rollout-a.jsonl': await fixtureFile('01', 'rollout-a.jsonl'),
    'rollout-b.jsonl': await fixtureFile('02', 'rollout-b.jsonl'),
  });
  const outcome = await analyseSource(codex, h, { since: null, save: false, now: NOW });
  if (!outcome.ok) throw new Error('expected the codex home to succeed');
  const card = renderTerminal(outcome.result);
  assert.match(card, /0%\s+of your calls were subagents/);
  assert.match(card, /0%\s+…but they wrote only that share of the words/);
});

const file = (path: string): TranscriptFile => ({ path, size: 0, mtime: 0, project: 'p', fromSubagentDir: false });

test('prototype names as a thread id and as tool names are counted as own keys', async () => {
  const t = tok(10, 0, 5);
  const call = (name: string, id: string) => line(T4, 'response_item', { type: 'function_call', name, call_id: id });
  const { signals } = await run({
    'a.jsonl': [meta('constructor', '/r'), turn('m'), usage(T4, t, t), call('toString', 'c1'), call('__proto__', 'c2')].join('\n'),
  });
  assert.deepEqual(Object.entries(signals.sessionCalls), [['constructor', 1]]);
  assert.ok(Object.hasOwn(signals.toolCounts, 'toString'));
  assert.ok(Object.hasOwn(signals.toolCounts, '__proto__'));
  assert.deepEqual(Object.entries(signals.toolCounts).sort(), [['__proto__', 1], ['toString', 1]]);
});

test('dedupe: two equal events before turn_context give 1 record', async () => {
  const t = tok(10, 0, 5);
  const { records, signals } = await run({ 'a.jsonl': [meta('a', '/r'), last(T4, t), last(T4, t), turn('m', T5)].join('\n') });
  assert.equal(records.length, 1);
  assert.deepEqual(signals.sessionCalls, { a: 1 });
});

test('rule 3: a last-only event moves the running total for the next total-only event', async () => {
  const { records } = await run({
    'a.jsonl': rollout(
      'a',
      usage(T4, tok(10, 0, 10), tok(10, 0, 10)),
      last(T5, tok(0, 0, 5)),
      usage('2026-08-01T10:00:06.000Z', tok(20, 0, 20)),
    ),
  });
  assert.deepEqual(records.map((r) => r.output), [10, 5, 5]);
});

test('dedupe: an event flushed from a waiting list is keyed against a copy in another file', async () => {
  const t = tok(10, 0, 5);
  const event = usage(T4, t, t);
  const { records } = await run({
    'a.jsonl': [meta('a', '/r'), event, turn('m', T5)].join('\n'),
    'b.jsonl': rollout('b', event),
  });
  assert.equal(records.length, 1);
});

test('rule 8: the first valid session_meta id of a file is its thread id', async () => {
  const t = tok(10, 0, 5);
  const h = await home({
    'slash.jsonl': [meta('a/b', '/r'), meta('ok', '/r'), turn('m'), usage(T4, t, t)].join('\n'),
    'two.jsonl': [meta('first', '/r'), meta('second', '/r'), turn('m'), usage(T5, t, t)].join('\n'),
  });
  const dir = join(h, '.codex', 'sessions', '2026', '08', '01');
  const slash = await parseAllWith([file(join(dir, 'slash.jsonl'))], zlib);
  assert.deepEqual(slash.signals.sessionCalls, { ok: 1 });
  const two = await parseAllWith([file(join(dir, 'two.jsonl'))], zlib);
  assert.deepEqual(two.signals.sessionCalls, { first: 1 });
});

test('dedupe: two human turns with one timestamp and different text count twice', async () => {
  const msg = (message: string) => line(T4, 'event_msg', { type: 'user_message', message });
  const { signals } = await run({ 'a.jsonl': [meta('a', '/r'), msg('one'), msg('two')].join('\n') });
  assert.equal(signals.userMessages, 2);
});

test('discover: at most 32 compressed files are open at once', async () => {
  const files: Record<string, string> = {};
  for (let n = 0; n < 100; n++) files[`f${n}.jsonl.zst`] = meta(`t${n}`, '/r');
  const h = await home(files);
  let live = 0;
  let max = 0;
  const z = {
    createZstdDecompress: () => {
      live++;
      max = Math.max(max, live);
      const stream = new PassThrough();
      stream.on('close', () => live--);
      return stream as unknown as zlib.ZstdDecompress;
    },
  };
  const found = await discoverWith(codex.root(h)!, z);
  assert.equal(found.length, 100);
  assert.ok(max <= 32, `max live streams ${max}`);
});

test('discover: only the first frame of a .zst is read', { skip: !hasZstd }, async () => {
  const h = await home({ 'a.jsonl.zst': Buffer.concat([zst(meta('z', '/r') + '\n'), Buffer.from('garbage bytes that are not a frame')]) });
  const found = await codex.discover(codex.root(h)!);
  assert.equal(found.length, 1);
});

test('readLines destroys its streams when the caller stops early', async () => {
  const h = await home({ 'a.jsonl.zst': 'one\ntwo\nthree\n' });
  let made: PassThrough | undefined;
  const z = {
    createZstdDecompress: () => {
      made = new PassThrough();
      return made as unknown as zlib.ZstdDecompress;
    },
  };
  for await (const l of readLines(sessionPath(h, 'a.jsonl.zst'), z)) {
    assert.equal(l, 'one');
    break;
  }
  assert.ok(made?.destroyed);
});

test('a truncated .zst keeps the records read before the cut', { skip: !hasZstd }, async () => {
  const events = Array.from({ length: 3000 }, (_, n) => {
    const t = tok(10 + n, 0, 5 + n);
    return usage(`2026-08-01T11:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.${String(n).padStart(3, '0')}Z`, t, t);
  });
  const whole = zst(rollout('z', ...events));
  const { records } = await run({ 'a.jsonl.zst': whole.subarray(0, Math.floor(whole.length / 2)) });
  assert.ok(records.length > 0 && records.length < 3000, `records ${records.length}`);
});
