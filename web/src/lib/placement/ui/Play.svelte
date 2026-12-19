<!--
	THE REFERENCE GAME'S PAGE: the board, its HUD and the purchase of a stake.

	A grid of shared cells: click to plan placements, the submission commits as the
	phase closes, and reveals in the reveal phase. It exists to prove the seams
	in `#lib/game/core/seams.js` fit together - the state store, the
	commit-reveal adapter, the view merge and the renderer are all exercised
	here, against a real chain.

	REACHED THROUGH `#app-specific/play` (the `imports` of web/package.json),
	never by path: `routes/play/+page.svelte` renders it, and the offline world
	renders that page inside itself (`routes/offline/+page.svelte`). So the route
	is the framework's (the lobby sends a table to `/play/?game=<address>`) and
	this is the game's: a game built from this template writes its own page
	beside its own code and points the import at it.
-->
<script lang="ts">
	import {onMount} from 'svelte';
	import {getAppContext} from '#lib';
	import GameHud from '#lib/placement/ui/GameHud.svelte';
	import AcquireModal from '#lib/game/acquire/AcquireModal.svelte';
	import {loadCanvasComponent} from '#lib/placement/render/index.js';
	import {STAKE} from '#lib/placement/stake.js';
	import {gridTileCells} from '#lib/game/render/grid.js';

	const context = getAppContext();
	const {render, game} = context;

	// The chain's own currency, for the figure the consent dialog restates.
	const chain = context.deployments.get().chain;

	/**
	 * The canvas is loaded dynamically, and only in the browser: on mount, which
	 * runs only there (this component is under `lib`, where `$app/env` is not
	 * imported: only `#lib/kit` names the framework).
	 *
	 * A static import would put it in the SERVER's module graph, and it renders
	 * only in the browser anyway (a canvas host needs a real canvas), so the
	 * server would be paying to evaluate a renderer it can never use. It also
	 * keeps the rendering library out of the bundle for every route that is not
	 * the game.
	 *
	 * This used to be load-bearing for a sharper reason: `pixi-viewport` shipped
	 * no `exports` field, so SSR resolved its UMD build and the page 500d in dev
	 * with "Named export 'Viewport' not found". That dependency is gone, so the
	 * failure is gone with it, but the two reasons above are not, and a renderer
	 * is exactly the kind of dependency that acquires such a problem again.
	 * Worth knowing if it ever recurs: `pnpm build` does NOT catch it, because
	 * prerendering resolves dependencies differently and succeeds. It shows up
	 * only in `pnpm web:dev`.
	 *
	 * WHICH canvas is not decided here: `#lib/placement/render/index.js` names it, next to
	 * the renderer that has to match it. Both hosts take the same props, so this
	 * page is identical whichever is chosen.
	 */
	let canvasModule: ReturnType<typeof loadCanvasComponent> | undefined =
		$state();
	onMount(() => {
		canvasModule = loadCanvasComponent();
	});
</script>

<!--
	The game fills the space the app shell leaves, rather than the whole viewport:
	it is a route inside the template, not a replacement for it.

	`h-full`, and that is the whole calculation now. The shell (ADR-0007,
	`core/ui/AppShell.svelte`) renders every page into a region that is EXACTLY the
	viewport minus whatever chrome is up, so `100%` here means the screen minus the
	navbar minus however many condition bars are live, without this file knowing
	which bars exist or how tall they are.

	IT USED TO SAY `h-[calc(100dvh-3rem)]`, with a comment that `3rem` was the
	navbar's own `h-12` and there was no variable to track. Both halves were the
	bug. The number was a fourth spelling of the navbar's height, and subtracting
	the navbar ALONE is right for zero bars and wrong for every other case: with
	offline, no-RPC, a stale nonce cache or a dispatch in flight, this box was one
	bar taller than the space it had, the document grew a scrollbar this
	`overflow-hidden` could not absorb, and `GameHud` below is `absolute inset-0
	... justify-between`, so its BOTTOM row went under the fold. The casualty was
	the phase clock, which is the thing a player needs to see, and nothing looked
	broken until a condition fired.

	It stays in NORMAL FLOW. `absolute inset-0` looks like the obvious way to fill
	the page and is wrong here: with no positioned ancestor it pins to the
	viewport, so the canvas slides up underneath the `z-50` navbar, which then
	covers the top of the HUD. Same casualty, reached from the other direction.
-->
<div class="relative h-full w-full overflow-hidden">
	<!-- A canvas host needs a real canvas, so it only mounts in the browser; the
	     page still prerenders (see ADR-0002). Which host that is belongs to
	     `#lib/placement/render/index.js`, and differs by branch, so this page does not
	     name one. -->
	{#if canvasModule}
		{#await canvasModule then { default: GameCanvas }}
			<GameCanvas
				cameraControl={render.cameraControl}
				renderer={render.gameRenderer}
				eventEmitter={render.eventEmitter}
				cellSize={game.config.cellSize}
				gridCells={gridTileCells(game.config.camera.limits)}
			/>
		{:catch error}
			<!--
				An `{#await}` with no `:catch` renders nothing when the promise
				rejects, so a failed chunk load would leave a blank rectangle and no
				explanation - which is exactly what the SSR failure this dynamic import
				fixes used to look like from the outside.
			-->
			<div class="absolute inset-0 flex items-center justify-center p-4">
				<p class="max-w-md text-center text-sm text-red-400">
					The game canvas failed to load. {error instanceof Error
						? error.message
						: String(error)}
				</p>
			</div>
		{/await}
		<GameHud />
		<!-- A surface over the board rather than part of it, and inside the `{#if}`
	     because it means nothing without a canvas under it. The rail is shared;
	     the sentence describing what is bought is this game's, and it lives with
	     the rest of the stake's vocabulary in `#lib/placement/stake.js` so that a
	     branch which stakes something else does not have to edit this route. -->
		<AcquireModal
			acquisition={game.acquisition}
			explanation={STAKE.acquireExplanation}
			decimals={chain.nativeCurrency.decimals}
			symbol={chain.nativeCurrency.symbol}
		/>
	{/if}
</div>
