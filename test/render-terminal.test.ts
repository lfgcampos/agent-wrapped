import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gb, renderTerminal, pct } from '../src/render-terminal.js';
import type { SourceResult } from '../src/pipeline.js';
import type { Disk, Pruning, Rhythm, Signals, Stats } from '../src/types.js';

const stats: Stats = {
  calls: 42362, firstDay: '2026-07-16', lastDay: '2026-08-24', activeDays: 31, elapsedDays: 40,
  written: 26174559, contextRead: 10437777367, readWriteRatio: 398.8,
  cacheShare: 0.982, subagentCallShare: 0.424, subagentWrittenShare: 0.061,
  repoCount: 19, topThreeShare: 0.59, topRepoShare: 0.24, skillAttributedShare: 0.27, distinctSkills: 40,
  topSkills: [
    { skill: 'superpowers:brainstorming', written: 1_100_000, share: 0.17 },
    { skill: 'superpowers:writing-plans', written: 1_000_000, share: 0.16 },
    { skill: 'superpowers:test-driven-development', written: 800_000, share: 0.12 },
    { skill: 'superpowers:subagent-driven-development', written: 600_000, share: 0.09 },
  ],
  topFourSkillShare: 0.54,
  models: [
    { model: 'Opus 5', written: 20_000_000, share: 0.764 },
    { model: 'Sonnet 4.5', written: 5_000_000, share: 0.191 },
    { model: 'Haiku 4.5', written: 1_174_559, share: 0.045 },
  ],
};

const disk: Disk = { bytesOnDisk: 9e8, bytesPerDay: 2.6e7 };
const safe: Pruning = { cleanupPeriodDays: 365, cause: null, suggestedDays: 60, suggestedBytes: 1.6e9, yearBytes: 9.7e9 };
const risky: Pruning = { cleanupPeriodDays: null, cause: 'unset', suggestedDays: 60, suggestedBytes: 1.6e9, yearBytes: 9.7e9 };

// Peak at 15:00 so the rendered "you work most at" claim has something to find.
const rhythm: Rhythm = {
  hours: new Array(24).fill(0).map((_, h) => (h === 15 ? 40 : 5)),
  peakHour: 15, weekendShare: 0.19, currentStreak: 4, longestStreak: 18,
  longestStretchMs: 4 * 3_600_000 + 12 * 60_000,
};

const signals: Signals = { toolCounts: {}, userMessages: 0, limitEvents: [], overloads: 0, sessionCalls: {} };

const result = (over: Partial<SourceResult> = {}): SourceResult => ({
  id: 'claude-code', label: 'Claude Code', unsupported: [],
  stats, rhythm, signals, disk, pruning: safe,
  previous: null, delta: null, savedTo: null, today: '2026-08-25', ...over,
});

test('leads with the read:write ratio', () => {
  const out = renderTerminal(result());
  assert.match(out, /399 : 1/);
  assert.match(out, /tokens read for every token written/);
});

test('states the denominator next to the skill percentages', () => {
  assert.match(renderTerminal(result()), /27% of all work/);
});

const scars = (n: number): Signals => ({
  ...signals,
  limitEvents: new Array(n).fill({ day: '2026-03-02', kind: 'session', resets: '5pm' }),
  overloads: n,
});

test('battle scars say "1 time" for a count of 1', () => {
  const out = renderTerminal(result({ signals: scars(1) }));
  assert.match(out, / 1 {3}time you hit the usage limit/);
  assert.match(out, / 1 {3}time the server was overloaded on you/);
});

test('battle scars say "times" for a count of 2', () => {
  const out = renderTerminal(result({ signals: scars(2) }));
  assert.match(out, / 2 {3}times you hit the usage limit/);
  assert.match(out, / 2 {3}times the server was overloaded on you/);
});

test('the skills line says "1 skill" for 1 and "skills" for 2', () => {
  const card = (distinctSkills: number) =>
    renderTerminal(result({ stats: { ...stats, distinctSkills, topSkills: stats.topSkills.slice(0, distinctSkills) } }));
  assert.match(card(1), /\b1 skill used\b/);
  assert.match(card(2), /\b2 skills used\b/);
});

test('pairs subagent call share with subagent written share', () => {
  const out = renderTerminal(result());
  assert.match(out, /42%/);
  assert.match(out, /6%/);
});

