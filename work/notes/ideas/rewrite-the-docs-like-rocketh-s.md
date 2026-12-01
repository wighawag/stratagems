---
title: Rewrite the docs site the way rocketh's is made, replacing the VitePress site whose deploy fails
type: idea
status: incubating
created: 2026-12-01
---

# Rewrite the docs site the way rocketh's is made

The human, 2026-12-01: "for stratagems I am keen to rewrite the docs using similar than rocketh doc (but that need my input)". So this is not a workflow fix to do on its own: it waits for the human's input on what the new docs say.

## What exists, and why it is red

`docs/` is a VitePress site (`docs/guide/alpha1`, contract pages generated into `docs/contracts/` by `contracts:docs`), published to https://wighawag.github.io/stratagems/ by `.github/workflows/github-pages.yml` ("Deploy VitePress site to Pages", on every push to `main`). That workflow fails in about 6 s, before any step runs: 96 of 96 runs failed from 2026-09-30 to 2026-11-30 (`gh run list -R wighawag/stratagems -w "Deploy VitePress site to Pages"`). The error (run 46442445798, `gh run view --log-failed`):

> This request has been automatically failed because it uses a deprecated version of `actions/upload-artifact: v3`. Learn more: https://github.blog/changelog/2024-04-16-deprecation-notice-v3-of-the-artifact-actions/

The workflow names `actions/upload-pages-artifact@v2`, which uses `upload-artifact@v3` inside. It is stratagems' own file (not in its stem, template-commit-reveal) and pre-existing. The content is also stale: the guide is alpha1's, which is history since step 10b.

## The model: rocketh.dev

rocketh's docs (https://rocketh.dev, Pages `build_type: workflow`) are Markdown in the rocketh repo (`index.md`, `documentation/`, `public/`), rendered by a separate site repo, github.com/wighawag/rocketh-website, made from the `template-svelte-docs` template of this template tree. `scripts/docs-site.ts` in rocketh glues the two checkouts (`pnpm docs:dev`, `pnpm docs:build`), and `.github/workflows/deploy.yml` builds with that same `pnpm docs:build` and publishes with `actions/upload-pages-artifact` v5.0.0 and `actions/deploy-pages` v5.0.1, pinned by commit SHA.

## When it is picked up

- The human decides the content (what a player, and a developer, needs to read) and whether stratagems gets its own site repo like rocketh-website or a `template-svelte-docs` app inside this repo.
- Until then, the red run on every push can be stopped either by deleting `github-pages.yml` or by the minimal fix (`upload-pages-artifact@v3` or later together with `deploy-pages@v4` or later; the build's `contracts:docs` step, never reached in this history, may then need attention). That interim choice is the human's too.
