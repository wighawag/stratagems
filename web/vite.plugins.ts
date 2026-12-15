import type {PluginOption} from 'vite';
import tailwindcss from '@tailwindcss/vite';
import {sentryVitePlugin} from '@sentry/vite-plugin';
import {inTabChain} from './vite.in-tab-chain.js';
import {assetpackPlugin} from './vite.assetpack.js';
import {processorBundlePlugin} from './vite.processor-bundle.js';

/**
 * The vite plugins THIS project adds to the template's.
 *
 * Tailwind is inherited. `with/pixi-js` adds the SPRITE PIPELINE here, and this
 * file is the entire reason that branch no longer touches `vite.config.ts`.
 *
 * That file was the branch's one recorded hazard: byte-identical to
 * jolly-roger's, developed two repos up, and restructured wholesale in a
 * descendant, so the two lines this branch used to keep there were a conflict
 * site on every cascade forever. The fix was upstream at `template-svelte`, not
 * here - which is why this file arrives by merge rather than being invented on
 * the branch.
 *
 * What is left is the shape the tree already trusts: a small file whose job is
 * to differ, like `core/connection/mode.ts`. It still differs from `main`'s -
 * that is unavoidable, something has to say "and also the sprite pipeline" -
 * but it is five lines that exist to be edited rather than a hunk in a 108-line
 * config nobody here owns.
 *
 * WHY THAT IS WORTH A FILE. `vite.config.ts` is a template file: it travels
 * into every project scaffolded from this one and is merged down into every
 * repo that tracks it, and it keeps developing here for reasons that have
 * nothing to do with any one descendant. So every descendant that edits it buys
 * a conflict in every future merge, forever - and the whole tree already does.
 * Measured when this was written: `template-svelte-tailwind`'s ONLY change to
 * `vite.config.ts` was one import and one line in `plugins`; the shadcn variant
 * inherited exactly that; jolly-roger carries the same line; and further down,
 * a repo with an art build had restructured the file wholesale to get ~300
 * lines of sprite pipeline out of the middle of it.
 *
 * They were all paying a merge tax to say one thing, and it is the same one
 * thing every time: "and also this plugin".
 *
 * This is the shape the tree already uses where it has learned this lesson: a
 * SMALL FILE WHOSE JOB IS TO DIFFER, so that the large shared file does not
 * have to. `core/connection/mode.ts` is the other instance, where one constant
 * is the whole difference between three branches.
 *
 * ## The contract
 *
 * **Position.** These are spread in immediately before `sveltekit()`, and after
 * `devtoolsJson()`. That is not arbitrary and it is not free to change: it is
 * where every repo in this tree already put its extra plugin, and Tailwind in
 * particular documents that `tailwindcss()` must come before `sveltekit()`. If
 * you need a plugin AFTER sveltekit, say so here rather than reaching into
 * `vite.config.ts`, and change the spread's position for everyone.
 *
 * **A FUNCTION, not a constant array**, and this one is load-bearing rather
 * than stylistic. `vite.config.ts` is also the vitest config, and it declares
 * `projects` that `extends` it - so the config is evaluated several times in
 * one process. A module-level array would hand every one of those the SAME
 * plugin objects, and vite plugins hold per-build state (a watcher, a resolved
 * command, a cache). Sharing them across builds is the kind of bug that shows
 * up as one project's watcher firing into another's build. Returning a fresh
 * array per call costs nothing and removes the question.
 *
 * **Falsy entries are fine.** Vite filters them out of `plugins`, so a plugin
 * that decides it has nothing to do can `return false` from its own factory
 * and the caller stays a single unconditional line. That is what keeps this
 * file free of `if` statements about art folders, environment variables and
 * whether this is a test run - those belong to the plugin that cares.
 */
export function extraPlugins(): PluginOption[] {
	// Before `sveltekit()`, which is what the spread's position in
	// `vite.config.ts` guarantees and what Tailwind's own SvelteKit
	// instructions require. If that ever needs to change, it changes there,
	// for everyone, rather than here.
	return [
		tailwindcss(),
		// STRATAGEMS' OWN, from its `vite.config.ts` before it joined the template:
		// error reports to Sentry when a token is set, and the two settings below,
		// as a `config` hook so `vite.config.ts` stays the stem's byte for byte.
		process.env['SENTRY_AUTH_TOKEN']
			? sentryVitePlugin({
					telemetry: false,
					org: 'etherplay',
					project: 'stratagems',
				})
			: false,
		{
			name: 'stratagems-config',
			config: () => ({
				// the indexer worker (src/lib/stratagems/board/indexer.worker.ts) is a MODULE worker
				worker: {format: 'es'},
				// stratagems' build was unminified (the template's minifies); kept as it
				// was by the merge, so the alpha1 build changes only by what the merge
				// brought. Whether to minify is a separate choice.
				build: {minify: false, cssMinify: false},
			}),
		},
		// Returns `false` when there is no `../assets` and under vitest, which is
		// why this is one unconditional line: the decision lives with the paths it
		// depends on, in `vite.assetpack.ts`.
		assetpackPlugin(),
		// STRATAGEMS' OWN: in dev, `processor.bundle.js` is served from the
		// indexer's watch build (see `vite.processor-bundle.ts`); `false` under
		// vitest.
		processorBundlePlugin(),
		// `with/embedded-chain`'s, inert unless built with `IN_TAB_CHAIN=false`
		// (see `vite.in-tab-chain.ts`).
		inTabChain(),
	];
}
