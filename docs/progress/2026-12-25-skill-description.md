# A skill that nobody called, and what its description did

`dz prove` now says under the verdict when a component was used in fewer than half of the runs that should use it. Before, it
named only one that was never used.

The reason was measured on the skill `documentation-and-adrs` in a copy of `http-party/http-server`: three tasks where it should
help, five runs each, with claude-sonnet-5-5. Only the description differs between the two sides, the text of the skill does not.

|                                                      | its own description | a new description |
| ---------------------------------------------------- | ------------------: | ----------------: |
| skill used                                           |             0 of 15 |          15 of 15 |
| new flag: the man page has it                        |              0 of 5 |            5 of 5 |
| changed default: the man page has it                 |              5 of 5 |            5 of 5 |
| README behind the code: the man page was updated too |              0 of 5 |            0 of 5 |
| cost of the 15 runs                                  |               $1.54 |             $2.04 |

- The old description speaks of "changing public APIs" and "shipping features". The new one names the work in plain words (a
  flag, an option, a default, a README) and says to load the skill also when the request does not mention documentation.
- What this does not show: the new description was written with these three tasks in view, so other tasks may do worse. Whether it
  is now called where it should not be was not tested. The description is in the context of every run and may have helped by
  itself, not only through the skill. The user was not asked for the man page in the README task, so leaving it out is no error
  there, and whether the reply mentions it was not looked at.
- Fixed on the way: a timer of the UI ran after its test had ended and failed a CI run whose tests had all passed.
