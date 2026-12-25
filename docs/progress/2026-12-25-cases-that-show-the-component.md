# Cases that show what a component adds

First runs on real code: the skill `documentation-and-adrs` of `addyosmani/agent-skills` on `http-party/http-server`.

- A pilot of 6 runs ($0.66): three cases passed with the skill and without it. The requests spelled out what the skill would
  add (the rejected alternatives, the reasons, the status), so any agent had it in the result.
- The prompt for written cases now says that a positive request does not ask for what the component adds and does not hint at
  it, while the criterion asks for it. It also says that there is no network and no installed dependency in a run.
- With it a model wrote, for example, "add a flag `--x-frame-options`", with the criterion that the README and the man page
  have it as well.
- Such a result would not have been judged: the three edited files are longer than the 24,000 characters a judge takes. The
  judge now gets an edited file as a diff. `regex` still looks at the whole text.
- How it was checked: tests. The runs on the new cases are in the next entry.
