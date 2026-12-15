/**
 * THE REFERENCE GAME'S BOARD FROM ITS INDEXER: what `../board.ts` hands
 * `createCommitRevealGame` as its `board` in place of the poller when the
 * indexer's switch is on. The same `BoardState` the poller gives, so nothing
 * downstream (the hold, the preview, the view) knows which one it reads.
 *
 * Everything here is the game's answer to one of `createIndexedState`'s
 * questions: which workers (its two entries, started by literal
 * `new Worker(new URL(...))` so the bundler sees them), what is indexed, how
 * the board is read, and where the cycle it is stamped with comes from.
 */
import type {Readable} from 'svelte/store';
import type {EIP1193Provider} from 'viem';
import {
	createIndexedState,
	indexerWorkerFor,
	type BlockTimestamps,
	type IndexedStateStore,
	type IndexerHost,
	type IndexerWorker,
	type OptimisticOptions,
} from '#lib/indexer/index.js';
import {isEmbeddedChainId} from '#lib/embedded/chain-id.js';
import type {CycleConfig} from '#lib/game/core/cycle.js';
import type {BoardState} from '#lib/placement/state.js';
import {INDEXER_PREFIX} from './prefix';
import {placementProcessor} from './processor';
import {boardFollower, overlayBoard} from './queries';
import {indexingSource, STREAM_FINALITY, type ContractsInfo} from './source';

/**
 * Which worker folds this deployment's board, and its name. A chain in this tab
 * (the offline world, `isEmbeddedChainId`) gets the world worker: which chains
 * are a world is the app's to say, and jolly-roger's `worker-choice.ts` calls
 * none a world by default.
 */
export function boardWorker(deployments: ContractsInfo): IndexerWorker {
	return indexerWorkerFor(
		INDEXER_PREFIX,
		deployments,
		deployments.contracts.Game.address,
		{isWorld: isEmbeddedChainId},
	);
}

export function createIndexedBoard(params: {
	/** The framework's chain provider (`connection.provider`). */
	provider: EIP1193Provider;
	publicClient: BlockTimestamps;
	deployments: ContractsInfo;
	cycle: CycleConfig;
	/** A test's host, in place of the game's worker. */
	host?: () => IndexerHost;
	player?: Readable<string | undefined>;
	/**
	 * Start only while this is truthy: the app's `chainFetchGate`, which the
	 * skeleton's poller waits on too, so the board does not read a chain that
	 * cannot be read yet. Always started when left out.
	 */
	gate?: Readable<boolean>;
	/** Show the board from the chain's own blocks first (`createIndexedState`'s `optimistic`): on by default. */
	optimistic?: boolean;
	/** Told of a row the optimistic board predicted differently from the fold (a test's). */
	onMismatch?: OptimisticOptions<unknown>['onMismatch'];
}): IndexedStateStore<BoardState & {cycleNumber: number}> {
	return createIndexedState({
		provider: params.provider,
		publicClient: params.publicClient,
		cycle: params.cycle,
		worker: boardWorker(params.deployments),
		startWorker: (worker) =>
			worker.kind === 'world'
				? new Worker(new URL('./indexer.world.worker.ts', import.meta.url), {
						type: 'module',
						name: worker.name,
					})
				: new Worker(new URL('./indexer.worker.ts', import.meta.url), {
						type: 'module',
						name: worker.name,
					}),
		host: params.host,
		source: indexingSource(params.deployments),
		finality: STREAM_FINALITY,
		follower: boardFollower,
		player: params.player,
		gate: params.gate,
		cycleOf: (data) => data.advancedCycle,
		present: (data, cycleNumber) => ({cells: data.cells, cycleNumber}),
		// THE GAME'S SWITCH (the default, said out loud): the board folds a whole
		// cycle at its end, where the skeleton wakes it. `'each-head'` folds every
		// block as it is mined; `false` polls with the host's rest.
		wake: 'on-demand',
		// THE OTHER SWITCH: on a chain this tab runs (the offline world), the board
		// is shown from each new block's logs, folded here by the same processor,
		// before the worker folds them; each read rebases it. `optimistic: false`
		// and the board is the indexed read alone.
		...(params.optimistic === false
			? {}
			: {
					optimistic: {
						processor: placementProcessor,
						apply: overlayBoard,
						...(params.onMismatch ? {onMismatch: params.onMismatch} : {}),
					},
				}),
	});
}
