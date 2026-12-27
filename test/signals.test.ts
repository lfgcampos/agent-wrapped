import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAll } from '../src/sources/claude-code/parse.js';
import { claudeCode } from '../src/sources/claude-code/index.js';
import type { TranscriptFile } from '../src/types.js';

async function file(contents: string): Promise<TranscriptFile[]> {
  const dir = await mkdtemp(join(tmpdir(), 'aw-'));
  const path = join(dir, 'sess-abc.jsonl');
  await writeFile(path, contents);
  return [{ path, size: 100, mtime: Date.now(), project: 'a', fromSubagentDir: false }];
}

// A tool is a bare name, or a name with the block id real transcripts carry.
const withTools = (id: string, tools: (string | { id?: string; name: string })[]) =>
  JSON.stringify({
    type: 'assistant', timestamp: '2026-08-01T10:00:00.000Z',
    message: {
      id, model: 'claude-opus-5',
      usage: { output_tokens: 10, cache_read_input_tokens: 100 },
      content: tools.map((t) => ({ type: 'tool_use', ...(typeof t === 'string' ? { name: t } : t) })),
    },
  }) + '\n';

const humanLine = (text: string, uuid?: string) =>
  JSON.stringify({ type: 'user', ...(uuid ? { uuid } : {}), message: { content: text } }) + '\n';

async function twoFiles(a: string, b: string): Promise<TranscriptFile[]> {
  return [...(await file(a)), ...(await file(b))];
}

// Real shape: an ASSISTANT line flagged isApiErrorMessage, content as text blocks.
const limitLine = (ts: string, resets: string, kind = 'session') =>
  JSON.stringify({
    type: 'assistant', timestamp: ts, isApiErrorMessage: true,
    message: { content: [{ type: 'text', text: `You've hit your ${kind} limit · resets ${resets} (America/Sao_Paulo)` }] },
  }) + '\n';

test('counts tool calls by name', async () => {
  const { signals } = await parseAll(await file(withTools('m1', ['Bash', 'Bash', 'Edit'])));
  assert.equal(signals.toolCounts['Bash'], 2);
  assert.equal(signals.toolCounts['Edit'], 1);
});

test('collapses every MCP tool into one bucket', async () => {
  const { signals } = await parseAll(await file(withTools('m1', ['mcp__github__get_issue', 'mcp__slack__post'])));
  assert.equal(signals.toolCounts['MCP tool'], 2);
  assert.equal(signals.toolCounts['mcp__github__get_issue'], undefined);
});

test('counts a tool_use block once when its line is duplicated', async () => {
  const line = withTools('m1', [{ id: 'toolu_1', name: 'Bash' }, { id: 'toolu_2', name: 'Edit' }]);
  const { signals } = await parseAll(await file(line + line));
  assert.equal(signals.toolCounts['Bash'], 1);
  assert.equal(signals.toolCounts['Edit'], 1);
});

test('counts a tool_use block once when a resumed session duplicates the transcript', async () => {
  const line = withTools('m1', [{ id: 'toolu_1', name: 'Bash' }]);
  const { signals } = await parseAll(await twoFiles(line, line));
  assert.equal(signals.toolCounts['Bash'], 1);
});

test('still counts tool_use blocks that carry no id', async () => {
  const line = withTools('m1', [{ name: 'Bash' }]);
  const { signals } = await parseAll(await file(line + line));
  assert.equal(signals.toolCounts['Bash'], 2);
});

test('counts human turns but not tool results fed back as user lines', async () => {
  const contents =
    withTools('m1', ['Bash']) +
    JSON.stringify({ type: 'user', message: { content: 'hi' } }) + '\n' +
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'output' }] } }) + '\n' +
    JSON.stringify({ type: 'user', isMeta: true, message: { content: [{ type: 'text', text: 'system note' }] } }) + '\n';
  const { signals } = await parseAll(await file(contents));
  assert.equal(signals.userMessages, 1, 'only the typed message counts');
});

test('counts a human turn written with spaces after the colons', async () => {
  const spaced = '{"type": "user", "message": {"content": "hi"}}\n';
  const { signals } = await parseAll(await file(spaced));
  assert.equal(signals.userMessages, 1, 'the pre-filter must not skip spaced JSON');
});

test('counts a human turn once when its uuid repeats', async () => {
  const line = humanLine('hi', 'u-1');
  const { signals } = await parseAll(await twoFiles(line + line, line));
  assert.equal(signals.userMessages, 1);
});

