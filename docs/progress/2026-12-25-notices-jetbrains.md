# Notices in the JetBrains plugin

- "Notify me" is offered in the JetBrains plugin too. The page sends the same `notice` message as in VS Code; the plugin shows a
  notification of the IDE with the button **Show session**, which opens the session on the Live screen.
- The text of a notification is HTML in the IDE, so it is escaped. A malformed message is dropped.
- How it was checked: Gradle tests of reading the message and of the way back to the session. With this I3 of the backlog is
  done.
- Left: a look at it in a running IDE (open check C8). The page decides by `document.hasFocus()` whether the user looks
  elsewhere, and only a real IDE shows whether the built-in browser answers that rightly.
