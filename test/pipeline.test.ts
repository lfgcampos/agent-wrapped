import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, readFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { analyseSource } from '../src/pipeline.js';
import { renderJson } from '../src/run.js';
import { claudeCode } from '../src/sources/claude-code/index.js';
import { codex } from '../src/sources/codex/index.js';
import { localDay } from '../src/stats.js';
import { renderTerminal } from '../src/render-terminal.js';
import type { Source } from '../src/sources/types.js';
import type { TranscriptFile } from '../src/types.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixtureHome = join(repo, 'test', 'fixtures', 'claude-code');
const NOW = new Date('2026-08-04T12:00:00.000');

/** One transcript file that exists but holds no usable usage record. */
async function noRecordsFixture(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'aw-no-records-'));
  const project = join(home, '.claude', 'projects', '-Users-me-p');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 's.jsonl'), '{"type":"user","message":{}}\n');
  return home;
}

/**
 * Replaces the global `Date` constructor for the duration of `fn` so that each
 * successive *no-argument* `new Date()` call returns the next instant from
 * `instants` (the last one repeats once exhausted), while `new Date(arg)` —
 * used everywhere to parse an ISO string or a timestamp — is untouched.
 *
 * This is how the clock-unification bug is pinned deterministically: rather
 * than racing a real timer against a real await (flaky, and only reproduces
 * the bug if the timing happens to straddle a real midnight), this forces the
 * *n*-th bare `new Date()` call anywhere in the pipeline to return a chosen
 * instant, so two separate "default to now" reads can be made to land on
 * different days on every run, not just the unlucky one.
 */
async function withMockedClock<T>(instants: number[], fn: () => Promise<T>): Promise<T> {
  const RealDate = globalThis.Date;
  let calls = 0;
  function FakeDate(...args: unknown[]): Date {
    if (args.length === 0) {
      return new RealDate(instants[Math.min(calls++, instants.length - 1)]!);
    }
    return new (RealDate as unknown as new (...a: unknown[]) => Date)(...args);
  }
  // Static methods (Date.now, Date.parse, Date.UTC — computeStats and rhythm
  // use Date.parse) live on the real constructor; fall back to it for anything
  // this stand-in does not define itself.
  Object.setPrototypeOf(FakeDate, RealDate);
  FakeDate.prototype = RealDate.prototype;
  (globalThis as unknown as { Date: unknown }).Date = FakeDate;
  try {
    return await fn();
  } finally {
    (globalThis as unknown as { Date: unknown }).Date = RealDate;
  }
}

test('analysing a source produces stats, rhythm and disk together', async () => {
  const outcome = await analyseSource(claudeCode, fixtureHome, { since: null, save: false, now: NOW });
  if (!outcome.ok) throw new Error('expected a successful outcome');
  const r = outcome.result;
  assert.equal(r.id, 'claude-code');
  assert.equal(r.label, 'Claude Code');
  assert.equal(r.stats.calls, 6);
  assert.ok(r.disk && r.disk.bytesOnDisk > 0, 'disk figures come from the discovered files');
  assert.ok(r.pruning, 'Claude Code supplies pruning advice');
});

test('a source that is not installed yields nothing rather than an empty card', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'aw-none-'));
  const outcome = await analyseSource(claudeCode, empty, { since: null, save: false, now: NOW });
  if (outcome.ok) throw new Error('expected a failure outcome');
  assert.equal(outcome.reason, 'not-installed');
});

test('a window with no activity in it reports the cutoff, not "not found"', async () => {
  // A bare null could not distinguish this from "not installed" — and forty
  // transcripts sitting on disk outside the window is not the same fact as
  // no transcripts existing at all.
  const since = new Date('2026-09-01T00:00:00.000');
  const outcome = await analyseSource(claudeCode, fixtureHome, { since, save: false, now: NOW });
  if (outcome.ok) throw new Error('expected a failure outcome');
  assert.equal(outcome.reason, 'empty-window');
  if (outcome.reason !== 'empty-window') throw new Error('unreachable');
  assert.equal(outcome.cutoff, localDay(since.toISOString()));
});

