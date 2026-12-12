/**
 * THE REFERENCE GAME'S BOARD, BEHIND THE INDEXER'S SWITCH: what the composition
 * hands `createCommitRevealGame` as its `board`.
 *
 * Off (`PUBLIC_INDEXER_ENABLED` anything but `true`, this template's default in
 * `web/.env`), the board is the skeleton's poller, reading the contract's
 * storage by camera (`./state.ts`), and nothing indexed is built, so no worker
 * starts. On, it is the game's processor folding its events in a worker
 * (`./indexer/board.ts`), and the poller is never asked for. Both give the same
 * `BoardState`, so nothing downstream (the hold, the preview, the view) knows
 * which one it reads.
 *
 * The composition reads the variable (through `#lib/kit/env.js`) and passes
 * `indexerEnabled` (`#lib/indexer/switch.js`), so a test names the value.
 */
import type {Readable} from 'svelte/store';
import type {EIP1193Provider} from 'viem';
import type {BoardSource} from '#lib/game/core/commit-reveal-game.js';
import type {CycleConfig} from '#lib/game/core/cycle.js';
import type {OnchainStateStore} from '#lib/onchain/state.js';
import type {BlockTimestamps, IndexerHost} from '#lib/indexer/index.js';
import {
	createBoardReader,
	emptyBoard,
	zonesForCamera,
	type BoardState,
} from './state';
import {createIndexedBoard} from './indexer/board';

type BoardReaderParams = Parameters<typeof createBoardReader>[0];

export function createPlacementBoard(
	source: Pick<BoardSource, 'poll'>,
	params: {
		/** The switch, read by the composition (`indexerEnabled`). */
		indexerEnabled: boolean;
		/** The framework's chain provider (`connection.provider`). */
		provider: EIP1193Provider;
		publicClient: BoardReaderParams['publicClient'] & BlockTimestamps;
		deployments: BoardReaderParams['deployments'];
		cycle: CycleConfig;
		/** The app's `chainFetchGate`: the indexed board waits on it, as the poller does. */
		gate?: Readable<boolean>;
		/** A test's host, in place of the game's worker. */
		host?: () => IndexerHost;
	},
): OnchainStateStore<BoardState & {cycleNumber: number}> {
	if (params.indexerEnabled) {
		return createIndexedBoard({
			provider: params.provider,
			publicClient: params.publicClient,
			deployments: params.deployments,
			cycle: params.cycle,
			gate: params.gate,
			host: params.host,
		});
	}
	return source.poll<BoardState>({
		zonesForCamera,
		read: createBoardReader({
			publicClient: params.publicClient,
			deployments: params.deployments,
		}),
		emptyState: emptyBoard,
	});
}
