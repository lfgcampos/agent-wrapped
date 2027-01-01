import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderHtml } from '../src/render-html.js';
import { pct, renderTerminal } from '../src/render-terminal.js';
import type { SourceResult } from '../src/pipeline.js';
import type { Disk, Pruning, Rhythm, Signals, Stats } from '../src/types.js';

const stats: Stats = {
  calls: 42362, firstDay: '2026-07-16', lastDay: '2026-08-24', activeDays: 31, elapsedDays: 40,
  written: 26174559, contextRead: 10437777367, readWriteRatio: 398.8,
  cacheShare: 0.982, subagentCallShare: 0.424, subagentWrittenShare: 0.061,
  repoCount: 19, topThreeShare: 0.59, topRepoShare: 0.24, skillAttributedShare: 0.27, distinctSkills: 40,
  topSkills: [{ skill: 'superpowers:brainstorming', written: 1_100_000, share: 0.17 }],
  topFourSkillShare: 0.54,
  models: [
    { model: 'Opus 5', written: 20_000_000, share: 0.764 },
    { model: 'Sonnet 4.5', written: 5_000_000, share: 0.191 },
    { model: 'Haiku 4.5', written: 1_174_559, share: 0.045 },
  ],
};
const disk: Disk = { bytesOnDisk: 9e8, bytesPerDay: 2.6e7 };
const pruning: Pruning = { cleanupPeriodDays: null, cause: 'unset', suggestedDays: 60, suggestedBytes: 1.6e9, yearBytes: 9.7e9 };

const rhythm: Rhythm = {
  hours: new Array(24).fill(5), peakHour: 15, weekendShare: 0.19,
  currentStreak: 4, longestStreak: 18, longestStretchMs: 4 * 3_600_000 + 12 * 60_000,
};

const signals: Signals = { toolCounts: {}, userMessages: 0, limitEvents: [], overloads: 0, sessionCalls: {} };

const result = (over: Partial<SourceResult> = {}): SourceResult => ({
  id: 'claude-code', label: 'Claude Code', unsupported: [],
  stats, rhythm, signals, disk, pruning,
  previous: null, delta: null, savedTo: null, today: '2026-08-25', ...over,
});

test('produces a self-contained page with no external requests', () => {
  const html = renderHtml([result()]);
  assert.match(html, /<!doctype html>/i);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /<script\s+src=/i);
});

test('the skills line says "1 skill" for 1 and "skills" for 2', () => {
  const card = (distinctSkills: number) =>
    renderHtml([result({ stats: { ...stats, distinctSkills, topSkills: Array(distinctSkills).fill(stats.topSkills[0]) } })]);
  assert.match(card(1), /\b1 skill used\b/);
  assert.match(card(2), /\b2 skills used\b/);
});

test('carries the headline ratio and the skill denominator', () => {
  const html = renderHtml([result()]);
  assert.match(html, /399/);
  assert.match(html, /27%/);
});

const scars = (n: number): Signals => ({
  ...signals,
  limitEvents: new Array(n).fill({ day: '2026-03-02', kind: 'session', resets: '5pm' }),
  overloads: n,
});

test('battle scars say "time" beside a count of 1', () => {
  const html = renderHtml([result({ signals: scars(1) })]);
  assert.match(html, /<b>1<\/b><span>time you hit the usage limit<\/span>/);
  assert.match(html, /<b>1<\/b><span>time the server was overloaded on you<\/span>/);
});

test('battle scars say "times" beside a count of 2', () => {
  const html = renderHtml([result({ signals: scars(2) })]);
  assert.match(html, /<b>2<\/b><span>times you hit the usage limit<\/span>/);
  assert.match(html, /<b>2<\/b><span>times the server was overloaded on you<\/span>/);
});

test('escapes skill names rather than interpolating them raw', () => {
  const hostile = { ...stats, topSkills: [{ skill: '<img onerror=x>', written: 1, share: 1 }] };
  assert.doesNotMatch(renderHtml([result({ stats: hostile })]), /<img/);
});

test('escapes a hostile source label rather than interpolating it raw', () => {
  // label now reaches the page from a Source implementation, same as skill
  // and model names do from disk — same escaping risk, so the same test.
  //
  // Case-insensitive on purpose: the header runs label.toUpperCase() before
  // escapeHtml(), so a case-sensitive /<img/ would match the *escaped*
  // output's uppercased-but-still-unescaped mutation just as readily as an
  // unescaped one — i.e. it would pass even with escaping removed, proving
  // nothing. Verified by mutation: stripping escapeHtml() from the header
  // makes this fail; skill and model names have no such transform ahead of
  // their escaping, so /<img/ stays case-sensitive-correct for those.
  const hostile = result({ label: '<img src=x onerror=alert(1)>' });
  assert.doesNotMatch(renderHtml([hostile]), /<img/i);
});

