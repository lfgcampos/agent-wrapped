import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { basename, sep } from 'node:path';
import type { LimitEvent, Signals, TranscriptFile, UsageRecord } from '../../types.js';
import { localDay, onOrAfter } from '../../stats.js';

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Extract the plain text of a message, whatever shape the content takes. */
function messageText(message: any): string {
  const c = message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join(' ');
  return '';
}

/** True when a user line is a person typing, not a tool result being fed back. */
function isHumanTurn(message: any): boolean {
  const c = message?.content;
  if (typeof c === 'string') return c.trim().length > 0;
  if (Array.isArray(c)) return c.some((b: any) => b?.type === 'text');
  return false;
}

/**
 * A subagent's transcript sits anywhere under `<session>/subagents/`, either
 * directly (`agent-*.jsonl`) or deeper (`workflows/wf_<id>/agent-*.jsonl`).
 * It is part of that session, so its calls count toward `<session>`, not
 * toward a session named after the agent file. `fromSubagentDir` is decided
 * relative to the projects root, so a `subagents` folder above the root never
 * reaches the `lastIndexOf` below.
 */
function sessionIdOf(file: TranscriptFile): string {
  if (file.fromSubagentDir) {
    const segments = file.path.split(sep);
    const at = segments.lastIndexOf('subagents');
    if (at > 0) return segments[at - 1]!;
  }
  return basename(file.path).replace(/\.jsonl$/, '');
}

/**
 * Record `id` in `ids`. Returns false only when the string id is already in
 * `ids`. A missing id always returns true.
 */
function firstSighting(ids: Set<string>, id: unknown): boolean {
  if (typeof id !== 'string' || !id) return true;
  if (ids.has(id)) return false;
  ids.add(id);
  return true;
}

const USER_TYPE_RE = /"type"\s*:\s*"user"/;
const LIMIT_RE = /hit your (\w+) limit.*?resets ([\d:apm.]+)/i;

/**
 * Stream one transcript. Transcripts reach hundreds of megabytes, so lines
 * are read one at a time and never buffered whole.
 *
 * `seen` is shared across every file: a single API response can appear as
 * several transcript lines sharing one message.id, and resumed sessions can
 * duplicate whole transcripts. Both collapse here. `toolUseIds` and
 * `userUuids` and `overloadUuids` do the same for tool calls (by block id),
 * human turns and server overloads (by line uuid), so a duplicated transcript
 * counts them once too. A block or line without an id cannot be matched, so it
 * is always counted.
 *
 * `counts` holds the tool and session counters as Maps. A tool name or a
 * session id can be any string, `__proto__` and `constructor` included, and a
 * plain object would read those from Object.prototype. parseAll turns the Maps
 * into the plain objects of `Signals` once every file is read.
 */