test('counts human turns with different uuids separately', async () => {
  const { signals } = await parseAll(await file(humanLine('hi', 'u-1') + humanLine('hi', 'u-2')));
  assert.equal(signals.userMessages, 2);
});

test('still counts human turns that carry no uuid', async () => {
  const line = humanLine('hi');
  const { signals } = await parseAll(await file(line + line));
  assert.equal(signals.userMessages, 2);
});

test('does not count a prompt in a subagent transcript as a human turn', async () => {
  const [transcript] = await file(humanLine('explore the repo'));
  const { signals } = await parseAll([{ ...transcript!, fromSubagentDir: true }]);
  assert.equal(signals.userMessages, 0);
});

test('does not count a sidechain user line in a main transcript as a human turn', async () => {
  const line = JSON.stringify({ type: 'user', isSidechain: true, message: { content: 'explore the repo' } }) + '\n';
  const { signals } = await parseAll(await file(line));
  assert.equal(signals.userMessages, 0);
});

test('counts a user line with isSidechain false or absent as a human turn', async () => {
  const flagged = JSON.stringify({ type: 'user', isSidechain: false, message: { content: 'hi' } }) + '\n';
  const { signals } = await parseAll(await file(flagged + humanLine('hi')));
  assert.equal(signals.userMessages, 2);
});

test('a skipped sidechain line does not claim its uuid from a later human turn', async () => {
  const sidechain = JSON.stringify({ type: 'user', isSidechain: true, uuid: 'u-1', message: { content: 'hi' } }) + '\n';
  const { signals } = await parseAll(await file(sidechain + humanLine('hi', 'u-1')));
  assert.equal(signals.userMessages, 1);
});

test('deduplicates retried limit messages into one event', async () => {
  const contents =
    limitLine('2026-07-28T10:00:00.000Z', '1:30pm') +
    limitLine('2026-07-28T10:05:00.000Z', '1:30pm') +
    limitLine('2026-07-28T10:09:00.000Z', '1:30pm');
  const { signals } = await parseAll(await file(contents));
  assert.equal(signals.limitEvents.length, 1, 'three retries of the same wall are one event');
  assert.equal(signals.limitEvents[0]!.kind, 'session');
});

test('treats limit kinds that differ only in case as one event', async () => {
  const contents =
    limitLine('2026-07-28T10:00:00.000Z', '1:30pm', 'session') +
    limitLine('2026-07-28T10:05:00.000Z', '1:30pm', 'Session');
  const { signals } = await parseAll(await file(contents));
  assert.equal(signals.limitEvents.length, 1, "'session' and 'Session' are the same wall");
  assert.equal(signals.limitEvents[0]!.kind, 'session');
});

test('separate walls on separate days are separate events', async () => {
  const contents = limitLine('2026-07-28T10:00:00.000Z', '1:30pm') + limitLine('2026-08-07T20:00:00.000Z', '7:40pm');
  const { signals } = await parseAll(await file(contents));
  assert.equal(signals.limitEvents.length, 2);
});

test('counts server overloads separately from limits', async () => {
  const contents =
    JSON.stringify({ type: 'assistant', isApiErrorMessage: true, timestamp: '2026-08-05T10:00:00.000Z', message: { content: [{ type: 'text', text: 'API Error: 529 Overloaded. This is a server-side issue' }] } }) + '\n';
  const { signals } = await parseAll(await file(contents));
  assert.equal(signals.overloads, 1);
  assert.equal(signals.limitEvents.length, 0);
});

const overloadLine = (uuid?: string) =>
  JSON.stringify({ type: 'assistant', ...(uuid ? { uuid } : {}), isApiErrorMessage: true, timestamp: '2026-08-05T10:00:00.000Z', message: { content: [{ type: 'text', text: 'API Error: 529 Overloaded. This is a server-side issue' }] } }) + '\n';

test('counts an overload line once when one file repeats its uuid', async () => {
  const { signals } = await parseAll(await file(overloadLine('o1') + overloadLine('o1')));
  assert.equal(signals.overloads, 1);
});

test('counts an overload line once when two files hold its uuid', async () => {
  const { signals } = await parseAll([...(await file(overloadLine('o1'))), ...(await file(overloadLine('o1')))]);
  assert.equal(signals.overloads, 1);
});