test('escapes a tool name rather than interpolating it raw', () => {
  // The fourth hostile-value test, after skill, model and label. Tool names
  // reach the page the same way skill names do: parse.ts takes `block.name`
  // off a transcript line verbatim (only an `mcp__` prefix is collapsed, to
  // "MCP tool"), so a hostile name is interpolated into the table unless
  // escapeHtml catches it.
  //
  // Case-sensitive on purpose, unlike the label test: nothing transforms the
  // name between parse and escapeHtml — no toUpperCase as the header has — so
  // an unescaped `<img` reaches the page as `<img` and this matches it, while
  // the escaped `&lt;img` does not. Verified by mutation: dropping
  // escapeHtml() from the tool row makes this fail.
  const hostile: Signals = { ...signals, toolCounts: { '<img onerror=x>': 3 } };
  assert.doesNotMatch(renderHtml([result({ signals: hostile })]), /<img/);
});

test('contains no currency symbol', () => {
  assert.doesNotMatch(renderHtml([result()]), /[$€£]/);
});

test('the share card can be exported without a network call', () => {
  const html = renderHtml([result()]);
  assert.match(html, /id="sheet"/, 'a canvas is present');
  assert.match(html, /toBlob/, 'the image is produced in-page');
  assert.match(html, /createObjectURL/, 'saved via a local object URL');
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon/, 'must not send anything');
});

test('the share payload carries aggregates only — never a project name', () => {
  const html = renderHtml([result()]);
  const payload = html.match(/const d = (\{.*?\});/s)![1]!;
  const parsed = JSON.parse(payload);
  assert.deepEqual(
    Object.keys(parsed).sort(),
    ['cache', 'days', 'from', 'ratio', 'subCalls', 'subWords', 'to'].sort(),
  );
  for (const v of Object.values(parsed)) {
    assert.doesNotMatch(String(v), /\/|Users|Projects/, 'no path-like value may cross into the page');
  }
});

test('a fully-supporting source still draws every share fact — no regression from the null gating', () => {
  const html = renderHtml([result()]);
  const payload = html.match(/const d = (\{.*?\});/s)![1]!;
  const parsed = JSON.parse(payload);
  assert.equal(parsed.cache, pct(stats.cacheShare));
  assert.equal(parsed.subCalls, pct(stats.subagentCallShare));
  assert.equal(parsed.subWords, pct(stats.subagentWrittenShare));
});

test('a source that cannot know cache or subagent share never lets a computed number reach the share image', () => {
  // stats.cacheShare/subagentCallShare/subagentWrittenShare are all non-zero
  // here on purpose: this proves the payload is gated on the source's
  // declared `unsupported` list, not on whether the number happens to be
  // zero. Before this fix, this source would have put pct(0.982) — "98%" —
  // into the payload, which is a wrong number, not a missing one.
  const html = renderHtml([result({ unsupported: ['cache', 'subagents'] })]);
  const payload = html.match(/const d = (\{.*?\});/s)![1]!;
  const parsed = JSON.parse(payload);
  assert.equal(parsed.cache, null, 'cache is declared unsupported by this source');
  assert.equal(parsed.subCalls, null, 'subagents is declared unsupported by this source');
  assert.equal(parsed.subWords, null, 'subagents is declared unsupported by this source');
  assert.equal(parsed.ratio, Math.round(stats.readWriteRatio), 'fields every source can supply are untouched');
  assert.doesNotMatch(payload, /"cache":"\d+%"|"subCalls":"\d+%"|"subWords":"\d+%"/, 'no percentage for an unsupported field ever reaches the page');
  // The drawing code must skip a null fact rather than draw it — this is
  // the guard that keeps the gap from opening in the first place.
  assert.match(html, /if \(d\.cache !== null\) facts\.push/, 'the canvas skips a null cache fact rather than drawing it');
  assert.match(html, /if \(d\.subCalls !== null && d\.subWords !== null\)/, 'the canvas skips a null subagent fact rather than drawing it');
});

test('the header says how many of the elapsed days were worked', () => {
  assert.match(renderHtml([result()]), /31 OF 40 DAYS ACTIVE/);
});

