import {describe, it, expect, vi, beforeEach} from 'vitest';
import {readable, get} from 'svelte/store';
import {createPlacementBoard} from '#lib/placement/board.js';
import {createIndexedBoard} from '#lib/placement/indexer/board.js';
import {emptyBoard, zonesForCamera} from '#lib/placement/state.js';
import type {OnchainStateStore} from '#lib/onchain/state.js';
import type {BoardState} from '#lib/placement/state.js';

/**
 * THE INDEXER'S SWITCH, AT THE REFERENCE GAME'S BOARD (`#lib/placement/board.js`).
 *
 * Off (the template's default), the board is the skeleton's poller and nothing
 * indexed is built: no indexed store, so no worker can start. On, the board is
 * the game's processor folding its events in a worker, and the poller the
 * skeleton offers is never asked for.
 */

// Spied, not replaced: off must never call it, on must.
vi.mock('#lib/placement/indexer/board.js', {spy: true});

beforeEach(() => {
	vi.mocked(createIndexedBoard).mockClear();
});

const ADDRESS = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const deployments = {
	chain: {id: 31337},
	contracts: {
		Game: {address: ADDRESS, abi: [], startBlock: 0},
	},
} as unknown as Parameters<typeof createPlacementBoard>[1]['deployments'];

function polled(): OnchainStateStore<BoardState & {cycleNumber: number}> {
	return readable({step: 'Idle'}) as unknown as OnchainStateStore<
		BoardState & {cycleNumber: number}
	>;
}

function params(indexerEnabled: boolean, host = vi.fn()) {
	return {
		indexerEnabled,
		provider: {request: vi.fn()} as never,
		publicClient: {} as never,
		deployments,
		cycle: {commitPhaseDuration: 60, revealPhaseDuration: 30} as never,
		gate: readable(true),
		host,
	};
}

describe('createPlacementBoard', () => {
	it('off: the board is the skeleton poller, with the reference game reader, and nothing indexed is built', () => {
		const board = polled();
		const poll = vi.fn(() => board);
		const host = vi.fn();
		const result = createPlacementBoard({poll}, params(false, host));
		expect(result).toBe(board);
		expect(poll).toHaveBeenCalledTimes(1);
		const [asked] = poll.mock.calls[0] as unknown as [
			{zonesForCamera: unknown; emptyState: unknown; read: unknown},
		];
		expect(asked.zonesForCamera).toBe(zonesForCamera);
		expect(asked.emptyState).toBe(emptyBoard);
		expect(typeof asked.read).toBe('function');
		// Subscribing starts no host: there is no indexed store to start one.
		get(result);
		expect(host).not.toHaveBeenCalled();
		expect(createIndexedBoard).not.toHaveBeenCalled();
	});

	it('on: the board is the indexed store, and the poller is never asked for', () => {
		const poll = vi.fn(polled);
		const result = createPlacementBoard({poll}, params(true));
		expect(poll).not.toHaveBeenCalled();
		expect(createIndexedBoard).toHaveBeenCalledTimes(1);
		expect(result).toBe(vi.mocked(createIndexedBoard).mock.results[0].value);
	});
});