test('counts overload lines with different uuids separately', async () => {
  const { signals } = await parseAll(await file(overloadLine('o1') + overloadLine('o2')));
  assert.equal(signals.overloads, 2);
});

test('counts overload lines without a uuid separately', async () => {
  const { signals } = await parseAll(await file(overloadLine() + overloadLine()));
  assert.equal(signals.overloads, 2);
});

test('tracks calls per session', async () => {
  const { signals } = await parseAll(await file(withTools('m1', []) + withTools('m2', [])));
  assert.equal(signals.sessionCalls['sess-abc'], 2);
});

test('counts a message id once when two lines share it', async () => {
  const { signals } = await parseAll(await file(withTools('m1', []) + withTools('m1', [])));
  assert.equal(signals.sessionCalls['sess-abc'], 1);
});

// A usage message with no real model never becomes a record.
const droppedLine = (id: string, model?: string) =>
  JSON.stringify({
    type: 'assistant', timestamp: '2026-08-01T10:00:00.000Z',
    message: { id, model, usage: { output_tokens: 0 } },
  }) + '\n';

test('a transcript whose usage messages are all dropped adds no key to sessionCalls', async () => {
  for (const model of ['<synthetic>', undefined]) {
    const { signals } = await parseAll(await file(droppedLine('m1', model)));
    assert.deepEqual(signals.sessionCalls, {}, `model ${model}`);
  }
});

test('a dropped message does not add to the calls of its session', async () => {
  const contents = withTools('m1', []) + droppedLine('m2', '<synthetic>') + withTools('m3', []);
  const { signals } = await parseAll(await file(contents));
  assert.equal(signals.sessionCalls['sess-abc'], 2);
});

// Names an Object.prototype member already holds. On a plain object `constructor`
// and `toString` start from a function, and an assignment to `__proto__` is lost.
const PROTOTYPE_NAMES = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];

test('counts tool names that match Object.prototype members like any other name', async () => {
  const { signals } = await parseAll(await file(withTools('m1', [...PROTOTYPE_NAMES, ...PROTOTYPE_NAMES, 'Bash'])));
  for (const name of PROTOTYPE_NAMES) {
    assert.ok(Object.hasOwn(signals.toolCounts, name), `${name} is an own key`);
    assert.equal(signals.toolCounts[name], 2, name);
  }
  assert.equal(signals.toolCounts['Bash'], 1);
  assert.equal(Object.getPrototypeOf(signals.toolCounts), Object.prototype);
});

test('counts session ids that match Object.prototype members like any other id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-'));
  const files: TranscriptFile[] = [];
  for (const id of PROTOTYPE_NAMES) {
    const path = join(dir, `${id}.jsonl`);
    await writeFile(path, withTools(`${id}-1`, []) + withTools(`${id}-2`, []) + withTools(`${id}-3`, []));
    files.push({ path, size: 100, mtime: Date.now(), project: 'a', fromSubagentDir: false });
  }
  const { signals } = await parseAll(files);
  for (const id of PROTOTYPE_NAMES) {
    assert.ok(Object.hasOwn(signals.sessionCalls, id), `${id} is an own key`);
    assert.equal(signals.sessionCalls[id], 3, id);
  }
  assert.equal(Object.keys(signals.sessionCalls).length, PROTOTYPE_NAMES.length);
});

test('a subagent transcript counts toward its parent session, not a session of its own', async () => {
  const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const root = claudeCode.root(join(repo, 'test', 'fixtures', 'claude-code'))!;
  const { signals } = await parseAll(await claudeCode.discover(root));
  const keys = Object.keys(signals.sessionCalls);
  assert.ok(keys.every((key) => !key.startsWith('agent-')), `no key from a subagent file name: ${keys.join(', ')}`);
  assert.deepEqual(keys.sort(), ['s1', 's2']);
});

test('a workflow transcript nested deeper under subagents/ also counts toward its parent session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-'));
  const wf = join(root, '-Users-me-alpha', 'sessA', 'subagents', 'workflows', 'wf_1');
  await mkdir(wf, { recursive: true });
  await writeFile(join(root, '-Users-me-alpha', 'sessA.jsonl'), withTools('n1', []));
  await writeFile(join(wf, 'agent-x.jsonl'), withTools('n2', []));
  await writeFile(join(wf, 'journal.jsonl'), withTools('n3', []));
  const { signals } = await parseAll(await claudeCode.discover(root));
  assert.deepEqual(signals.sessionCalls, { sessA: 3 });
});
