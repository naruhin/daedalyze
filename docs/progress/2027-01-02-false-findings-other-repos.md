# Fixed: four false findings seen in the repositories of others

- From running `dz lint` and `dz drift` on 24 public repositories (#154, #155, #156, #157).
- **Symlinks checked out as text** (#154). On Windows git writes a symlink it may not make as a small file with the path of its target. The components of
  such files are left out, and `sources/links-as-text` (warn) says so once, with the remedy; `dz drift` says it on stderr. It also shows what was silent before:
  a `.claude/skills` that is such a file means no skill at all for the tools on that machine.
- **OpenCode plugins for both versions** (#155). Comments no longer count, and the default export does: version 2 takes `id` with `setup` or `effect`, version 1
  takes `server` (read in the code of 2.7.0 and 1.19.6, not seen by a run).
- **Words without spaces** (#156): `triggers/short-description` and the likeness in `drift` count the words of Chinese, Japanese and Thai with `Intl.Segmenter`.
- **Stub skills** (#157): a skill, command or agent whose text only points at the file of its counterpart is `same` in `drift` (`stub` in the JSON). When the
  descriptions differ it stays `diverged`, since the model chooses by them.
- Checked: new tests, and 0.6.2 against this version on 21 of the repositories. Only these findings changed; 18 pairs of `wordpress-activitypub` went from
  diverged to same. RedisInsight, written out as git does without symlinks, has one warning instead of four false ones.
- Decision: a link kept as text is known by the file alone (one line without a line end, a path that exists or climbs), not by the git index. Nothing that
  reads a harness runs git so far.
- Left: the remedy was not tried on a machine that lacks the right to make symlinks.
