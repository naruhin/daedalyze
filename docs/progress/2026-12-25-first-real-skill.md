# First full run of a real skill on real code

`documentation-and-adrs` of `addyosmani/agent-skills`, with the new description, on `http-party/http-server`: 6 cases, 60 runs,
claude-sonnet-5-5, $8.00. Verdict: **helps**, 0.87 with it and 0.67 without it, p = 0.004.

| Case                                         | with it | without it | used   |
| -------------------------------------------- | ------: | ---------: | ------ |
| answer `/healthz` for a load balancer        |    1.00 |       0.00 | 5 of 5 |
| write down the decision to drop a shim       |    0.20 |       0.00 | 5 of 5 |
| take the TLS paths from the environment      |    1.00 |       1.00 | 5 of 5 |
| write an overview of the code                |    1.00 |       1.00 | 5 of 5 |
| add a test (should not use it)               |    1.00 |       1.00 | 0 of 5 |
| change an ESLint setting (should not use it) |    1.00 |       1.00 | 0 of 5 |

- The description works on tasks it was not written for: used in 20 of 20 runs that should use it and in 0 of 10 that should not.
- The verdict rests on one case. Without `/healthz`, where nobody documented the endpoint unless the skill was there, the same
  test says "no difference", p = 1. The verdict holds when any other case is left out.
- So "helps" is too strong a word for what was seen: it helps with a feature whose documentation nobody asked for. The first
  full run, on the made-up shop, also got nearly all of its difference from one case. `dz prove` and `run --ablate` now say
  "helps in one case" and name it (`onlyIn` in the JSON); so does the check of `dz optimize`, and the Tests screen.
- The two tasks of a new kind (`/healthz`, TLS paths) were written by hand, by the author of the description, because the model
  repeated the kinds the description was tuned on. The criterion of the shim case lost a demand for a numbered file.
- The shim case asks for a rejected alternative that its request does not name. Most records said that none was given, which is
  the honest answer: the criterion is at fault.
- A run hung until its time limit twice in the 72 runs with a judge on this repository since the second pilot. The cost of such
  a run is not known and is missing in the sum.
