# Notices: a switch for each event, and "close to a compaction"

- "Notify me" on the Live screen opens a list of switches: finished its turn, needs a permission or an answer, ended in the
  middle of its work, may be stuck, is close to a compaction. All are off at first. Who had the one switch on keeps the
  four events it stood for; the new one stays off.
- "Close to a compaction" is told at 90 % of the size at which the model is usually compacted, once until the context is
  emptied. Like "may be stuck" it works for the session open on the Live screen: only its log is followed. The switch says so.
- A context that was full already when the session was opened gives no notice, and neither does a model with fewer than three known
  compactions.
- Deviation from the backlog: it asked for the name of the session in the text. The text keeps the vendor and the short id,
  because names given by a vendor may retell a prompt; the requirement is changed.
- How it was checked: tests of the switches, of the old stored value, of one notice per filling and of the browser that refuses.
- Left: the notice for sessions that are not open would need the server to follow the logs of all of them.
