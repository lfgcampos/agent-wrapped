# agent-wrapped

A wrapped card for how you actually work with Claude Code — read from your own transcripts, rendered on your own machine, sent nowhere.

```sh
npx @lfgcampos/agent-wrapped
```

Node 22 or newer. No install, no account, no config.

- Website: <https://agent-wrapped.dev>
- Source: <https://github.com/lfgcampos/agent-wrapped>
- Package: <https://www.npmjs.com/package/@lfgcampos/agent-wrapped>
- Licence: MIT

## What it prints

```
  CLAUDE CODE · 33 OF 41 DAYS ACTIVE        2026-07-16 → 2026-08-25

         394 : 1
         tokens read for every token written

  4-day streak · longest 18 · 5h 48m at a stretch · you work most at 3pm
  ▂▂▂▅▅▁▁▁▁▁▁▂▁▁▂█▆▇▃▄▅▆▆▃   19% of your writing is weekend work
  00                      23

   98%   of what it read was cache — the same context, re-sent
   42%   of your calls were subagents…
    6%   …but they wrote only that share of the words
   58%   of your writing went to 3 of your 19 repos
   96%   of your writing came from Opus 5, of 4 models you used

  WHAT YOU REACH FOR                (% of 49,566 tool calls)
  ██████████████  62%  Bash
  ███░░░░░░░░░░░  14%  Read
  ██░░░░░░░░░░░░  13%  Edit
  █░░░░░░░░░░░░░   4%  Write

  15.2 agent turns for every message you send · 733 sessions, longest 1,284 turns

  BATTLE SCARS
     4   times you hit the usage limit, across 3 weeks
    14   times the server was overloaded on you
```

## Options

| Flag | What it does |
|---|---|
| `--since <window>` | Limit to a window: `30d`, `12w`, `6m`, or a date like `2026-08-01`. Faster than a full run — files older than the cutoff are skipped. |
| `--source <id>` | Read only one agent, e.g. `claude-code`. Without it, every agent found on the machine is read — detection, not configuration. |
| `--html` | Write a self-contained page to `~/.agent-wrapped/card.html`, with a Save-as-image button that renders a 1200×630 PNG in your browser. |
| `--json` | Print the raw stats, for your own charts. |
| `--no-save` | Skip writing this run's snapshot. |
| `--version`, `-v` | Print the version. |
| `--help`, `-h` | Print help. |

## What each number divides by

Every percentage names its denominator, because the same figure can be honest two different ways.

| Number | Divided by |
|---|---|
| read:write ratio | every context token read (fresh input + cache writes + cache reads), over tokens written |
| cache share | cache reads over *all context read* — not over all tokens |
| subagent shares | calls over all calls; written tokens over all written tokens. Reported as a pair on purpose: subagents read heavily and write little |
| repo concentration | tokens written in your top 3 repos over all tokens written |
| model share | tokens written by that model over all tokens written. Two context tiers of one model (`claude-opus-5` and `claude-opus-5[1m]`) are one model, not two |
| skill percentages | tokens written inside that skill over tokens written inside *any* skill |
| tool mix | calls to that tool over all tool calls |
| streak | consecutive local calendar days with activity; "current" only if it reaches today or yesterday |
| day coverage | active days over the span from your first to your last active day, inclusive — the "33 of 41" in the header |
| longest stretch | the longest run of calls with no pause over 30 minutes in it. Deliberately *not* the span of a session: Claude Code resumes sessions, so one session id can cover days of wall clock with a weekend in the middle |
| omitted sections | a source that cannot know a figure omits it rather than printing zero — an absent panel means "not knowable here", never "none" |

Skill, repo and model shares are weighted by tokens written, not total tokens. Totals are dominated by cache reads, which would flatten everything to roughly the same value.

There are no costs or currency figures anywhere, deliberately. Pricing local usage at API rates values a behaviour that only exists *because* it is not billed that way, so the number would be fiction rather than a saving.

## Questions

### How do I see my Claude Code usage statistics?

Run `npx @lfgcampos/agent-wrapped` in a terminal. It reads the transcripts Claude Code already keeps on your machine and prints a summary card — token read:write ratio, cache share, subagent share, model mix, tool mix, session counts, streaks and your hourly rhythm. Nothing is uploaded and no model is called, so it returns in seconds.

### Where does Claude Code store its transcripts and conversation history?

In `~/.claude/projects`, as JSONL files — one directory per project, one file per session. Your settings, including retention, live in `~/.claude/settings.json`. Codex keeps its sessions in `~/.codex/sessions`. Those are the only three paths agent-wrapped reads, all read-only.

### How long does Claude Code keep transcripts?

About 30 days by default, after which older transcripts are deleted. The setting is `cleanupPeriodDays` in `~/.claude/settings.json`. Most people therefore have a month of history rather than a year, which is why agent-wrapped warns you before that window closes on data you have not summarised yet.

### How do I stop Claude Code from deleting my history?

Raise `cleanupPeriodDays` in `~/.claude/settings.json`. It is not free: a heavy user writes roughly 25 MB of transcripts a day, so a full year is around 9 GB. agent-wrapped measures *your* growth rate and suggests a horizon that fits, showing what a year would actually cost so you can overrule it knowingly. Changing the setting only affects data from now on — anything already deleted is gone.

The cheaper alternative is to keep the 30-day default and run agent-wrapped monthly. Each run saves a ~1 KB snapshot to `~/.agent-wrapped/snapshots/`, so years of history cost under a megabyte. Snapshots live outside `~/.claude` deliberately, so the very cleanup this tool warns about cannot delete the record kept to survive it.

### Is there a Claude Code Wrapped?

Not an official one. agent-wrapped is a third-party, MIT-licensed CLI that builds the equivalent from the transcripts already on your disk, at any time of year rather than once each December.

### Does agent-wrapped send my data anywhere?

No. There are no network calls at all — no server, no account, no analytics, no version check — and zero runtime dependencies, so there is no third-party code in the package. It is under three thousand lines of TypeScript; you can read `src/` and confirm both claims yourself.

Your repository names are never rendered, never logged, and never written to `--json`. They are used as grouping keys and discarded before anything is displayed, so a screenshot of the card is safe to post.

### How is this different from Claude Code's `/insights`?

They answer different questions. `/insights` asks a model to write a narrative about what it was *like* working with Claude — friction, satisfaction, interruptions. It costs tokens and takes time. agent-wrapped answers *what does my usage look like as a number*, deterministically and instantly, with no model call, in a form you can share.

### Does it work with Cursor, Codex, or other coding agents?

Codex is supported and Cursor is not yet. Codex sessions are read from ~/.codex/sessions as a second source, but the reader was built from the format Codex writes and has not been checked against a real session file, so treat its numbers as unverified. Cursor support is tracked as [issue 4](https://github.com/lfgcampos/agent-wrapped/issues/4), not something to file a new issue for.

### What are the requirements?

Node 22 or newer. Tested on Node 22, 24 and 26, on Linux, macOS and Windows. Day boundaries are computed in your local timezone, which is easy to get wrong, so the tests build their dates from local times and do not depend on the timezone they run in. CI runs in its default timezone only.

## Author

Lucas Campos — [Substack](https://lfgcampos.substack.com) · [LinkedIn](https://www.linkedin.com/in/lfgcampos/) · [GitHub](https://github.com/lfgcampos)
