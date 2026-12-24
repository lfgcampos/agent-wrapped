// Move the fragments in changelog.d/ and the text under [Unreleased] into a new
// CHANGELOG.md version section. `--append` adds them to a section that exists.
// `--check` fails while a fragment is left.
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

const CATEGORIES = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];
const FRAGMENT = new RegExp(`^.+\\.(${CATEGORIES.join('|')})\\.md$`);

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

function entries() {
  try {
    return readdirSync('changelog.d', { withFileTypes: true })
      .filter((e) => e.name !== 'README.md' && (!e.name.startsWith('.') || FRAGMENT.test(e.name)))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

const trimBlankLines = (lines) => lines.join('\n').replace(/^\s*\n/, '').trimEnd();

function readFragment(path) {
  let lines = trimBlankLines(readFileSync(path, 'utf8').split(/\r?\n/)).split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
  lines = lines.map((l) => l.slice(indent));

  const banned = lines.find((l) => /```|~~~|<!--/.test(l));
  if (banned !== undefined) fail(`${path} has a code fence or an HTML comment: "${banned}". Use inline code, and no comment.`);
  const heading = lines.find((l) => /^#{1,6}\s/.test(l));
  if (heading !== undefined) fail(`${path} has a heading line: "${heading}". A fragment has no heading line.`);
  if (!lines.join('\n').replace(/^\s*([-*+](\s+|$))+/gm, '').trim()) fail(`${path} is empty.`);

  const bullet = /^[-*+]\s/.test(lines[0]);
  return bullet ? lines.map((l) => l.replace(/^[*+](?=\s)/, '-')).join('\n') : `- ${lines.join('\n  ')}`;
}

const [version, flag] = process.argv.slice(2);
const append = flag === '--append';

if (version === '--check') {
  const left = entries().map((e) => `  changelog.d/${e.name}`);
  if (left.length) {
    fail(
      `Unassembled changelog fragments:\n${left.join('\n')}\n` +
        'For a new release, run node scripts/changelog-assemble.mjs <x.y.z>.\n' +
        'When CHANGELOG.md has the section and the version is not published, run node scripts/changelog-assemble.mjs <x.y.z> --append.',
    );
  }
  process.exit(0);
}

if (!/^\d+\.\d+\.\d+$/.test(version ?? '') || (flag !== undefined && !append)) {
  fail('usage: node scripts/changelog-assemble.mjs <x.y.z> [--append] | --check', 2);
}

const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
const heading = `## [${version}]`;
if (!append && lines.some((l) => l.startsWith(heading))) {
  fail(`CHANGELOG.md already has a "${heading}" section. To add late fragments to an unpublished version, use --append.`);
}
const start = lines.findIndex((l) => l.startsWith('## [Unreleased]'));
if (start === -1) fail('CHANGELOG.md has no "## [Unreleased]" heading.');

const link = lines.findIndex((l) => l.startsWith('[Unreleased]: '));
const [, compare, previous] = lines[link]?.match(/^\[Unreleased\]: (.*\/compare\/)v(\d+\.\d+\.\d+)\.\.\.HEAD\s*$/) ?? [];
if (!previous) fail('CHANGELOG.md has no "[Unreleased]: .../compare/vX.Y.Z...HEAD" link.');

// Fences are not parsed: a fragment cannot contain one, and release-notes.mjs also cuts at any `## ` line.
function sectionEnd(from) {
  const next = lines.findIndex((l, i) => i > from && l.startsWith('## '));
  if (next !== -1) return next;
  return link > from ? link : lines.length;
}
const end = sectionEnd(start);

let target = -1;
if (append) {
  target = lines.findIndex((l, i) => i >= end && l.startsWith(heading));
  if (target === -1) fail(`CHANGELOG.md has no "${heading}" section to append to.`);
  if (previous !== version) fail(`[Unreleased] does not compare from v${version}. Append only to the latest version.`);
}

/** The text of one section, split by category. `''` holds the text above the first heading. */
function parse(from, to) {
  const blocks = new Map(['', ...CATEGORIES].map((c) => [c, []]));
  let current = blocks.get('');
  for (const line of lines.slice(from + 1, to)) {
    const sub = line.match(/^###\s+(.*?)\s*$/);
    if (!sub) {
      current.push(line);
      continue;
    }
    current = blocks.get(sub[1].toLowerCase());
    if (!current) fail(`Unknown heading in CHANGELOG.md: "${line}". Use one of: ${CATEGORIES.join(', ')}.`);
    // A blank line must separate the blocks of a repeated heading.
    if (current.length) current.push('');
  }
  return new Map([...blocks].map(([c, block]) => [c, [trimBlankLines(block)].filter(Boolean)]));
}

const pending = parse(start, end);
const fragments = entries();
for (const entry of fragments) {
  const category = entry.isFile() && !entry.name.startsWith('.') && entry.name.match(FRAGMENT)?.[1];
  if (!category) {
    fail(`changelog.d/${entry.name} is not a fragment. Name it <slug>.<category>.md, with no dot at the start, with one of: ${CATEGORIES.join(', ')}.`);
  }
  pending.get(category).push(readFragment(`changelog.d/${entry.name}`));
}
if (![...pending.values()].some((block) => block.length)) {
  fail(`Nothing to ${append ? 'add' : 'release'}: [Unreleased] and changelog.d/ are empty.`);
}

const existing = append ? parse(target, sectionEnd(target)) : new Map();
const sections = [];
for (const [category, added] of pending) {
  const block = [...(existing.get(category) ?? []), ...added];
  if (!block.length) continue;
  if (category) sections.push(`### ${category[0].toUpperCase()}${category.slice(1)}`);
  sections.push(block.join(category ? '\n' : '\n\n'));
}
const body = sections.join('\n\n');

// The later part of the file is changed first, so the earlier indexes stay valid.
if (append) {
  lines.splice(target + 1, sectionEnd(target) - target - 1, '', body, '');
  lines.splice(start + 1, end - start - 1, '');
} else {
  lines.splice(link, 1, `[Unreleased]: ${compare}v${version}...HEAD`, `[${version}]: ${compare}v${previous}...v${version}`);
  lines.splice(start + 1, end - start - 1, '', heading, '', body, '');
}
writeFileSync('CHANGELOG.md', lines.join('\n'));
for (const entry of fragments) unlinkSync(`changelog.d/${entry.name}`);
