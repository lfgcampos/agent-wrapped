import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const scripts = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts');
const assemble = join(scripts, 'changelog-assemble.mjs');

const URL = 'https://github.com/o/r';

function changelog(unreleased = ''): string {
  return `# Changelog

Intro.

## [Unreleased]
${unreleased}
## [0.5.0]

### Added

- Old.

[Unreleased]: ${URL}/compare/v0.5.0...HEAD
[0.5.0]: ${URL}/compare/v0.4.0...v0.5.0
`;
}

async function repo(log: string, fragments?: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'aw-assemble-'));
  await writeFile(join(dir, 'CHANGELOG.md'), log);
  if (fragments) {
    await mkdir(join(dir, 'changelog.d'));
    for (const [name, text] of Object.entries(fragments)) {
      await writeFile(join(dir, 'changelog.d', name), text);
    }
  }
  return dir;
}

const run = (dir: string, ...args: string[]) => exec(process.execPath, [assemble, ...args], { cwd: dir });
const read = (dir: string) => readFile(join(dir, 'CHANGELOG.md'), 'utf8');
const list = async (dir: string) => (await readdir(join(dir, 'changelog.d'))).sort();

test('moves Unreleased text and fragments into a new section, grouped and ordered', async () => {
  const dir = await repo(changelog('\n### Fixed\n\n- Kept fix.\n\n### Added\n\n- Kept add.\n'), {
    'z.added.md': '- Z add.\n',
    'b.added.md': 'B add,\nwrapped.\n',
    's.security.md': '- Sec.\n- Sec two.\n',
    'f.fixed.md': '- F fix.\n',
    'r.removed.md': '- Gone.\n',
    'd.deprecated.md': '- Dep.\n',
    'c.changed.md': '- Chg.\n',
    'README.md': 'Not a fragment.\n',
    '.DS_Store': 'junk',
  });
  await run(dir, '0.6.0');

  assert.equal(
    await read(dir),
    `# Changelog

Intro.

## [Unreleased]

## [0.6.0]

### Added

- Kept add.
- B add,
  wrapped.
- Z add.

### Changed

- Chg.

### Deprecated

- Dep.

### Removed

- Gone.

### Fixed

- Kept fix.
- F fix.

### Security

- Sec.
- Sec two.

## [0.5.0]

### Added

- Old.

[Unreleased]: ${URL}/compare/v0.6.0...HEAD
[0.6.0]: ${URL}/compare/v0.5.0...v0.6.0
[0.5.0]: ${URL}/compare/v0.4.0...v0.5.0
`,
  );
  assert.deepEqual(await list(dir), ['.DS_Store', 'README.md']);

  const notes = await exec(process.execPath, [join(scripts, 'release-notes.mjs'), '0.6.0'], { cwd: dir });
  assert.match(notes.stdout, /^### Added\n\n- Kept add\.\n- B add, wrapped\.\n- Z add\.\n\n### Changed/);
  assert.match(notes.stdout, /- Sec two\.\n$/);
});

test('keeps Unreleased text that has no ### heading', async () => {
  const dir = await repo(changelog('\nA note about the release.\n\n- Loose bullet.\n'));
  await run(dir, '0.6.0');
  assert.match(
    await read(dir),
    /## \[Unreleased\]\n\n## \[0\.6\.0\]\n\nA note about the release\.\n\n- Loose bullet\.\n\n## \[0\.5\.0\]/,
  );
});

const refusals: [string, string, string, Record<string, string>, RegExp][] = [
  ['a bad version', 'v0.6.0', changelog(), { 'a.added.md': 'x' }, /usage/],
  ['a version that exists', '0.5.0', changelog(), { 'a.added.md': 'x' }, /already has[^]*--append/],
  ['a heading line', '0.6.0', changelog(), { 'a.added.md': '- x\n\n## Docs\n' }, /a\.added\.md.*heading/],
  ['an indented heading line', '0.6.0', changelog(), { 'a.added.md': '  # Title\n  x\n' }, /heading/],
  ['a heading after a fence on a bullet line', '0.6.0', changelog(), { 'a.added.md': '- ```\n  a\n  ```\n# T\n' }, /code fence or an HTML comment/],
  ['only an HTML comment', '0.6.0', changelog(), { 'a.added.md': '- <!-- todo\nlater -->\n* \n+\n' }, /code fence or an HTML comment/],
  ['a fenced heading in a bullet', '0.6.0', changelog(), { 'a.added.md': '- x\n\n  ```md\n## Docs\n  ```\n' }, /code fence/],
  ['a heading after an inline triple backtick span', '0.6.0', changelog(), { 'a.added.md': '- Use ```--x``` here.\n## Oops\n' }, /code fence/],
  ['a heading after a 4-backtick block', '0.6.0', changelog(), { 'a.added.md': '- x\n\n  ````\n  ```\n  ````\n## Oops\n' }, /code fence/],
  ['an unclosed fence', '0.6.0', changelog(), { 'a.added.md': '- x\n\n  ```\n  a\n' }, /code fence/],
  ['a ~~~ fence', '0.6.0', changelog(), { 'a.added.md': '- x\n\n  ~~~\n  a\n  ~~~\n' }, /code fence/],
  ['a comment before a bullet', '0.6.0', changelog(), { 'a.added.md': '<!-- note -->\n- x\n' }, /HTML comment/],
  ['an unclosed comment', '0.6.0', changelog(), { 'a.added.md': '<!-- todo\n' }, /HTML comment/],
  ['only bullet markers', '0.6.0', changelog(), { 'a.added.md': '- - \n' }, /a\.added\.md is empty/],
  ['a dot file named as a fragment', '0.6.0', changelog(), { '.x.added.md': 'x' }, /\.x\.added\.md is not a fragment/],
  ['no Unreleased heading', '0.6.0', '# Changelog\n', { 'a.added.md': 'x' }, /no "## \[Unreleased\]"/],
  ['nothing to release', '0.6.0', changelog('\n### Added\n'), { 'README.md': 'x' }, /Nothing to release/],
  ['an unknown category', '0.6.0', changelog(), { 'a.added.md': 'x', 'b.feature.md': 'x' }, /b\.feature\.md/],
  ['a name with no category', '0.6.0', changelog(), { 'added.md': 'x' }, /added\.md/],
  ['an empty fragment', '0.6.0', changelog(), { 'a.added.md': 'x', 'b.fixed.md': ' \n- \n' }, /b\.fixed\.md is empty/],
  ['an unknown ### heading', '0.6.0', changelog('\n### Docs\n\n- D.\n'), { 'a.added.md': 'x' }, /### Docs/],
  [
    'no Unreleased link',
    '0.6.0',
    '## [Unreleased]\n',
    { 'a.added.md': 'x' },
    /\[Unreleased\]: .*link/,
  ],
];

for (const [name, version, log, fragments, message] of refusals) {
  test(`refuses ${name} and changes no file`, async () => {
    const dir = await repo(log, fragments);
    await assert.rejects(run(dir, version), message);
    assert.equal(await read(dir), log);
    assert.deepEqual(await list(dir), Object.keys(fragments).sort());
  });
}

test('--check lists each fragment and badly named entry, and changes nothing', async () => {
  const dir = await repo(changelog(), { '.y.fixed.md': 'x', 'a.added.md': 'x', 'oops.txt': 'x', 'README.md': 'x' });
  await assert.rejects(run(dir, '--check'), (error: { stderr: string }) => {
    assert.match(error.stderr, /<x\.y\.z> --append/);
    assert.match(error.stderr, /changelog\.d\/a\.added\.md\n.*changelog\.d\/oops\.txt/);
    assert.match(error.stderr, /changelog\.d\/\.y\.fixed\.md/);
    assert.doesNotMatch(error.stderr, /README/);
    return true;
  });
  assert.equal(await read(dir), changelog());
  assert.deepEqual(await list(dir), ['.y.fixed.md', 'README.md', 'a.added.md', 'oops.txt']);
});

test('--check passes with no fragment, with or without changelog.d', async () => {
  await run(await repo(changelog()), '--check');
  await run(await repo(changelog(), { 'README.md': 'x', '.keep': '' }), '--check');
});

test('turns * and + bullets into - bullets, after the common indent is removed', async () => {
  const dir = await repo(changelog(), {
    'a.added.md': '* One.\n* Two.\n',
    'b.added.md': '  + Three.\n    more.\n',
  });
  await run(dir, '0.6.0');
  assert.ok((await read(dir)).includes('### Added\n\n- One.\n- Two.\n- Three.\n  more.\n'));
});

const released = `## [Unreleased]

### Fixed

- Unreleased fix.

## [0.6.0]

### Fixed

- Old fix.

## [0.5.0]

- Old.

[Unreleased]: ${URL}/compare/v0.6.0...HEAD
[0.6.0]: ${URL}/compare/v0.5.0...v0.6.0
`;

test('--append merges fragments and Unreleased text into the existing section', async () => {
  const dir = await repo(released, { 'late.fixed.md': '- Late fix.', 'late.added.md': '- Late add.' });
  await run(dir, '0.6.0', '--append');
  assert.equal(
    await read(dir),
    released.replace(
      /## \[Unreleased\][^]*(?=## \[0\.5\.0\])/,
      '## [Unreleased]\n\n## [0.6.0]\n\n### Added\n\n- Late add.\n\n### Fixed\n\n- Old fix.\n- Unreleased fix.\n- Late fix.\n\n',
    ),
  );
  assert.deepEqual(await list(dir), []);
});

const appendRefusals: [string, string, string, Record<string, string>, RegExp][] = [
  ['a missing section', '0.7.0', released, { 'a.added.md': 'x' }, /no "## \[0\.7\.0\]" section/],
  ['an older version', '0.5.0', released, { 'a.added.md': 'x' }, /compare from v0\.5\.0/],
  ['nothing to add', '0.5.0', changelog(), {}, /Nothing to add/],
];

for (const [name, version, log, fragments, message] of appendRefusals) {
  test(`--append refuses ${name} and changes no file`, async () => {
    const dir = await repo(log, fragments);
    await assert.rejects(run(dir, version, '--append'), message);
    assert.equal(await read(dir), log);
    assert.deepEqual(await list(dir), Object.keys(fragments));
  });
}