test('--since gives no retention advice, because its day and disk figures come from the window', async () => {
  // The long fixture spans 2026-07-05 to 2026-07-31 and its settings.json has no
  // cleanupPeriodDays, so a full run is at risk. The same span inside a window
  // must still give no advice, and its card must carry no retention warning.
  const longHome = join(repo, 'test', 'fixtures', 'claude-code-long');
  const now = new Date('2026-08-01T12:00:00.000');
  const full = await analyseSource(claudeCode, longHome, { since: null, save: false, now });
  if (!full.ok) throw new Error('expected a successful outcome');
  assert.ok(full.result.stats.elapsedDays >= 25, 'the fixture spans enough days to be at risk');
  assert.equal(full.result.pruning?.cause, 'unset', 'a full run warns about retention');

  const since = new Date('2026-07-01T00:00:00.000');
  const windowed = await analyseSource(claudeCode, longHome, { since, save: false, now });
  if (!windowed.ok) throw new Error('expected a successful outcome');
  assert.equal(windowed.result.stats.calls, full.result.stats.calls, 'the window keeps every record');
  assert.equal(windowed.result.pruning, null);
  assert.doesNotMatch(renderTerminal(windowed.result), /days of history|cleanupPeriodDays/);
});

test('--since opens a file last written earlier on the cutoff day, and skips one written before that day', async () => {
  // The record filter keeps the whole cutoff local day, so the file pre-filter
  // must use the start of that day too. Otherwise a window such as 30d, whose
  // since carries the time of day the command runs, drops a file written that
  // morning before it is opened, and the day's figures depend on the clock.
  const home = await mkdtemp(join(tmpdir(), 'aw-since-day-'));
  const project = join(home, '.claude', 'projects', '-Users-me-p');
  await mkdir(project, { recursive: true });
  const line = (id: string, ts: string) => JSON.stringify({
    type: 'assistant', timestamp: ts, requestId: `r-${id}`,
    message: { id, model: 'claude-sonnet-4-5-20250929', usage: { input_tokens: 1, output_tokens: 1 }, content: [] },
  }) + '\n';
  const sameDay = join(project, 'same-day.jsonl');
  const dayBefore = join(project, 'day-before.jsonl');
  await writeFile(sameDay, line('m-same', new Date('2026-08-04T08:00:00.000').toISOString()));
  await writeFile(dayBefore, line('m-before', new Date('2026-08-03T22:00:00.000').toISOString()));
  const sameDayMtime = new Date('2026-08-04T09:00:00.000');
  const dayBeforeMtime = new Date('2026-08-03T23:00:00.000');
  await utimes(sameDay, sameDayMtime, sameDayMtime);
  await utimes(dayBefore, dayBeforeMtime, dayBeforeMtime);

  const opened: string[] = [];
  const spy: Source = {
    ...claudeCode,
    async parse(files: TranscriptFile[], cutoff?: string) {
      opened.push(...files.map((f) => f.path));
      return claudeCode.parse(files, cutoff);
    },
  };
  const since = new Date('2026-08-04T12:00:00.000');
  const outcome = await analyseSource(spy, home, { since, save: false, now: NOW });
  if (!outcome.ok) throw new Error(`expected a successful outcome, got reason: ${outcome.reason}`);
  assert.deepEqual(opened, [sameDay], 'only the file written on the cutoff day is opened');
  assert.equal(outcome.result.stats.calls, 1);
});

