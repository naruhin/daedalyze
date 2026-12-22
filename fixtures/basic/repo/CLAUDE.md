# Billing service

Guidance for agents working in this repository.

## Rules

- Run `npm test` before every commit.
- Never access the database directly from request handlers;
  go through the repository layer.
- Keep public API changes backwards compatible.

## Layout

Source lives in `src/`, HTTP handlers in `src/api/`.

## Stack

- **Language**: TypeScript on Node 22, strict mode.
- **Database**: PostgreSQL behind `src/db/`; must stay on version 16.
- `docs/architecture.md`
- Payments are processed by an external provider.

## Release steps

1. Bump the version in `package.json`.
2. Run `npm run release` and wait for the tag.
