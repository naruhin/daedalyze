# Forms that write: the files come in seconds

- Found by the maintainer in VS Code: in the form for a workflow **Write** stayed off under "Working out the files…". It did turn on, after
  about 16 seconds: a plan loads the harness anew for every change it tries, about ten times in all, and each load of a repository
  together with the user's own configuration asks the disk over 20,000 times.
- A plan and a preview are now one reading of the disk (`readOnce` in `adapter-kit`), and a reading also keeps real paths and links.
  Writing still reads the files anew and refuses if they changed since the preview.
- Measured on this repository with the user's configuration, before and after: list of files 5.9 → 1.4 s, preview 9.7 → 2.3 s, plan of a
  new skill 3.2 → 0.7 s, load at the start 1.1 → 0.7 s. The answers are the same to the byte.
- Not changed: the preview works out the list of files a second time, and `dz optimize` reads anew for each change it measures.