test('--since reports no disk figures, and --json prints disk as null', async () => {
  // The pre-filter keeps whole files that still hold records from before the
  // window, so their size over the window's active days is no rate at all.
  const since = new Date('2026-07-01T00:00:00.000');
  const windowed = await analyseSource(claudeCode, fixtureHome, { since, save: false, now: NOW });
  if (!windowed.ok) throw new Error(`expected a successful outcome, got reason: ${windowed.reason}`);
  assert.equal(windowed.result.disk, null);
  assert.equal(windowed.result.pruning, null, 'retention advice needs a disk rate');
  const json = JSON.parse(renderJson([claudeCode], [windowed])).sources['claude-code'];
  assert.equal(json.disk, null);

  const full = await analyseSource(claudeCode, fixtureHome, { since: null, save: false, now: NOW });
  if (!full.ok) throw new Error(`expected a successful outcome, got reason: ${full.reason}`);
  assert.ok(full.result.disk && full.result.disk.bytesPerDay > 0, 'a full run keeps its disk figures');
  assert.ok(full.result.pruning, 'a full run keeps its retention advice');
});

test('--since on the first day a Date can hold keeps every file', async () => {
  // West of UTC, local midnight of that day is before the earliest valid Date,
  // so the start of the cutoff day is NaN. The pre-filter must not drop every file.
  const savedTz = process.env.TZ;
  process.env.TZ = 'Pacific/Pago_Pago';
  try {
    const since = new Date(-8.64e15);
    const outcome = await analyseSource(claudeCode, fixtureHome, { since, save: false, now: NOW });
    if (!outcome.ok) throw new Error(`expected a successful outcome, got reason: ${outcome.reason}`);
    assert.equal(outcome.result.stats.calls, 6);
  } finally {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  }
});

/** The fixture's records, with one usage-limit event on each side of 2020-01-01. */
const limitSource: Source = {
  ...claudeCode,
  async parse(files: TranscriptFile[], cutoff?: string) {
    const parsed = await claudeCode.parse(files, cutoff);
    parsed.signals.limitEvents = [
      { day: '2019-12-31', kind: 'session', resets: '5pm' },
      { day: '2020-01-01', kind: 'session', resets: '5pm' },
    ];
    return parsed;
  },
};

test('--since drops usage-limit events from before the cutoff day', async () => {
  // A transcript last written inside the window still holds older lines, so
  // its limit events need the same cutoff day as its usage records.
  const since = new Date('2020-01-01T12:00:00.000');
  const outcome = await analyseSource(limitSource, fixtureHome, { since, save: false, now: NOW });
  if (!outcome.ok) throw new Error(`expected a successful outcome, got reason: ${outcome.reason}`);
  assert.deepEqual(outcome.result.signals.limitEvents.map((e) => e.day), ['2020-01-01']);
});

test('without --since every usage-limit event is kept', async () => {
  const outcome = await analyseSource(limitSource, fixtureHome, { since: null, save: false, now: NOW });
  if (!outcome.ok) throw new Error(`expected a successful outcome, got reason: ${outcome.reason}`);
  assert.deepEqual(outcome.result.signals.limitEvents.map((e) => e.day), ['2019-12-31', '2020-01-01']);
});

test('files that hold no usable records report no-records with the file count', async () => {
  const home = await noRecordsFixture();
  const outcome = await analyseSource(claudeCode, home, { since: null, save: false, now: NOW });
  if (outcome.ok) throw new Error('expected a failure outcome');
  assert.equal(outcome.reason, 'no-records');
  if (outcome.reason !== 'no-records') throw new Error('unreachable');
  assert.equal(outcome.files, 1);
});

test('a source that throws during parsing does not take the run down', async () => {
  // One agent reorganising its directory must not break the whole card.
  const broken = { ...claudeCode, parse: async () => { throw new Error('schema drift'); } };
  const outcome = await analyseSource(broken, fixtureHome, { since: null, save: false, now: NOW });
  if (outcome.ok) throw new Error('expected a failure outcome');
  assert.equal(outcome.reason, 'failed');
});

