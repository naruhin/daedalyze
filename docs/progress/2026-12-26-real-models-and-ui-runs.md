# Comparing models (I14) and runs from the Tests screen (I8), checked with real runs

- Setup: a repository made with `dz init --blueprint chain` and `evaluator`, Claude Code in the sandbox, a subscription token.
- I14, 4 scenarios on claude-sonnet-5-6 and claude-haiku-5-5, one run each: Sonnet 4 of 4, Haiku 3 of 4. In `chain/builds-a-module`
  Haiku started the planner and stopped without the builder and the reviewer. The report said that one run is too little to tell a
  difference from chance.
- I8, from the Tests screen: the plan, the limit, the start, the progress, a reload of the page in the middle and the end all worked. **Stop**
  ended a run in about 2 seconds, and no container was left.
- Fixed: the cost of Haiku 5.5 was too high. Claude Code 2.1.288 in the sandbox does not know the model and reported the price of
  Sonnet. The pinned version is 2.1.358 now. One run on each model with it: $0.0017 for Haiku and $0.03 for Sonnet, and both match the
  price list. The two scenarios with agents ran on it too: skills and agents are read from its log as before, Sonnet passed both
  ($0.25), and Haiku ($0.02) stopped after the planner again.
- Fixed: the result table of `dz run` had only the name of a scenario, so two of the same name in two datasets looked alike. With
  several datasets it shows `dataset/name`, like the lines above it.
- Cost: about $1.20 as reported, less in fact.
- Left: a run that was stopped shows $0.00, although it has cost something. The CLI reports the cost only at its end.