test('shows the retention warning with a size-aware horizon, not a hardcoded year', () => {
  const out = renderTerminal(result({ pruning: risky }));
  assert.match(out, /cleanupPeriodDays": 60/, 'recommends the horizon that fits the disk budget');
  assert.match(out, /9\.7 GB/, 'shows what a full year would actually cost');
  assert.match(out, /26 MB\/day/, 'shows the measured growth rate');
});

test('names the configured cleanupPeriodDays instead of the default', () => {
  const out = renderTerminal(result({ pruning: { ...risky, cause: 'short', cleanupPeriodDays: 14 } }));
  assert.match(out, /settings\.json deletes transcripts after 14 days/);
  assert.doesNotMatch(out, /by default/);
});

test('names a cleanupPeriodDays of 0 as set, never "after 0 days"', () => {
  const out = renderTerminal(result({ pruning: { ...risky, cause: 'disabled', cleanupPeriodDays: 0 } }));
  assert.match(out, /sets cleanupPeriodDays to 0/);
  assert.doesNotMatch(out, /after 0 days/);
});

test('says "by default" when cleanupPeriodDays is not set', () => {
  assert.match(renderTerminal(result({ pruning: risky })), /~30 days by default/);
});

test('omits the retention warning when retention is configured', () => {
  assert.doesNotMatch(renderTerminal(result()), /cleanupPeriodDays/);
});

test('a source with no pruning advice gets no retention warning', () => {
  assert.doesNotMatch(renderTerminal(result({ pruning: null })), /cleanupPeriodDays/);
});

test('the written row picks the unit on the rounded figure', () => {
  const row = (now: number, before: number) => {
    const out = renderTerminal(result({
      stats: { ...stats, written: now },
      delta: { previous: { ...priorSnapshot, written: before }, gapDays: 0 },
    }));
    return /written {3}(.*)/.exec(out)?.[1];
  };
  assert.equal(row(40_000, 10_000), '40K  ↑ from 10K');
  assert.equal(row(400_000, 999), '400K  ↑ from 999');
  assert.equal(row(999_500, 999_499), '1.0M  ↑ from 999K');
  assert.equal(row(27_600_000, 1_000), '27.6M  ↑ from 1K');
  assert.equal(row(40_400, 40_000), '40K  (unchanged)');
});

test('gb() picks the unit on the rounded value, so it never prints "1000 MB"', () => {
  assert.equal(gb(999.4e6), '999 MB');
  assert.equal(gb(999.5e6), '1.0 GB', 'the first byte count that rounds to 1000 MB');
  assert.equal(gb(999.6e6), '1.0 GB');
  assert.equal(gb(1e9), '1.0 GB');
});

test('never renders a project name, only counts and shares', () => {
  assert.match(renderTerminal(result()), /3 of your 19 repos/);
});

test('contains no currency symbol anywhere', () => {
  assert.doesNotMatch(renderTerminal(result({ pruning: risky })), /[$€£]/);
});

test('rounds percentages to whole numbers', () => {
  assert.equal(pct(0.982), '98%');
  assert.equal(pct(0.061), '6%');
});

test('a delta leads with the current value, not the size of the change', () => {
  const previous = {
    version: 1 as const, takenAt: '2026-07-25', firstDay: '2026-06-25', lastDay: '2026-07-25',
    activeDays: 20, calls: 100, written: 15_200_000, readWriteRatio: 323, cacheShare: 0.9,
    subagentCallShare: 0.4, currentStreak: 9, longestStreak: 12, weekendShare: 0.1, peakHour: 15,
    humanTurns: 10, limitEvents: 0, overloads: 0, sessions: 5,
    topSkill: 'superpowers:writing-plans', topTool: 'Bash', toolCounts: { Bash: 1 },
  };
  const out = renderTerminal(result({ delta: { previous, gapDays: 0 } }));
  assert.match(out, /399 : 1\s+↑ from 323 : 1/, 'current value comes first');
  assert.doesNotMatch(out, /↑ 76 : 1/, 'must not lead with the delta size');
});

test('a previous value of 0 is compared, and only equal values are unchanged', () => {
  const previous = { ...priorSnapshot, currentStreak: 0, longestStretchMs: rhythm.longestStretchMs };
  const out = deltaBlock(renderTerminal(result({ delta: { previous, gapDays: 0 } })));
  assert.match(out, /streak\s+4 days\s+↑ from 0 days/);
  assert.doesNotMatch(out, /streak[^\n]*unchanged/);
  assert.match(out, /stretch\s+4h 12m\s+\(unchanged\)/);
});

test('two values that print the same text are unchanged, with no arrow', () => {
  const previous = { ...priorSnapshot, written: 26_150_000 + 40_000, currentStreak: 0 };
  const out = deltaBlock(renderTerminal(result({ delta: { previous, gapDays: 0 } })));
  assert.match(out, /written\s+26\.2M\s+\(unchanged\)/);
  assert.doesNotMatch(out, /written[^\n]*[↑↓]/);
  assert.match(out, /streak\s+4 days\s+↑ from 0 days/, 'a previous 0 that prints differently keeps its arrow');
});

test('a gap between runs is reported as lost history', () => {
  const previous = {
    version: 1 as const, takenAt: '2026-05-01', firstDay: '2026-04-01', lastDay: '2026-05-01',
    activeDays: 20, calls: 100, written: 1, readWriteRatio: 100, cacheShare: 0.9,
    subagentCallShare: 0.4, currentStreak: 1, longestStreak: 2, weekendShare: 0.1, peakHour: 15,
    humanTurns: 10, limitEvents: 0, overloads: 0, sessions: 5,
    topSkill: null, topTool: 'Bash', toolCounts: { Bash: 1 },
  };
  const out = renderTerminal(result({ delta: { previous, gapDays: 43 } }));
  assert.match(out, /43 days of history were deleted/);
});

test('the header says how many of the elapsed days were worked, not just the count', () => {
  assert.match(renderTerminal(result()), /31 OF 40 DAYS ACTIVE/);
});

test('the header names the source, uppercased', () => {
  assert.match(renderTerminal(result({ label: 'Fake Agent' })), /FAKE AGENT ·/);
});

test('names the model most writing came from, against the number of models used', () => {
  const out = renderTerminal(result());
  assert.match(out, /76%\s+of your writing came from Opus 5, of 3 models/);
});

test('a single-model user is not told about a choice they did not make', () => {
  const out = renderTerminal(result({ stats: { ...stats, models: [{ model: 'Opus 5', written: 100, share: 1 }] } }));
  assert.match(out, /the only model you used/);
  assert.doesNotMatch(out, /of 1 models/);
});

test('the turns line uses "session" and "turn" for 1 and the plural nouns otherwise', () => {
  const line = (sessionCalls: Record<string, number>) =>
    renderTerminal(result({ signals: { ...signals, userMessages: 5, sessionCalls } }));
  assert.match(line({ a: 1 }), /1 session, longest 1 turn\n/);
  assert.match(line({ a: 2, b: 2 }), /2 sessions, longest 2 turns\n/);
});

test('reports the longest unbroken stretch as a duration', () => {
  assert.match(renderTerminal(result()), /4h 12m at a stretch/);
});

test('with no current streak the streak line says longest exactly once', () => {
  const out = renderTerminal(result({ rhythm: { ...rhythm, currentStreak: 0, longestStreak: 5 } }));
  const line = out.split('\n').find((l) => l.includes('no streak right now'));
  assert.ok(line);
  assert.match(line, /no streak right now · longest was 5 · /);
  assert.equal(line.match(/longest/g)?.length, 1);
});

test('says nothing about a stretch when there was never more than one call', () => {
  const out = renderTerminal(result({ rhythm: { ...rhythm, longestStretchMs: 0 } }));
  assert.doesNotMatch(out, /at a stretch/);
});

const priorSnapshot = {
  version: 1 as const, takenAt: '2026-07-25', firstDay: '2026-06-25', lastDay: '2026-07-25',
  activeDays: 20, calls: 100, written: 15_200_000, readWriteRatio: 323, cacheShare: 0.9,
  subagentCallShare: 0.4, currentStreak: 9, longestStreak: 12, weekendShare: 0.1, peakHour: 15,
  humanTurns: 10, limitEvents: 0, overloads: 0, sessions: 5,
  topSkill: 'superpowers:writing-plans', topTool: 'Bash', toolCounts: { Bash: 1 },
};

/** The delta panel only — "at a stretch" also appears up in the rhythm line. */
const deltaBlock = (out: string) => out.slice(out.indexOf('SINCE YOUR LAST SNAPSHOT'));

test('the delta names a change of top model and compares the stretch', () => {
  const previous = { ...priorSnapshot, topModel: 'Sonnet 4.5', longestStretchMs: 3 * 3_600_000 };
  const out = deltaBlock(renderTerminal(result({ delta: { previous, gapDays: 0 } })));
  assert.match(out, /top model\s+Sonnet 4\.5 → Opus 5/);
  assert.match(out, /stretch\s+4h 12m\s+↑ from 3h 0m/);
});

test('the delta omits rows an older snapshot has no value for', () => {
  const out = deltaBlock(renderTerminal(result({ delta: { previous: priorSnapshot, gapDays: 0 } })));
  assert.doesNotMatch(out, /top model/, 'no model row without a recorded model');
  assert.doesNotMatch(out, /stretch/, 'no stretch row without a recorded stretch');
});

test('days ago counts to the day of the run, not to the last day with activity', () => {
  const previous = { ...priorSnapshot, takenAt: '2026-08-30' };
  const out = renderTerminal(result({ today: '2026-09-09', delta: { previous, gapDays: 0 } }));
  assert.match(out, /\(2026-08-30, 10 days ago\)/);
});

test('a snapshot from the day before is 1 day ago, not 1 days', () => {
  const previous = { ...priorSnapshot, takenAt: '2026-08-24' };
  const out = renderTerminal(result({ delta: { previous, gapDays: 0 } }));
  assert.match(out, /\(2026-08-24, 1 day ago\)/);
});

test('the streak row and the gap warning say 1 day for a count of 1', () => {
  const previous = { ...priorSnapshot, currentStreak: 1 };
  const out = deltaBlock(renderTerminal(result({ delta: { previous, gapDays: 1 } })));
  assert.match(out, /streak\s+4 days\s+↑ from 1 day\n/);
  assert.match(out, /1 day of history was deleted/);
});