test('save: false writes no snapshot', async () => {
  const outcome = await analyseSource(claudeCode, fixtureHome, { since: null, save: false, now: NOW });
  if (!outcome.ok) throw new Error('expected a successful outcome');
  assert.equal(outcome.result.savedTo, null);
});

test('a --since run is not compared to the last snapshot, and a full run still is', async () => {
  // A snapshot always comes from a full run, because a --since run never saves
  // one. Comparing a window's totals to it would set a window beside all of history
  // and report deleted history that was never deleted.
  const home = await mkdtemp(join(tmpdir(), 'aw-since-snapshot-'));
  const fixtureOnly: Source = { ...claudeCode, root: () => claudeCode.root(fixtureHome) };
  const dayBefore = new Date(NOW.getTime() - 86_400_000);
  const first = await analyseSource(fixtureOnly, home, { since: null, save: true, now: dayBefore });
  if (!first.ok) throw new Error(`expected a successful outcome, got reason: ${first.reason}`);
  assert.ok(first.result.savedTo, 'expected the full run to save a snapshot');

  const since = new Date('2026-01-01T00:00:00.000');
  const windowed = await analyseSource(fixtureOnly, home, { since, save: false, now: NOW });
  if (!windowed.ok) throw new Error(`expected a successful outcome, got reason: ${windowed.reason}`);
  assert.equal(windowed.result.previous, null);
  assert.equal(windowed.result.delta, null);

  const full = await analyseSource(fixtureOnly, home, { since: null, save: false, now: NOW });
  if (!full.ok) throw new Error(`expected a successful outcome, got reason: ${full.reason}`);
  assert.ok(full.result.previous, 'a full run loads the earlier snapshot');
  assert.ok(full.result.delta, 'a full run computes a delta against it');
});

test('with no now supplied, the streak and the snapshot key still derive from one instant', async () => {
  // opts.now is deliberately omitted — the bug is invisible whenever a caller
  // supplies it, which is exactly why every other test in this file (and the
  // ones written before it) missed it. computeRhythm's default-to-now read
  // and todayStamp's default-to-now read happen on either side of the
  // `await source.pruning(...)` call inside analyseSource; withMockedClock
  // forces those two reads to land on different days on every run, the same
  // way a real run whose pruning I/O straddles local midnight would.
  const instantA = new Date('2026-08-15T12:00:00.000').getTime();
  const instantB = instantA + 86_400_000; // exactly one day later
  const dayOfA = localDay(new Date(instantA).toISOString());
  const dayOfB = localDay(new Date(instantB).toISOString());
  assert.notEqual(dayOfA, dayOfB, 'the two mocked instants must actually fall on different local days');

  const fakeClockSource: Source = {
    id: 'fake-clock',
    label: 'Fake Clock',
    unsupported: [],
    root: () => '/fake',
    notInstalled: 'No Fake Clock history found.',
    async discover() {
      return [{ path: 'f.jsonl', size: 10, mtime: Date.now(), project: 'p', fromSubagentDir: false }];
    },
    async parse() {
      return {
        records: [{
          id: '1', ts: new Date(instantA - 3_600_000).toISOString(), model: 'claude-opus-5',
          input: 1, output: 1, cacheCreate: 0, cacheRead: 0, project: 'p', isSubagent: false, skill: null,
        }],
        signals: { toolCounts: {}, userMessages: 0, limitEvents: [], overloads: 0, sessionCalls: {} },
      };
    },
    // Merely being present inserts a real await between the two clock reads,
    // matching the shape of the production bug — no artificial delay needed,
    // since withMockedClock pins the two reads regardless of real elapsed time.
    async pruning() {
      return null;
    },
  };

  const home = await mkdtemp(join(tmpdir(), 'aw-clock-'));
  await withMockedClock([instantA, instantB], async () => {
    const outcome = await analyseSource(fakeClockSource, home, { since: null, save: true, now: undefined });
    if (!outcome.ok) throw new Error(`expected a successful outcome, got reason: ${outcome.reason}`);
    assert.ok(outcome.result.savedTo, 'expected a snapshot to be written');
    const saved = JSON.parse(await readFile(outcome.result.savedTo!, 'utf8'));
    // Before the fix, todayStamp's own default fires on the second mocked
    // instant (dayOfB) because computeRhythm's default already consumed the
    // first (dayOfA) — so this assertion fails on the old code and passes
    // only once both reads are pinned to the one captured `now`.
    assert.equal(saved.takenAt, dayOfA, 'the snapshot key must match the instant rhythm used, not a later, separate clock read');
  });
});

