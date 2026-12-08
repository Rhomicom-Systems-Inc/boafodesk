# Contributing to Boafodesk

Thank you for your interest. This guide covers setup, branches, checks and the rules every contribution must follow.

## Setting up

You need Node 24 and pnpm 10.

```sh
pnpm install
pnpm dev        # start the app in development mode
pnpm test       # run the unit tests
pnpm lint       # run ESLint
pnpm typecheck  # run TypeScript checks
```

## Branches

Create a branch for each change. Start the name with one of these prefixes:

- `feature/` for new behavior.
- `fix/` for bug fixes.
- `chore/` for tooling and maintenance.
- `docs/` for documentation.

Use lowercase words separated by hyphens after the prefix, for example `fix/tab-restore-order`.

## Pull requests

- Keep each pull request small and focused on one change.
- Add or update tests when you change behavior.
- Before you open a pull request, `pnpm lint`, `pnpm typecheck` and `pnpm test` must all pass.

## Developer Certificate of Origin

Every commit must carry a `Signed-off-by` line. Add it with `git commit -s`. The line certifies that you wrote the change, or that you have the right to submit it under the project's license. The full text is at [developercertificate.org](https://developercertificate.org/).

## Licensing

Contributions are licensed under the Apache License 2.0.

Dependencies must use permissive licenses, such as MIT, BSD, ISC, Apache-2.0 or MPL-2.0. Do not add GPL or AGPL dependencies. CI checks licenses and fails the build if it finds one.

## Original work

Do not submit code, text or assets copied from other applications. Write everything yourself, or use open-source libraries under their licenses. Do not decompile or inspect other applications to learn how they work.

## Translations

English strings live in `packages/ui/src/locales/en.json`. Add new user-facing text there rather than in components.
