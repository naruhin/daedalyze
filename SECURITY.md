# Security

Please do not report vulnerabilities in public issues. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on the repository page.

The report is answered within a week. A fix goes into a new release, and the advisory is
published once the release is out.

## In scope

Daedalyze reads untrusted repositories, so the guarantees it makes are the ones worth testing:

- Analysing a repository (`scan`, `lint`, `budget`, `drift`, `graph`, `report`, the server and
  the UI) executes nothing from it: no hooks, plugins or MCP servers.
- The harness is changed only by `dz edit`, `dz lint --fix` and **Fix**, only as previewed and confirmed, only
  inside the repository and never in `.git`.
- `trace import` stores no prompt text and no tool results; `dataset mine` redacts keys, tokens,
  credentials and e-mail addresses.
- The local server listens on 127.0.0.1 only, requires its session token, and refuses requests
  with a foreign `Host` or `Origin` header (DNS rebinding, cross-site requests).
- `dz run` keeps the vendor CLI in its Docker sandbox: an internal network with a proxy that
  allows only the vendor API, an empty home directory, credentials only in the environment.
- Nothing goes over the network without an explicit option.

A way around any of these is a vulnerability.

## Supported versions

The newest release only, until 1.0.
