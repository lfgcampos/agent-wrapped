# Changelog

Notable changes to this project. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [semantic versioning](https://semver.org/spec/v2.0.0.html).

Each released version needs a section here — the release workflow reads it as the GitHub release body and refuses to publish without one.

## [Unreleased]

### Changed

- **A model id the card does not recognise now reads "other model".** A company proxy name or a Bedrock ARN used to print as it was, so it could reach the share card and from there a public issue. Ids that name a Claude model, such as `claude-opus-5` or a Bedrock id that holds one, are unchanged.
- **Breaking, small: `pruning.atRisk` in `--json` is now `pruning.cause`.** It is `"unset"`, `"disabled"` or `"short"` when history is being deleted, and `null` when it is not. The cards print the same sentences as before.
- **Breaking, small: a `--since` run prints `"disk": null` in `--json`.** The run divided the whole size of each kept file by the window's active days. Those files also hold history from before the window. So `bytesPerDay` was too high. A full run is unchanged.

### Fixed

- **The "SINCE YOUR LAST SNAPSHOT" block no longer prints an arrow between two figures that read the same.** It compared the raw values and printed the rounded ones. So 1.51M against 1.52M written read `1.5M  ↑ from 1.5M`. A row now reads `(unchanged)` when both printed figures are the same text. A row whose printed figures differ still shows its arrow.
- **A `--since` run no longer counts session calls, turns, tool calls or overloads from before the cutoff.** A transcript written inside the window still holds its older lines, and the run counted those lines in the tool counts, the human turns, the overloads and the session calls. So "agent turns for every message you send" divided the window's calls by messages from all days. Each of these figures now counts only lines on or after the cutoff day, for Claude Code and for Codex. A full run is unchanged.
- **A server overload that a transcript repeats is counted once.** A resumed session can duplicate whole transcripts. Tool calls, human turns and usage-limit events were already counted once. An overload line was counted each time. So the "server overloaded" figure of the battle scars and `signals.overloads` in `--json` were too high. Overload lines that share a `uuid` now count once, across all files. A line without a `uuid` still counts each time.
- **"Save as image" no longer revokes the image's URL right after the click.** Some browsers start a download later than the click. In those browsers the PNG could be missing or empty, while the button said "Saved". The page now adds the download link to the document for the click. It revokes the URL 1 second later.
- **The turns line says "1 session" and "longest 1 turn".** Both cards printed the plural nouns for a count of 1, such as "3 sessions · longest 1 turns". A count of 1 now gets the singular noun. Other counts are unchanged.
- **"Days ago" on the "SINCE YOUR LAST SNAPSHOT" line now counts to today.** It counted to the last day with activity. With no work since the snapshot, it read `0 days ago`. One day now reads `1 day ago`.
- **The battle-scars lines say "1 time", not "1 times".** When the usage limit or a server overload happened exactly once, both cards printed "times" beside a count of 1. A count of 2 or more still prints "times".
- **A `--since` run is no longer compared to the last snapshot.** A snapshot always holds full history, so the card set a window total beside a full-history total, and it could warn that days of history were deleted when nothing was. The card of a `--since` run has no "SINCE YOUR LAST SNAPSHOT" block, and its `--json` has `previous` and `delta` set to null. A full run still shows the comparison.
- **A short `cleanupPeriodDays` now gets the retention warning.** The warning waited for 25 days of history. With a value such as 7 or 14, Claude Code deletes transcripts before the history reaches 25 days. So the warning never showed. It now shows once the history is within 5 days of the configured value. When the value is 5 or lower, the warning shows with any history. With no setting it still starts at 25 days.
- **`--since` rejects a date later than today.** A run with `--since 2030-01-01` printed "No activity since 2030-01-01.". That message hid a typo in the date. The run now prints the "Could not understand --since" message. Today's date is still accepted.
- **A `--since` run gives no retention advice.** Its day count covered only the window. Its disk rate divided whole transcript files by the window's days. So the "days of history" warning, the suggested `cleanupPeriodDays` and the cost of a year were wrong. The card of a `--since` run has no retention warning. Its `--json` has `pruning` set to null. A full run still gives the advice.
- **One unreadable Claude Code transcript no longer reports the source as failed when the other transcripts hold no usage.** A transcript can disappear while a run reads the history. When no other transcript held a usage record, the run reported Claude Code as failed. A full run now reports that Claude Code has no usable usage records. A `--since` run reports no activity since the cutoff day. The run still reports a failure when every transcript fails and none gave a record.
- **Tied models, skills and tools rank the same on every machine.** A tie used to break by the runtime's locale. Names that differ in case or accent, such as `Review` and `review`, could then change order between two people with identical usage. Ties now break by character code. That order puts the capital letters A to Z before the small letters, and puts accented letters after `z`.
- **An empty or whitespace-only `--since` or `--source` value says the value is missing.** The inline form with nothing after the `=` used to print `Could not understand --since ""` or `Unknown --source ""`. A value of only spaces, such as `--source ' '`, printed the same kind of error. It now prints the same "needs a value" message as the bare flag with no value, in the spaced and the inline form.
- **agent-wrapped now counts a Claude Code call that has the same id as an earlier message with no real model.** A message with no model, or with the `<synthetic>` model, is not a call. It still claimed its message id. So agent-wrapped skipped a later real call with that id as a duplicate. The card did not count the tokens of that call. Those messages no longer claim an id. Those messages also no longer add to the call count of their session. When a session has only such messages, agent-wrapped no longer counts that session.
- **The HTML card prints its disk figures in the terminal card's format.** Its retention warning always printed the disk size and the daily rate in MB. It printed the cost of a year and of the suggested `cleanupPeriodDays` in GB with one decimal. So a 3 GB history read `3000 MB on disk`. A 50 MB year read `0.1 GB`. The HTML card now prints them as the terminal card does: `3.0 GB` from 1 GB up and whole MB below it. Those figures now read `3.0 GB on disk` and `50 MB`.
- **A `--since` run no longer opens a Codex rollout that is older than the window.** Codex discovery used to open the first line of every rollout, and to decompress a `.jsonl.zst` rollout, before the window filter dropped it. Discovery now checks the last-write time of each rollout first. It skips a rollout last written before the start of the cutoff local day without opening it. A `--since` run on a large Codex history opens fewer files. Its figures stay the same.
- **Claude Code tool names and session ids that match an `Object.prototype` member are now counted.** A tool or session id named `constructor` or `toString` used to get a count that was a string, not a number. A tool or session id named `__proto__` was not counted. Each name now counts like any other.
- **The Claude Code session figures no longer count messages that have no real model.** A message with no model, or with the `<synthetic>` model, is not a call. It still added to its session. So the card's session count and longest session, and `sessionCalls` in `--json`, could be too high. A session with only such messages counted as a session. Those messages no longer count.
- **The snapshot comparison no longer says "(unchanged)" when the previous value was 0.** A streak that went from 0 to 3 days read `3 days  (unchanged)`. It now reads `3 days  ↑ from 0 days`. Only equal values read "(unchanged)".
- **The snapshot comparison says "1 day", not "1 days".** The streak row and the deleted-history warning printed "days" for a count of 1. The warning now also reads "1 day of history was deleted".

## [0.5.0]

### Added

- **Codex is the second agent agent-wrapped reads.** Sessions are read from `~/.codex/sessions` and get their own card beside the Claude Code one; `--source codex` selects it alone. **The reader was built from the format Codex writes, not from a captured session, so treat the Codex numbers as unverified until it has been checked against a real file** ([#3](https://github.com/lfgcampos/agent-wrapped/issues/3) stays open for that). Tokens written count `output_tokens` only, cached input is read as part of input, and a `.jsonl.zst` rollout is read when this Node has zstd. Codex declares `skills` and `limitEvents` as unsupported, so the card omits those sections rather than printing `0%`. Repository names stay out of the card and out of `--json`.

### Changed

- **Breaking, small: with two sources, a home with neither agent prints "not installed" for both Claude Code and Codex**, instead of one "No Claude Code transcripts found" line.
- **`--json` gains a `codex` key under `sources`**, and a default run writes a second snapshot, `YYYY-MM-DD.codex.json`, next to the Claude Code one.
- **`--since Nm` counts calendar months, not 30-day blocks.** `--since 12m` now starts on the same date one year back; before, it reached back 360 days. For a window of 6 months or more the cutoff moves 1 to 5 days earlier, so figures for an `Nm` window can grow a little.
- **The "only Claude Code" wording is gone** from `--help`, the package description, `docs/llms.txt` and the website FAQ, and `--help` no longer says older transcripts are "never opened" under `--since` (Codex opens each file's first line).

### Fixed

- **Subagent transcripts count as part of their parent session.** The session count and the longest-session figure counted each file under `<session>/subagents/` as a session of its own. On one real `~/.claude` the card said 3,725 sessions and now says 2,197. Transcripts nested deeper, under `subagents/workflows/wf_<id>/`, are handled too.
- **Repeated transcript lines count once.** Session calls are counted once per message id, and tool calls and human turns once per block or line id, so a resumed or duplicated transcript no longer inflates "agent turns per message". A usage-limit wall that retries with a kind differing only in case is counted once.
- **`--since` rejects more bad values.** It rejects a zero-length window, an impossible date such as `2026-02-31`, and a window too large for a date (which used to crash in the pipeline). The file pre-filter uses the same local-day cutoff as the record filter, the year is padded so a cutoff before year 1000 still filters, and the parser's raw-text pre-filter accepts JSON with spaces after colons.
- **Flags that need a value say so.** `--since` and `--source` with no value report the missing value instead of swallowing the next flag.
- **The session median averages the two middle sessions** when the count is even, and ties between models or skills break by name.
- **Repositories whose names contain `-worktree-` stay their own project**, and the `open` hint quotes the card path when it contains a space.
- **`--help` says a run with `--since` saves no snapshot.**

## [0.4.0]

### Fixed

- **A usage-wall notice is filed under the local day, not a slice of the UTC string.** `LimitEvent.day` came from `timestamp.slice(0, 10)`, so a wall hit at 21:00 in Los Angeles was recorded as the next day — and that day feeds the "across N weeks" figure in `BATTLE SCARS`. This was the one place in the codebase still doing the UTC string slicing that CONTRIBUTING forbids, and the reason the rule exists: it broke streaks once already.
- **Tool ties break by name rather than by filesystem order.** `toolShares` sorted on call count alone, so tools with equal counts kept their insertion order — which comes from `discover()`'s `readdir` walk. Two people with identical usage could see a different fourth tool in `WHAT YOU REACH FOR` depending on their filesystem. The top-four cut now depends only on the work.
- **The FAQ rich result is no longer at risk from a drifted apostrophe.** `docs/index.html` carries every FAQ answer twice — visible prose and a JSON-LD `FAQPage` block — and Google drops the rich result when they disagree. One question used a curly apostrophe in the heading and a straight one in the structured copy. A new test now compares all of them, decoding entities first so legitimate typography like `&nbsp;` is not reported as a difference.

### Added

- **agent-wrapped is no longer Claude-Code-only.** The reader sits behind a `Source` interface, and every agent found on your machine is read without a flag — detection, not configuration. Claude Code is the only implementation today; Codex and Cursor are [#3](https://github.com/lfgcampos/agent-wrapped/issues/3) and [#4](https://github.com/lfgcampos/agent-wrapped/issues/4).
- **`--source <id>`** restricts a run to one agent. Without it, every agent found on the machine is read.
- **Sources declare what they cannot know.** A source without cache accounting or skill attribution lists those fields in `unsupported`, and the card omits those sections rather than printing `0%`, which would read as "you never hit cache" rather than "this cannot be known here".

### Changed

- **Breaking: `--json` now keys its output by source id** — `{ "sources": { "claude-code": { … } } }` — with one shape whether you have one agent installed or three. A successful source carries `label`, `unsupported`, `stats`, `rhythm`, `signals`, `disk`, `pruning`, `previous`, `delta`; a failed one carries `label`, `reason` (`not-installed`, `failed`, `no-records` or `empty-window`) and that reason's own detail (`files`, or `cutoff`). Any figure the source listed in `unsupported` is `null`, never the `0` the generic pipeline computed for it — `cache` nulls `stats.cacheShare`; `subagents` nulls `stats.subagentCallShare` and `stats.subagentWrittenShare`; `skills` nulls `stats.skillAttributedShare`, `stats.distinctSkills`, `stats.topSkills` and `stats.topFourSkillShare`; `limitEvents` nulls `signals.limitEvents` and `signals.overloads`. The keys are always present, so the shape does not change with the source; `null` rather than `0` or `[]` because a zero or an empty list is what a real measurement of none looks like, and this is not one. **This breaks every existing consumer once — read `.sources["claude-code"].stats` where you used to read `.stats`.** `--json` always prints valid, parseable JSON, including when every source fails; the terminal and `--html` fall back to prose in that case, deliberately.
- **Snapshots are now named `YYYY-MM-DD.<source>.json`.** An existing bare `YYYY-MM-DD.json` still loads and is read as Claude Code's; nothing is migrated or rewritten.
- `Retention` split into a generic `Disk` and a Claude-Code-specific `Pruning`, so an agent with no retention setting can still report its disk footprint. Visible in `--json` only.

## [0.3.0]

### Added

- **Which model did the writing.** The card names the model most of your words came from, as a share of all tokens written, next to how many models you used at all. The model was already on every transcript record and was being discarded before it reached the card. Ids are normalised to the name a person would say — `claude-sonnet-4-5-20250929` becomes `Sonnet 4.5` — and two context tiers of one model (`claude-opus-5` and `claude-opus-5[1m]`) count as one model rather than two. Two naming eras are in play and they order the parts oppositely, so the family is read as the first non-numeric segment rather than by position; an id that still does not parse is printed as it arrived, because a wrong model name is worse than a raw one.
- **Day coverage in the header.** `33 ACTIVE DAYS` became `33 OF 41 DAYS ACTIVE` — the same figure, against the span it was measured over. For most people that span is their retention window rather than a period they chose, which is why the window itself is printed on the same line.
- **Longest unbroken stretch**, on the rhythm line: the longest run of calls with no pause over 30 minutes in it, as `5h 48m at a stretch`. Deliberately *not* the span of a session. Claude Code resumes sessions, so one session id can cover days of wall clock with a weekend in the middle, which measures bookkeeping rather than work.
- **Both new figures are recorded in snapshots**, so a later run can show them moving. They are optional fields on the existing version 1 snapshot rather than a version 2, because `loadPrevious` accepts version 1 only — bumping it would discard every snapshot already on disk. A delta against a snapshot written before these fields omits those rows instead of inventing them.

### Changed

- **`detectRetention` no longer measures the history window itself.** It reads the span `computeStats` already computed, so the "N days of history" in the retention warning and the day coverage in the header cannot drift apart.

## [0.2.0]

### Added

- **The terminal card names itself.** One line at the foot of the card reads `agent-wrapped.dev`. A screenshot loses every link around it, and that line is what tells the next reader what they are looking at. It is a printed string, not a network call — the no-telemetry rule is unchanged.
- **Machine-readable documentation.** agent-wrapped.dev now serves `/index.md` (the whole page as Markdown), `/llms.txt`, `/robots.txt` and `/sitemap.xml`, and the page carries `SoftwareApplication` and `FAQPage` structured data. An agent asked about Claude Code usage statistics can fetch plain text instead of scraping 13 KB of inline CSS.
- **A questions section** on agent-wrapped.dev, answering where Claude Code keeps its transcripts, how long it keeps them, how to change `cleanupPeriodDays`, and how the card differs from `/insights`.
- **npm keywords went from seven to eighteen**, adding the terms people actually search — `anthropic`, `agent`, `token-usage`, `analytics`, `year-in-review`.

## 0.1.3 — never released

`package.json` was bumped to 0.1.3 and `v0.1.3` was tagged and pushed, but nothing was published: npm went from 0.1.2 straight to 0.2.0.

The release run failed at *Extract release notes from CHANGELOG*, because there was no `## [0.1.3]` section for it to find, and every step after it — test, build, publish — was skipped. The tag was deleted afterwards, leaving `package.json` naming a version that existed nowhere else.

The commit behind the bump (37e12bd) is the same one that introduced this file, `release-notes.mjs` and that very check. It changed only release tooling and touched nothing under `src/`, so the artefact would have been byte-identical to 0.1.2 in any case.

Recorded rather than quietly renumbered, because the mechanism is the useful part: the gate worked exactly as designed and still cost a stranded version number and a deleted tag, purely because it could not run until a tag already existed. CI now runs the same check on every pull request, where a missing section is a red build instead of a cleanup job, and releasing is driven by the version in `package.json` rather than by a hand-pushed tag, so there is no longer a second step to skip. Publishing waits on an approval, so a merge asks rather than ships.

## [0.1.2]

### Added

- **Shareable image.** The `--html` card now has a **Save as image** button that renders a 1200×630 PNG in your browser and saves it locally. Nothing is uploaded — the image is drawn on a canvas and saved through an object URL, and only aggregate numbers ever reach the page.

### Changed

- **The HTML card is written to `~/.agent-wrapped/card.html`** instead of a system temp path. Everything the tool writes now lives in one directory you can find again. If you scripted the old temp path, update it; the stale file is harmless and your OS will clear it.

### Fixed

- **The "open it with" hint was macOS-only.** Linux and Windows users were told to run `open`, which does not exist there. It now prints `xdg-open` or `start` as appropriate.

## [0.1.1]

### Fixed

- Package metadata: `homepage` now points at <https://agent-wrapped.dev>.

### Notes

- First release published through GitHub Actions with npm trusted publishing, so this is the first build carrying a provenance attestation. No functional change to the tool itself.

## [0.1.0]

Initial release.

### Added

- A wrapped card for how you work with Claude Code, read from your own transcripts: read:write ratio, cache share, subagent split, repo concentration, skill mix, tool mix, turn depth, streaks and rhythm, and usage-limit hits.
- `--since` to limit the window, which is also faster than a full run because transcripts older than the cutoff are never opened.
- `--html` for a self-contained page, `--json` for raw stats.
- Snapshots: each full run saves a ~1 KB summary to `~/.agent-wrapped/snapshots/` and compares against the previous one, so you can keep a year of history without keeping a year of transcripts.
- A size-aware retention warning that measures your own growth rate rather than telling everyone to keep a year of transcripts.

[Unreleased]: https://github.com/lfgcampos/agent-wrapped/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/lfgcampos/agent-wrapped/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/lfgcampos/agent-wrapped/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/lfgcampos/agent-wrapped/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/lfgcampos/agent-wrapped/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/lfgcampos/agent-wrapped/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/lfgcampos/agent-wrapped/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/lfgcampos/agent-wrapped/releases/tag/v0.1.0
