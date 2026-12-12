import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAll } from '../src/sources/claude-code/parse.js';
import type { TranscriptFile } from '../src/types.js';

function line(obj: unknown): string {
  return JSON.stringify(obj) + '\n';
}

function assistant(id: string, over: Record<string, unknown> = {}): string {
  return line({
    type: 'assistant',
    timestamp: '2026-08-01T10:00:00.000Z',
    isSidechain: false,
    message: {
      id,
      model: 'claude-opus-5',
      usage: {
        input_tokens: 1,
        output_tokens: 100,
        cache_creation_input_tokens: 10,
        cache_read_input_tokens: 1000,
      },
    },
    ...over,
  });
}

async function fixtureFile(contents: string): Promise<TranscriptFile[]> {
  const dir = await mkdtemp(join(tmpdir(), 'aw-'));
  const path = join(dir, 'sess.jsonl');
  await writeFile(path, contents);
  return [{ path, size: 100, mtime: Date.now(), project: 'alpha', fromSubagentDir: false }];
}

test('extracts one record per assistant usage line', async () => {
  const { records } = await parseAll(await fixtureFile(assistant('m1') + assistant('m2')));
  assert.equal(records.length, 2);
  assert.equal(records[0]!.output, 100);
  assert.equal(records[0]!.cacheRead, 1000);
});

test('deduplicates repeated message.id — one response can span several lines', async () => {
  const { records } = await parseAll(await fixtureFile(assistant('m1') + assistant('m1')));
  assert.equal(records.length, 1);
});

test('a dropped message does not claim its id from a later real line', async () => {
  const dropped = line({ type: 'assistant', timestamp: '2026-08-01T10:00:00.000Z', message: { id: 'm1', model: '<synthetic>', usage: { output_tokens: 0 } } });
  const { records, signals } = await parseAll(await fixtureFile(dropped + assistant('m1')));
  assert.equal(records.length, 1);
  assert.equal(signals.sessionCalls['sess'], 1);
});

test('skips synthetic model entries', async () => {
  const contents =
    assistant('m1') +
    line({ type: 'assistant', timestamp: '2026-08-01T10:00:00.000Z', message: { id: 'm2', model: '<synthetic>', usage: { output_tokens: 0 } } });
  const { records } = await parseAll(await fixtureFile(contents));
  assert.equal(records.length, 1);
});

test('ignores user lines and malformed JSON', async () => {
  const contents = assistant('m1') + line({ type: 'user', message: {} }) + '{not json\n';
  const { records } = await parseAll(await fixtureFile(contents));
  assert.equal(records.length, 1);
});

test('skips a transcript that cannot be opened and keeps the records of every other file', async () => {
  const [good] = await fixtureFile(assistant('m1') + line({ type: 'user', uuid: 'u1', message: { content: 'hi' } }));
  const missing: TranscriptFile = { ...good!, path: join(tmpdir(), 'aw-missing-' + Date.now(), 'gone.jsonl') };
  const { records, signals } = await parseAll([missing, good!]);
  assert.deepEqual(records.map((r) => r.id), ['m1']);
  assert.equal(signals.userMessages, 1);
});

test('still rejects when every transcript fails, so the source reports failed and not an empty install', async () => {
  const gone = (name: string): TranscriptFile => ({
    path: join(tmpdir(), 'aw-missing-' + Date.now(), name), size: 100, mtime: Date.now(), project: 'alpha', fromSubagentDir: false,
  });
  await assert.rejects(parseAll([gone('a.jsonl'), gone('b.jsonl')]), { code: 'ENOENT' });
});
test('rejects only when every transcript fails: one readable transcript with no usage record resolves empty', async () => {
  const [good] = await fixtureFile(line({ type: 'user', uuid: 'u1', message: { content: 'hi' } }));
  const missing: TranscriptFile = { ...good!, path: join(tmpdir(), 'aw-missing-' + Date.now(), 'gone.jsonl') };
  const { records } = await parseAll([missing, good!]);
  assert.equal(records.length, 0);
  await assert.rejects(parseAll([missing]), { code: 'ENOENT' });
});

test('resolves empty for an empty file list, so a --since that skips every file is not a failure', async () => {
  const { records } = await parseAll([]);
  assert.equal(records.length, 0);
});

test('marks a record as subagent from the file path OR the isSidechain flag', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-'));
  const a = join(dir, 'a.jsonl');
  const b = join(dir, 'b.jsonl');
  await writeFile(a, assistant('m1'));
  await writeFile(b, assistant('m2', { isSidechain: true }));
  const { records } = await parseAll([
    { path: a, size: 100, mtime: Date.now(), project: 'alpha', fromSubagentDir: true },
    { path: b, size: 100, mtime: Date.now(), project: 'alpha', fromSubagentDir: false },
  ]);
  assert.equal(records.filter((r) => r.isSubagent).length, 2);
});

test('captures the attributed skill when present', async () => {
  const { records } = await parseAll(await fixtureFile(assistant('m1', { attributionSkill: 'superpowers:brainstorming' })));
  assert.equal(records[0]!.skill, 'superpowers:brainstorming');
});
