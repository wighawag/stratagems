# `with/pixi-js`

> This page describes the `with/pixi-js` branch of [template-commit-reveal](https://github.com/wighawag/template-commit-reveal/tree/with/pixi-js), where it is kept. Read anywhere else (a branch that merges this one, a project made from it), it describes where that code came from, and the paths it names are this branch's.

The pixi host, the reference game's pixi board, and the sprite pipeline: everything that needs a rendering library installed, and nothing else.

`main` carries the render SEAM and the host that needs no install (the immediate renderer on a canvas-2d surface). This branch carries the LIBRARY and its build. The choice of renderer was already a seam and stays one; what earns a branch is the size of the install, the largest single one in the tree, which a game that does not draw with pixi would otherwise pay (D11 of `work/specs/proposed/games-on-this-foundation.md`, under `repos/template-commit-reveal/` on jolly-roger's `work` branch). [`TEMPLATE-TREE.md`](TEMPLATE-TREE.md) lists the variants.

## What the branch adds

```
web/vite.assetpack.ts                            the pipeline
web/src/lib/game/render/pixi/PixiCanvas.svelte   the host
web/src/lib/game/render/pixi/world.ts            camera -> pixi container
web/src/lib/game/render/pixi/surface.ts          pixel art (default) or smooth art
web/src/lib/game/render/pixi/assets.ts           bundle loading + progress
web/src/lib/game/render/pixi/LoadingGate.svelte  progress -> something on screen
web/src/lib/placement/render/board-renderer.ts   the reference game's board, diffed
web/src/lib/placement/render/CellObject.ts       one cell, drawn with the sprite
web/test/vite-assetpack.test.ts                  the pipeline's two workarounds, pinned
assets/sprites/cell.png                          one sprite
```

**The sprite has a consumer on purpose.** A pipeline whose output nothing draws would type-check, build, emit a manifest and prove nothing. `CellObject` draws the tile for a claimed cell and falls back to vector graphics when there is no sheet, so both paths are reachable in an ordinary checkout, and a clone without the `assets` folder still builds and plays.

**Pixel art is the default, smooth art is a prop.** The host renders at one pixel per CSS pixel, without antialiasing and with positions rounded, because the reference game's sprite is pixel art. A game drawing smooth art (gradients, fine rings) passes `smooth` and gets the device ratio and antialiasing (`surface.ts`), and sets `linear` filtering on the textures it makes, since `assets.ts` makes `nearest` the default for every texture. The canvas-2d host on `main` accepts `smooth` and ignores it, so the props stay identical.

**The loading gate costs no shared file.** It is rendered by `PixiCanvas.svelte`, which only this branch has, rather than by a layout or a route, and it covers the region that is actually unpainted.

## What it changes from `main`

Each file is in `.offshoot-divergences`, under `[with/pixi-js]`, with its reason. Two of them are the branch, and both are files whose whole purpose is to differ:

- **`web/src/lib/placement/render/index.ts` selects the pixi host** instead of the canvas-2d one. It is "the one file to edit to change the renderer", as its header says on `main` too.
- **`web/vite.plugins.ts` adds `assetpackPlugin()`** beside the inherited `tailwindcss()`. The entry is one unconditional line, because `assetpackPlugin()` returns `false` when there is no art and under vitest, and vite filters falsy plugins: the decision stays with the paths it depends on, in `web/vite.assetpack.ts`. `web/vite.config.ts` is untouched, which is what this small file exists for.

The rest is what any branch that adds a dependency touches: `web/package.json` (`pixi.js`, `@assetpack/core`), the lockfile, `pnpm-workspace.yaml` (the pipeline's install scripts skipped), and the root `package.json` (the LAN package's hash for this lockfile).

## What stays identical to `main`, on purpose

- **`web/src/routes/play/+page.svelte`.** It mounts whichever host the selector names and passes `cellSize` and `gridCells`, which only a scene-graph host uses. The canvas-2d host on `main` accepts and ignores them, which keeps this route byte-identical on both branches. `web/test/render-host-boundary.test.ts` fails if the page passes a prop the selected host does not declare, and it binds to whichever host is selected, so it protects the invariant from BOTH sides.
- **`web/src/lib/game/render/README.md`.** It describes both hosts, and lives on `main`.
- **`stateful.ts` and `reconcile.ts`** (in `web/src/lib/game/render/`). They import no rendering library and stay on `main`, where a three.js or twgl host finds them without adopting pixi. Shared machinery exercised by a variant rather than by the base is the normal shape here.
