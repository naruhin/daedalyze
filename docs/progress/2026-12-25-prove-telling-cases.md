# `dz prove` says which cases carry the result

After the full run with a real model: "helps" with p = 0.004, but one case of six made nearly all of the difference, three
failed on both sides, and one run was lost to the network.

- The output, the Markdown and the card say in how many cases the score differs, and how many failed or passed in every run on
  both sides (`always` in the JSON, also shown by `run --ablate`). A case that always fails comes with a hint: its task or its
  criterion may be too hard. "No difference" now needs three cases that do not
  always fail; with fewer of them the verdict is "not enough data". "Helps" and "harms" are decided as before.
- The prompt for written cases says that nobody answers questions during a run, that only paths are known and a file may be
  nearly empty, and that a criterion asks for one to three things and passes every sound way to do them.
- A run that lost its connection is started once more, within the cost limits; the cost of both attempts counts, and the line of
  the run says why there was a second one. A quota or a login problem is not repeated.
- The lost run ended with `EAI_AGAIN`. The proxy is the only name the agent's container looks up, so this points to Docker's
  name service. The container now gets the address of the proxy with `--add-host`.
- How it was checked: tests; eight real containers at once reached the proxy by its address, without a model.
- Six new cases of a real model for the skill of the pilot ($0.03): the requests now give every name and value, and most
  criteria ask for two or three things. One still asks for something to be absent, which its request says too.
- Not checked: whether agents do better on the new cases, which takes paid runs. The lost connection was not reproduced, so its
  cause is a conclusion and not a finding.
