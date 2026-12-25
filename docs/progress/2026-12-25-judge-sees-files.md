# The judge sees the reply and the changed files

- New target `result` for `judge` and `regex`: the final reply together with the files the run created or changed. It is
  unknown without one of the two. The judge takes up to 24,000 characters of it, 8000 of the others.
- Cases that a model writes use it, and the prompt asks for a criterion about the work, not about where it is written. Before, an
  agent that wrote the right migration to a file and summed it up in the reply failed the case.
- Scenarios that exist keep their target: without `focus` a judge still reads the reply only.
- Found on the way: the snapshot of the copy was taken before the component was cut out of it. An instruction file with a rule cut
  out counted as changed by the agent, on one side only; this also held for `changed_files`. The snapshot is now taken after the
  cut, and after a driver has prepared the copy (`RunRequest.prepared`).
- How it was checked: tests, the one of the snapshot fails without the fix; new cases of a real model for the skill of the pilot.