async function parseFile(
  file: TranscriptFile,
  seen: Set<string>,
  out: UsageRecord[],
  signals: Signals,
  limitKeys: Set<string>,
  toolUseIds: Set<string>,
  userUuids: Set<string>,
  overloadUuids: Set<string>,
  counts: { tools: Map<string, number>; sessions: Map<string, number> },
  cutoff: string | undefined,
): Promise<void> {
  const sessionId = sessionIdOf(file);
  const fromSubagent = (line: any): boolean => file.fromSubagentDir || line.isSidechain === true;
  const stream = createReadStream(file.path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    // Signals live on user lines too, so the cheap pre-filter has to let those through.
    const mayHaveUsage = line.includes('"usage"');
    const mayHaveSignal = line.includes('"tool_use"') || USER_TYPE_RE.test(line) || line.includes('isApiErrorMessage');
    if (!mayHaveUsage && !mayHaveSignal) continue;
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    // Claude Code writes usage-wall notices as ASSISTANT lines flagged
    // isApiErrorMessage — not as user lines. Check before branching on type.
    if (parsed?.isApiErrorMessage) {
      const text = messageText(parsed.message);
      const m = text.match(LIMIT_RE);
      if (m) {
        // Local day, not a slice of the UTC string. A wall hit at 21:00 in
        // Los Angeles is 04:00 the next day in UTC, so slicing files it under
        // tomorrow — and the "across N weeks" figure counts these days.
        const day = localDay(parsed.timestamp ?? '');
        // Retries repeat the identical wall message; one (day, kind, reset) is one event.
        // LIMIT_RE ignores case, so the key uses the same lowercased kind that is stored.
        const kind = m[1]!.toLowerCase();
        const key = `${day}|${kind}|${m[2]}`;
        if (!limitKeys.has(key)) {
          limitKeys.add(key);
          signals.limitEvents.push({ day, kind, resets: m[2]! } as LimitEvent);
        }
      } else if (
        /overloaded/i.test(text) &&
        onOrAfter(parsed.timestamp ?? '', cutoff) &&
        firstSighting(overloadUuids, parsed.uuid)
      ) {
        signals.overloads++;
      }
      continue;
    }

    if (parsed?.type === 'user') {
      // Every tool result is also a "user" line. Only lines carrying actual
      // prose are turns a human took, and that is what the metric claims.
      // A subagent's prompt is prose the main agent wrote, not the human.
      if (
        !fromSubagent(parsed) &&
        !parsed.isMeta &&
        isHumanTurn(parsed.message) &&
        onOrAfter(parsed.timestamp ?? '', cutoff) &&
        firstSighting(userUuids, parsed.uuid)
      ) {
        signals.userMessages++;
      }
      continue;
    }

    if (parsed?.type !== 'assistant') continue;

    const inWindow = onOrAfter(typeof parsed.timestamp === 'string' ? parsed.timestamp : '', cutoff);
    for (const block of inWindow ? parsed.message?.content ?? [] : []) {
      if (block?.type !== 'tool_use' || typeof block.name !== 'string') continue;
      if (!firstSighting(toolUseIds, block.id)) continue;
      // Every MCP server would otherwise flood the list with one-off names.
      const name = block.name.startsWith('mcp__') ? 'MCP tool' : block.name;
      counts.tools.set(name, (counts.tools.get(name) ?? 0) + 1);
    }
    const message = parsed.message ?? {};
    const usage = message.usage;
    if (!usage) continue;
    const id: string | undefined = message.id ?? parsed.requestId;
    if (!id || seen.has(id)) continue;
    const model: string = message.model ?? '';
    if (!model || model === '<synthetic>') continue;
    seen.add(id);
    if (inWindow) counts.sessions.set(sessionId, (counts.sessions.get(sessionId) ?? 0) + 1);
    out.push({
      id,
      ts: typeof parsed.timestamp === 'string' ? parsed.timestamp : '',
      model,
      input: num(usage.input_tokens),
      output: num(usage.output_tokens),
      cacheCreate: num(usage.cache_creation_input_tokens),
      cacheRead: num(usage.cache_read_input_tokens),
      project: file.project,
      isSubagent: fromSubagent(parsed),
      skill:
        typeof parsed.attributionSkill === 'string' && parsed.attributionSkill
          ? parsed.attributionSkill
          : null,
    });
  }
}

export async function parseAll(
  files: TranscriptFile[],
  cutoff?: string,
): Promise<{ records: UsageRecord[]; signals: Signals }> {
  const seen = new Set<string>();
  const limitKeys = new Set<string>();
  const toolUseIds = new Set<string>();
  const userUuids = new Set<string>();
  const overloadUuids = new Set<string>();
  const out: UsageRecord[] = [];
  const signals: Signals = { toolCounts: {}, userMessages: 0, limitEvents: [], overloads: 0, sessionCalls: {} };
  const counts = { tools: new Map<string, number>(), sessions: new Map<string, number>() };
  let firstError: unknown;
  let failures = 0;
  for (const file of files) {
    try {
      await parseFile(file, seen, out, signals, limitKeys, toolUseIds, userUuids, overloadUuids, counts, cutoff);
    } catch (error) {
      // A file can vanish or become unreadable between discovery and here (retention
      // pruning, EACCES). One such file must not remove the card. A file that fails
      // mid-stream keeps the records read before the failure.
      if (failures++ === 0) firstError = error;
    }
  }
  // Every file failed and none left a record: the source failed. Resolving empty
  // would report it as a brand-new install. An empty file list resolves empty.
  if (files.length > 0 && failures === files.length && out.length === 0) throw firstError;
  // Object.fromEntries defines each key as an own property, so `__proto__`
  // becomes a key like any other instead of setting the prototype.
  signals.toolCounts = Object.fromEntries(counts.tools);
  signals.sessionCalls = Object.fromEntries(counts.sessions);
  signals.limitEvents.sort((a, b) => a.day.localeCompare(b.day));
  return { records: out, signals };
}
