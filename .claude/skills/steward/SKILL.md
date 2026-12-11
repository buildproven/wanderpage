---
name: steward
description: House rules for /ship watches and PR Steward in this repository
user-invocable: false
disable-model-invocation: true
---

# Tending pull requests in wanderpage

Wanderpage turns travel photos into a private trip page. The privacy rules in `CLAUDE.md` outrank any fix: never identify a person,
never publish exact GPS, and omit unsupported location claims. A red check is never a reason to loosen one of them.

## Setup and commands

- Use pnpm (Node version in `.nvmrc`). Install with `pnpm install --frozen-lockfile`. Never edit `pnpm-lock.yaml` by hand.
- Type-check: `pnpm typecheck`. Lint: `pnpm lint` (zero warnings allowed). Formatting: `pnpm format:check`.
- Traceability: `pnpm trace`. After changing requirements, design units or `@verifies` / `@design` tags, run `pnpm trace:write` and
  commit the regenerated `docs/TRACEABILITY.md`.
- Tests: `pnpm test:unit` (vitest only) or one file with `pnpm vitest run tests/<path>.test.ts`. The full gate is `pnpm check`;
  `pnpm test` also builds, exports, runs the privacy scan and Playwright, so run it only when the change touches pages or export.
- Add new test files. Do not edit existing tests to make a failure pass; the keel `locked` check rejects it.

## Checks that matter

- The `Quality Checks` workflow, in particular its required `summary` check, its `tests` job and its `security` job
  (dependency integrity, production CVE gate, secret scan).
- `keel gate --base main --card <card.md>` and an independent `/code-review` before merge.
- Treat a failing privacy scan (`pnpm privacy`) as a real bug in the change, never as flakiness.
- Host load can time out `tests/pipeline/run.test.ts` and the photo-folder integration tests; re-run those once before looking for a cause.

## Never touch

- `.env*`, `.gitleaks.toml`, `.gitleaksignore`, `.husky/`, and `.github/workflows/`, unless the pull request is about them.
- `db/migrations/`: never edit a migration that already exists. A schema change is a new, numbered file.
- `app/globals.css`: it fails stylelint by design. Put new styles in a new lint-clean file.
- Version numbers, tags and release files (`package.json` version, `CHANGELOG.md`, `.claude-plugin/`, `manifest.json`) outside a release pull request.
- Any photo, trip data under `data/trips/`, or secret. Never add them to a commit, a log line or a comment.

## Rules for the watch

- Turn on auto-merge for every PR (Brett, 2026-12-11: "merges should be automatic"): `gh api -X PUT repos/buildproven/wanderpage/pulls/<n>/ccr/auto_merge -f merge_method=squash`. GitHub merges once CI and the required review pass. Never merge on a failed check, never approve, never close a pull request.
- Never push to `main`, force-push, bypass hooks (`--no-verify`), or skip or delete a test to get green.
- Fix failing checks, merge conflicts and Important review findings. Leave comments from human reviewers to the author.
- Keep commits small, one concern each, and follow `CLAUDE.md`.
