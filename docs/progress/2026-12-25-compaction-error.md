# Compaction forecast: the error is measured, and the forecast needs three compactions

- Measured on the Claude Code logs of the maintainer's machine: 47 automatic compactions in one repository, two models.
  Each was predicted from the earlier ones only, by the rule of the Live screen.

  | Basis               | Predicted | Median error | 90 % below | Within 5 % | More than 5 % early | More than 5 % late |
  | ------------------- | --------- | ------------ | ---------- | ---------- | ------------------- | ------------------ |
  | One or more earlier | 45        | 0.8 %        | 23.6 %     | 35         | 9                   | 1                  |
  | Three or more       | 41        | 0.7 %        | 23.6 %     | 33         | 8                   | 0                  |

- The usual size is predicted well, but about one compaction in five comes earlier, the earliest by 39 %. The logs do not say why.
  So the screen and `dz live` now say how many compactions the value is based on, and that some come earlier.
- `live/limits` leaves out a model with fewer than three compactions; before, one was enough. In the session itself two of its
  own still count, one no longer does.
- At 90 % of the predicted size a notice would have come before 38 of the 45, in the median 8 requests ahead. The notice "close to
  a compaction" (I3) uses that.
- How it was checked: tests of `compactionLimits` and `headroomOf`; the measurement was a script over the raw logs that printed
  only sizes and counts, and is not in the repository.
- Left: the data is of one machine, one repository and one vendor. The number of requests left stays a rough guess: on the smaller
  set of imported sessions it was within a factor of two in 7 to 9 of 13 cases.