test('two sources produce two sections on one page, not just the first', () => {
  // Pins a past bug: --html wrote only cards[0] and silently dropped every
  // card after it. Nothing before this test exercised renderHtml with more
  // than one element.
  const second: SourceResult = { ...result(), id: 'second', label: 'Second Agent' };
  const html = renderHtml([result(), second]);
  assert.match(html, /CLAUDE CODE/);
  assert.match(html, /SECOND AGENT/);
  assert.equal((html.match(/<section>/g) ?? []).length, 2, 'one <section> per source');
  assert.ok(html.indexOf('CLAUDE CODE') < html.indexOf('SECOND AGENT'), 'sections stay in the order given');
});

test('names the model most writing came from, against the number of models used', () => {
  assert.match(renderHtml([result()]), /came from Opus 5, of 3 models/);
});

test('a single-model user is not told about a choice they did not make', () => {
  const one = { ...stats, models: [{ model: 'Opus 5', written: 100, share: 1 }] };
  assert.match(renderHtml([result({ stats: one })]), /the only model you used/);
});

test('escapes a model name rather than interpolating it raw', () => {
  // Stats can carry any string in a model name (this input skips displayModel),
  // so the page must escape it — same risk as skill names.
  const hostile = { ...stats, models: [{ model: '<img onerror=x>', written: 1, share: 1 }] };
  assert.doesNotMatch(renderHtml([result({ stats: hostile })]), /<img/);
});

test('reports the longest unbroken stretch as a duration', () => {
  assert.match(renderHtml([result()]), /4h 12m at a stretch/);
});

test('leaves the turns line out when no session recorded a call, as the terminal card does', () => {
  const turns = (sessionCalls: Record<string, number>) =>
    renderHtml([result({ signals: { ...signals, userMessages: 5, sessionCalls } })]);
  assert.match(turns({ a: 10 }), /agent turns for every message/);
  assert.doesNotMatch(turns({}), /agent turns for every message/);
});

test('the turns line uses "session" and "turn" for 1 and the plural nouns otherwise', () => {
  const line = (sessionCalls: Record<string, number>) =>
    renderHtml([result({ signals: { ...signals, userMessages: 5, sessionCalls } })]);
  assert.match(line({ a: 1 }), /1 session &middot; longest 1 turn</);
  assert.match(line({ a: 2, b: 2 }), /2 sessions &middot; longest 2 turns</);
});

