---
title: In dev, the worker imports the processor; only a build fetches the bundle
type: idea
status: incubating
created: 2026-12-12
---

# In dev, the worker imports the processor; only a build fetches the bundle

`web/vite.processor-bundle.ts` exists because the live worker (`lib/stratagems/board/indexer.worker.ts`) always runs the PUBLISHED bundle (`processorBundle`), so `vite dev` must serve `indexer/dist/processor.bundle.js` and reload on a new one (a stale copy in `static/` once left the board on "Loading the board..." for good, 2026-11-16). A published snapshot needs the exact bytes only in a deployed build; in dev there is none to match (a local chain).

etherfold already has the dev path (its guide, `docs/guide/indexing-in-a-browser-app`, and its browser reference): a worker can run the processor as an imported MODULE, its identity derived from its handler sources, and under Vite the worker is an HMR client, so `import.meta.hot.accept` hands an edited processor to `host.reconfigureFromHotUpdate`, folded as a new generation beside the live one with no page reload. So the worker entry could pass `processorBundle` only when `import.meta.env.DEV` is false and import the processor in dev. That deletes the middleware, the dev `wait-on` for the bundle and the stale-copy class of bug, and dev gains processor edits without a reload. Cost: dev no longer exercises the bundle path (a build and the e2e still do), and `web` imports `indexer/src` across packages.

The more elegant end state the user suggested (2026-12-12, conquest-tree plan CB1b): etherfold ships a Vite plugin that does both sides (the module with hot update in dev, the bundle emitted into the build under a fixed name, replacing `scripts/processor-bundle.js`), and jolly-roger `main`'s `web/src/lib/indexer/README.md` documents it for an app that publishes a snapshot (a doc line, no code: nothing in jolly-roger publishes). Until then this stays stratagems' own, the only game that publishes.
