import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Source } from '../types.js';
import { discover } from './discover.js';
import { parseAll } from './parse.js';

/**
 * Codex CLI: JSONL rollouts under ~/.codex/sessions. A `.jsonl.zst` file is
 * read in case Codex compresses rollouts; this is unverified.
 *
 * Two limits are not verified. `written` is `output_tokens` only: reasoning
 * tokens are believed to sit inside `output_tokens`, so they are not added.
 * The cache subset (`cached_input_tokens` inside `input_tokens`) is unverified
 * too. One call is one `token_count` event whose running total changed, or
 * that has no running total and carries a `last_token_usage`. The
 * first event of a file with a total and no `last_token_usage` emits nothing.
 * The line shapes come from agent-tower's reader
 * (core/src/codex/transcript.rs), not from a captured file.
 */
export const codex: Source = {
  id: 'codex',
  label: 'Codex',
  root(home) {
    const dir = join(home, '.codex', 'sessions');
    return existsSync(dir) ? dir : null;
  },
  notInstalled: 'No Codex sessions found under ~/.codex/sessions.',
  discover,
  parse: parseAll,
  unsupported: ['skills', 'limitEvents'],
};
