import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { SOURCES, detectSources, selectSources } from '../../src/sources/index.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixtureHome = join(repo, 'test', 'fixtures', 'claude-code');
const codexHome = join(repo, 'test', 'fixtures', 'codex');

test('every registered source has a unique id', () => {
  const ids = SOURCES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('detection finds an installed source without being asked', () => {
  assert.deepEqual(detectSources(fixtureHome).map((s) => s.id), ['claude-code']);
});

test('detection finds codex under its fixture home', () => {
  assert.deepEqual(detectSources(codexHome).map((s) => s.id), ['codex']);
});

test('--source codex narrows to codex', () => {
  const { sources, error } = selectSources(codexHome, 'codex');
  assert.equal(error, undefined);
  assert.deepEqual(sources.map((s) => s.id), ['codex']);
});

test('a home with nothing installed detects nothing', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'aw-empty-'));
  assert.deepEqual(detectSources(empty), []);
});

test('--source narrows to one source', () => {
  const { sources, error } = selectSources(fixtureHome, 'claude-code');
  assert.equal(error, undefined);
  assert.deepEqual(sources.map((s) => s.id), ['claude-code']);
});

test('--source matches an id in any letter case', () => {
  const { sources, error } = selectSources(codexHome, 'Codex');
  assert.equal(error, undefined);
  assert.deepEqual(sources.map((s) => s.id), ['codex']);
});

test('--source ignores spaces around the id', () => {
  const { sources, error } = selectSources(fixtureHome, ' claude-code ');
  assert.equal(error, undefined);
  assert.deepEqual(sources.map((s) => s.id), ['claude-code']);
});

test('an unknown --source gives the full error with the ids that would have worked', () => {
  const { sources, error } = selectSources(fixtureHome, 'nope');
  assert.deepEqual(sources, []);
  assert.equal(error, 'Unknown --source "nope".\nAvailable: claude-code, codex');
});

test('an unknown --source quotes the value as it was typed', () => {
  const { sources, error } = selectSources(fixtureHome, ' Nope ');
  assert.deepEqual(sources, []);
  assert.equal(error, 'Unknown --source " Nope ".\nAvailable: claude-code, codex');
});

test('--source naming a source that is not installed is not an error', async () => {
  // A fresh, empty home: claude-code is a valid id, there is simply nothing
  // there. Matching it is still not an error — the empty result is the
  // answer, and detecting "nothing on disk" is analyseSource's job, not
  // selectSources's.
  const empty = await mkdtemp(join(tmpdir(), 'aw-empty-'));
  const { sources, error } = selectSources(empty, 'claude-code');
  assert.equal(error, undefined);
  assert.equal(sources.length, 1);
});
