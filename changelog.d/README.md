# Changelog fragments

A pull request with a change that a user can see adds one file here. It does not edit `CHANGELOG.md`.

Name the file `<slug>.<category>.md`. The category is `added`, `changed`, `deprecated`, `removed`, `fixed` or `security`. The content is one or more bullets. A fragment has no heading line, no code fence and no HTML comment. Use inline code.

For example, `changelog.d/since-future-date.fixed.md` can contain:

```md
- **`--since` rejects a date later than today.** The run prints the "Could not understand --since" message.
```

A release runs `node scripts/changelog-assemble.mjs x.y.z`. The script moves the files into `CHANGELOG.md` and deletes them.
