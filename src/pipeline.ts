import type { Delta, Disk, Pruning, Rhythm, Signals, Snapshot, Stats } from './types.js';
import type { Source, Unsupported } from './sources/types.js';
import { computeStats, localDay } from './stats.js';
import { computeRhythm } from './rhythm.js';
import { computeDisk } from './disk.js';
import { buildSnapshot, computeDelta, loadPrevious, saveSnapshot, snapshotDir, todayStamp } from './snapshot.js';

/** Everything one source contributes to one run. */
export interface SourceResult {
  id: string;
  label: string;
  unsupported: ReadonlyArray<Unsupported>;
  stats: Stats;
  rhythm: Rhythm;
  signals: Signals;
  /** Null under --since: the kept files hold history from before the window. */
  disk: Disk | null;
  pruning: Pruning | null;
  previous: Snapshot | null;
  delta: Delta | null;
  savedTo: string | null;
  today: string;
}

export interface AnalyseOptions {
  since: Date | null;
  save: boolean;
  /** Injected so the "is the streak still alive" rule stays testable. */
  now?: Date;
}

/**
 * Why a source produced no card, when it produced none.
 *
 * A bare null cannot tell "not installed" apart from "installed but nothing
 * in this window" apart from "installed, has files, but every one failed to
 * parse" — and those are different facts. Conflating them is not just a
 * wording nicety: a tool whose whole pitch is that every figure states its
 * denominator cannot tell someone "no transcripts found" while forty of
 * their transcripts sit on disk, just outside --since.
 */
export type SourceOutcome =
  | { ok: true; result: SourceResult }
  | { ok: false; reason: 'not-installed' }
  | { ok: false; reason: 'failed' }
  | { ok: false; reason: 'no-records'; files: number }
  | { ok: false; reason: 'empty-window'; cutoff: string };

/**
 * Run one source end to end.
 *
 * Returns a discriminated outcome rather than an empty result or a thrown
 * error: the source may be absent (`not-installed`), present but with no
 * usable records anywhere (`no-records`, carrying how many files were read),
 * present but with nothing inside the requested `--since` window
 * (`empty-window`, carrying the cutoff day), or it may fail outright
 * (`failed`). The caller needs to say something accurate about each rather
 * than a single "nothing here" that can be false.
 *
 * A source that throws is `{ ok: false, reason: 'failed' }`: one agent
 * reorganising its state directory must not take down every other source's
 * card with it.
 */
export async function analyseSource(
  source: Source,
  home: string,
  opts: AnalyseOptions,
): Promise<SourceOutcome> {
  try {
    // One clock for the whole pipeline. computeRhythm's streak rule and the snapshot
    // key must agree, and there is an await between them — a run straddling local
    // midnight would otherwise compute the streak against one day and key the
    // snapshot under the next.
    const now = opts.now ?? new Date();

    const root = source.root(home);
    if (!root) return { ok: false, reason: 'not-installed' };

    // The record filter below keeps the whole cutoff local day, so the file
    // pre-filter compares against the start of that day, not the since instant.
    // A file last written before that day cannot hold a record the window keeps,
    // so it is skipped without ever being opened. --since makes the scan cheaper.
    let minMtime: number | undefined;
    if (opts.since) {
      const dayStart = new Date(opts.since);
      dayStart.setHours(0, 0, 0, 0);
      // On the first day a Date can hold, local midnight can fall before the
      // earliest valid Date and come out NaN. No file is older than that day.
      if (!Number.isNaN(dayStart.getTime())) minMtime = dayStart.getTime();
    }

    let files = await source.discover(root, minMtime);
    // A source can leave out old files during discovery. Under --since, an
    // empty result does not prove that the history is empty. A second discovery
    // without the bound tells an empty window from no history. Only an empty
    // window pays for that second, full scan.
    if (files.length === 0 && (minMtime === undefined || (await source.discover(root)).length === 0)) {
      return { ok: false, reason: 'not-installed' };
    }
    if (minMtime !== undefined) files = files.filter((f) => f.mtime >= minMtime);

    const cutoff = opts.since ? localDay(opts.since.toISOString()) : undefined;
    let { records, signals } = await source.parse(files, cutoff);
    if (cutoff !== undefined) {
      records = records.filter((r) => localDay(r.ts) >= cutoff);
      if (records.length === 0) return { ok: false, reason: 'empty-window', cutoff };
      // A file written inside the window still holds its older lines. The
      // parser applies the cutoff to tool counts, turns, overloads and session
      // calls; the limit events are cut here.
      signals = { ...signals, limitEvents: signals.limitEvents.filter((e) => e.day >= cutoff) };
    } else if (records.length === 0) {
      return { ok: false, reason: 'no-records', files: files.length };
    }

    const stats = computeStats(records);
    const rhythm = computeRhythm(records, now);
    // Disk figures and retention advice need the full history: under --since, the day
    // count is the window's and a disk rate would divide whole files by the window's days.
    const disk = opts.since ? null : computeDisk(files, stats);
    const pruning = source.pruning && disk ? await source.pruning(home, stats, disk) : null;

    const dir = snapshotDir(home);
    const today = todayStamp(now);
    // A snapshot always holds full history, because a --since run never saves
    // one. A window compared to it would show a false change and a false gap of deleted history.
    const previous = opts.since ? null : await loadPrevious(dir, today, source.id);
    const delta = previous ? computeDelta(previous, stats) : null;

    let savedTo: string | null = null;
    if (opts.save) {
      try {
        savedTo = await saveSnapshot(dir, buildSnapshot(stats, rhythm, signals, today), source.id);
      } catch {
        savedTo = null; // a read-only home must not break the card
      }
    }

    return {
      ok: true,
      result: {
        id: source.id,
        label: source.label,
        unsupported: source.unsupported,
        stats, rhythm, signals, disk, pruning, previous, delta, savedTo, today,
      },
    };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
