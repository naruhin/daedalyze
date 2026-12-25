# A custom harness in the home directory (I10)

- `root: ~/.ai` of a custom source. Two conditions, both explicit: the config names it, and the user layer is read
  (`--user`). Otherwise `sources/home-not-read` tells; the directory is not even listed.
- `detect` of the adapter contract takes the layers (optional), so that a source in the home directory alone is found.
- The config of a cloned repository may name any path, so the adapter refuses the home directory as a whole and the
  places of `isSensitiveHomePath`, which now also has keys of other programs (`.ssh`, `.aws`, `.config/gh`, ...).
  `walkLinked` checks the path behind each link.
- `linkReferences` knows `~/` and `$HOME/`, and reads instructions of the user and managed layers when there is something
  in the home directory to point at. They get no edges into the repository.
- `shellReadPaths` gives `~/...` paths. The trace versions were raised on this branch already.
- Advice is milder than for the repository: other repositories may use the same files.
- Found on the way: drift paired every instruction of the user layer with `~/.claude/CLAUDE.md`; `instructed` ones are
  now matched by their directory.
- Left: an example config per layout.
