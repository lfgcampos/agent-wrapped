import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { TranscriptFile } from '../../types.js';
import * as zlib from 'node:zlib';
import { readLines, THREAD_ID_RE, type Zlib } from './parse.js';

const UNKNOWN_PROJECT = '(unknown)';

/**
 * Reduce a session's `cwd` to a grouping key that folds worktrees into their
 * repository. The result is never rendered — it only groups.
 */
export function projectKey(cwd: unknown): string {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return UNKNOWN_PROJECT;
  const root = cwd.split(/[\\/]\.worktrees(?:[\\/]|$)/)[0]!.split(/[\\/]\.claude[\\/]worktrees(?:[\\/]|$)/)[0]!;
  return root || UNKNOWN_PROJECT;
}

const MAX_DEPTH = 3;
const MAX_IN_FLIGHT = 32;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function walk(dir: string, depth: number, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return; // unreadable directory is not fatal
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth < MAX_DEPTH) await walk(full, depth + 1, out);
    } else if (entry.isFile() && /\.jsonl(\.zst)?$/.test(entry.name)) out.push(full);
  }
}

async function firstLine(path: string, z: Zlib): Promise<string | null> {
  for await (const line of readLines(path, z)) return line;
  return null;
}

/** The file's `session_meta` payload, or null when the first line is not one. */
async function sessionMeta(path: string, z: Zlib): Promise<any | null> {
  try {
    const line = await firstLine(path, z);
    const parsed = line === null ? null : JSON.parse(line);
    if (parsed?.type !== 'session_meta' || typeof parsed.payload?.id !== 'string' || !THREAD_ID_RE.test(parsed.payload.id)) return null;
    return parsed.payload;
  } catch {
    return null;
  }
}

/**
 * Find every rollout under `root` whose first line is a valid `session_meta`.
 * With `minMtime`, discovery leaves out a rollout last written before it. It
 * does not read that rollout's first line, so a --since run does not
 * decompress old history.
 */
export async function discoverWith(root: string, z: Zlib, minMtime?: number): Promise<TranscriptFile[]> {
  const paths: string[] = [];
  await walk(root, 0, paths);
  const files = await mapLimit(paths, MAX_IN_FLIGHT, async (path): Promise<TranscriptFile | null> => {
    let size = 0;
    let mtime = 0;
    try {
      const st = await stat(path);
      size = st.size;
      mtime = st.mtimeMs;
    } catch {
      // a file that vanished mid-scan keeps size 0 and mtime 0, and parse then skips it
    }
    if (minMtime !== undefined && mtime < minMtime) return null;
    const meta = await sessionMeta(path, z);
    if (!meta) return null;
    return {
      path,
      size,
      mtime,
      project: projectKey(meta.cwd),
      fromSubagentDir: typeof meta.parent_thread_id === 'string',
    };
  });
  return files.filter((f): f is TranscriptFile => f !== null);
}

export function discover(root: string, minMtime?: number): Promise<TranscriptFile[]> {
  return discoverWith(root, zlib, minMtime);
}