test('shows the retention warning with a size-aware horizon, not a hardcoded year', () => {
  // Mirrors the terminal renderer's equivalent test. The golden fixture can
  // never reach this block — it spans 3 days against a 25-day risk
  // threshold — so a unit test is the only guard the HTML page has.
  const html = renderHtml([result()]);
  assert.match(html, /cleanupPeriodDays": 60/, 'recommends the horizon that fits the disk budget');
  assert.match(html, /9\.7 GB/, 'shows what a full year would actually cost');
  assert.match(html, /26 MB\/day/, 'shows the measured growth rate');
});

test('names the configured cleanupPeriodDays instead of the default', () => {
  const warning = htmlWarning(result({ pruning: { ...pruning, cause: 'short', cleanupPeriodDays: 14 } }));
  assert.match(warning, /settings\.json<\/code> deletes transcripts after 14 days/);
  assert.doesNotMatch(warning, /by default/);
});

test('says "by default" when cleanupPeriodDays is not set', () => {
  assert.match(htmlWarning(result()), /~30 days by default/);
});

test('says "1 day", not "1 days", for a one-day retention', () => {
  const r = result({ pruning: { ...pruning, cause: 'short', cleanupPeriodDays: 1 } });
  assert.match(htmlWarning(r), /after 1 day\./);
  assert.match(terminalWarning(r), /after 1 day,/);
});

test('says "1 day of history", not "1 days", for a one-day history, and "days" for any other count', () => {
  const short = { pruning: { ...pruning, cleanupPeriodDays: 5 } };
  const one = result({ ...short, stats: { ...stats, elapsedDays: 1 } });
  assert.match(htmlWarning(one), /1 day of history/);
  assert.match(terminalWarning(one), /1 day of history/);
  for (const n of [0, 2]) {
    const r = result({ ...short, stats: { ...stats, elapsedDays: n } });
    assert.match(htmlWarning(r), new RegExp(`${n} days of history`));
    assert.match(terminalWarning(r), new RegExp(`${n} days of history`));
  }
});

test('names a cleanupPeriodDays of 0 as set, never "after 0 days"', () => {
  const r = result({ pruning: { ...pruning, cause: 'disabled', cleanupPeriodDays: 0 } });
  for (const warning of [htmlWarning(r), terminalWarning(r)]) {
    assert.match(warning, /sets cleanupPeriodDays to 0/);
    assert.doesNotMatch(warning, /after 0 days/);
  }
});

/** Every byte figure ("3.0 GB", "26 MB") in a card's retention warning, in order. */
function byteFigures(text: string): string[] {
  return text.match(/\d+(?:\.\d+)? [MG]B/g) ?? [];
}

function htmlWarning(r: SourceResult): string {
  return renderHtml([r]).match(/<p class="warn">[\s\S]*?<\/p>/)?.[0] ?? '';
}

function terminalWarning(r: SourceResult): string {
  const out = renderTerminal(r);
  return out.slice(out.indexOf('⚠'));
}

test('a 3 GB history reads "3.0 GB on disk" on both cards', () => {
  const r = result({ disk: { bytesOnDisk: 3e9, bytesPerDay: 2.6e7 } });
  assert.match(htmlWarning(r), /3\.0 GB on disk/);
  assert.match(terminalWarning(r), /3\.0 GB on disk/);
});

test('a history just under 1 GB reads "1.0 GB on disk" on both cards, never "1000 MB"', () => {
  const r = result({ disk: { bytesOnDisk: 999.6e6, bytesPerDay: 2.6e7 } });
  for (const warning of [htmlWarning(r), terminalWarning(r)]) {
    assert.match(warning, /1\.0 GB on disk/);
    assert.doesNotMatch(warning, /1000 MB/);
  }
});

test('a 50 MB year reads "50 MB" on both cards, never "0.1 GB"', () => {
  const r = result({ pruning: { ...pruning, yearBytes: 5e7 } });
  for (const warning of [htmlWarning(r), terminalWarning(r)]) {
    assert.match(warning, /about 50 MB/);
    assert.doesNotMatch(warning, /0\.1 GB/);
  }
});

test('the HTML card and the terminal card print the same disk figures', () => {
  const cases: SourceResult[] = [
    result(),
    result({ disk: { bytesOnDisk: 3e9, bytesPerDay: 1.2e9 } }),
    result({ pruning: { ...pruning, yearBytes: 5e7, suggestedBytes: 4e8 } }),
  ];
  for (const r of cases) {
    const figures = byteFigures(htmlWarning(r));
    assert.equal(figures.length, 4, 'the HTML warning prints four byte figures');
    assert.deepEqual(figures, byteFigures(terminalWarning(r)));
  }
});

test('a source with no pruning advice gets no retention warning', () => {
  assert.doesNotMatch(renderHtml([result({ pruning: null })]), /cleanupPeriodDays/);
});

test('"Save as image" revokes the object URL in a later task, not right after click()', () => {
  const script = renderHtml([result()]).match(/<script>(.*)<\/script>/s)![1]!;

  const log: string[] = [];
  const later: (() => void)[] = [];
  let press = () => {};
  const context = { fillRect() {}, fillText() {} };
  const elements: Record<string, unknown> = {
    share: { textContent: '', addEventListener: (_: string, listener: () => void) => { press = listener; } },
    sheet: { getContext: () => context, toBlob: (done: (blob: object) => void) => done({}) },
  };
  const document = {
    getElementById: (id: string) => elements[id],
    createElement: () => ({ click: () => log.push('click'), remove: () => log.push('remove') }),
    body: { appendChild: () => log.push('append') },
  };
  const URL = { createObjectURL: () => 'blob:x', revokeObjectURL: () => log.push('revoke') };
  const setTimeout = (callback: () => void) => later.push(callback);

  new Function('document', 'URL', 'setTimeout', script)(document, URL, setTimeout);
  press();
  assert.deepEqual(log, ['append', 'click', 'remove']);

  later.forEach((callback) => callback());
  assert.deepEqual(log, ['append', 'click', 'remove', 'revoke']);
});

test('the share image says "1 active day" for 1 and "active days" for any other count', () => {
  const facts = (activeDays: number) => {
    const script = renderHtml([result({ stats: { ...stats, activeDays } })]).match(/<script>(.*)<\/script>/s)![1]!;
    const drawn: string[] = [];
    let press = () => {};
    const context = { fillRect() {}, fillText: (text: string) => drawn.push(text) };
    const elements: Record<string, unknown> = {
      share: { addEventListener: (_: string, listener: () => void) => { press = listener; } },
      sheet: { getContext: () => context, toBlob() {} },
    };
    new Function('document', script)({ getElementById: (id: string) => elements[id] });
    press();
    return drawn.join('\n');
  };
  assert.match(facts(1), /^1 active day  ·  2026-07-16 to 2026-08-24$/m);
  for (const n of [0, 2, 31]) {
    assert.match(facts(n), new RegExp(`^${n} active days  ·  2026-07-16 to 2026-08-24$`, 'm'));
  }
});