const OLD = '2026-07-20T12:00:00.000Z';
const NEW = '2026-08-03T12:00:00.000Z';
const WINDOW = { since: new Date('2026-08-01T00:00:00'), save: false, now: NOW };

function claudeLines(ts: string, tag: string): string[] {
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  return [
    { type: 'user', uuid: `u-${tag}`, timestamp: ts, message: { content: 'hello' } },
    {
      type: 'assistant',
      timestamp: ts,
      message: {
        id: `m-${tag}`,
        model: 'claude-x',
        usage,
        content: [{ type: 'tool_use', id: `t-${tag}`, name: `Tool${tag}` }],
      },
    },
    { type: 'assistant', timestamp: ts, isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'API Error: overloaded' }] } },
  ].map((l) => JSON.stringify(l));
}

test('a --since run counts no Claude Code turn, tool, session call or overload from before the cutoff', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-since-signals-'));
  const project = join(home, '.claude', 'projects', '-Users-me-p');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 's.jsonl'), [...claudeLines(OLD, 'old'), ...claudeLines(NEW, 'new')].join('\n') + '\n');
  const outcome = await analyseSource(claudeCode, home, WINDOW);
  assert.ok(outcome.ok);
  const { signals, stats } = outcome.result;
  assert.equal(stats.calls, 1);
  assert.equal(signals.userMessages, 1);
  assert.equal(signals.overloads, 1);
  assert.deepEqual(signals.toolCounts, { Toolnew: 1 });
  assert.deepEqual(signals.sessionCalls, { s: 1 });
});

test('a --since run counts no Codex turn, tool or session call from before the cutoff', async () => {
  const home = await mkdtemp(join(tmpdir(), 'aw-since-codex-'));
  const dir = join(home, '.codex', 'sessions', '2026', '08', '03');
  await mkdir(dir, { recursive: true });
  const usage = (n: number) => ({ input_tokens: n, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0, total_tokens: n + 1 });
  const lines = [
    { timestamp: OLD, type: 'session_meta', payload: { id: 'thread-x' } },
    { timestamp: OLD, type: 'turn_context', payload: { model: 'gpt-x' } },
    { timestamp: OLD, type: 'event_msg', payload: { type: 'user_message', message: 'old' } },
    { timestamp: OLD, type: 'response_item', payload: { type: 'function_call', name: 'OldTool', call_id: 'c1' } },
    { timestamp: OLD, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage(100), last_token_usage: usage(100) } } },
    { timestamp: NEW, type: 'event_msg', payload: { type: 'user_message', message: 'new' } },
    { timestamp: NEW, type: 'response_item', payload: { type: 'function_call', name: 'NewTool', call_id: 'c2' } },
    { timestamp: NEW, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage(300), last_token_usage: usage(200) } } },
  ].map((l) => JSON.stringify(l));
  await writeFile(join(dir, 'rollout-x.jsonl'), lines.join('\n') + '\n');
  const outcome = await analyseSource(codex, home, WINDOW);
  assert.ok(outcome.ok);
  const { signals, stats } = outcome.result;
  assert.equal(stats.calls, 1);
  assert.equal(signals.userMessages, 1);
  assert.deepEqual(signals.toolCounts, { NewTool: 1 });
  assert.deepEqual(signals.sessionCalls, { 'thread-x': 1 });
});
