import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {get} from 'svelte/store';
import {createPublicClient, custom} from 'viem';
import {
	isNothingThere,
	onceTableSeen,
	tableNotSeenMs,
} from '#lib/game/lobby/not-seen-yet.js';
import {
	createTablesLobby,
	createTableStore,
	LOBBY_ABI,
	resolveTable,
	tableCodeOf,
	type TableResolution,
} from '#lib/game/lobby/table.js';
import {createContextOpening} from '#lib/context/table-gate.js';

/**
 * A TABLE JUST CREATED, ASKED OF A NODE THAT IS A BLOCK BEHIND: nothing at its
 * address yet, which is looked for again before the page says it is no table.
 */

const TABLE = '0x1111111111111111111111111111111111111111' as const;
const IMPLEMENTATION = '0x2222222222222222222222222222222222222222' as const;
const CLOCK = {
	cyclePolicy: 2,
	commitPhaseDuration: 45,
	revealPhaseDuration: 15,
};
const FAST = {properties: {averageBlockTimeMs: 1_000}};

const NOTHING: TableResolution = {
	kind: 'not-a-table',
	address: TABLE,
	reason: 'There is no contract at this address.',
	nothingThere: true,
};
const THERE: TableResolution = {
	kind: 'table',
	table: {address: TABLE, openedAtBlock: 7, clock: CLOCK},
};

/** What viem throws for a contract read where the node has no code. */
async function readOfNothing(): Promise<unknown> {
	const client = createPublicClient({
		transport: custom({request: async () => '0x'}, {retryCount: 0}),
	});
	return client
		.readContract({address: TABLE, abi: LOBBY_ABI, functionName: 'getRoster'})
		.then(
			() => {
				throw new Error('it was read');
			},
			(error) => error,
		);
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('how long a table may not be seen', () => {
	it('is a little over a block, and five seconds at the least', () => {
		expect(tableNotSeenMs({properties: {averageBlockTimeMs: 12_000}})).toBe(
			18_000,
		);
		expect(tableNotSeenMs(FAST)).toBe(5_000);
		expect(tableNotSeenMs(undefined)).toBe(18_000);
	});
});

describe('looking again', () => {
	it('finds the table once a node has it, and says once that it waits', async () => {
		let looks = 0;
		const waiting = vi.fn();
		const found = onceTableSeen(
			async () => (++looks <= 3 ? NOTHING : THERE),
			5_000,
			waiting,
		);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(await found).toEqual(THERE);
		expect(looks).toBe(4);
		expect(waiting).toHaveBeenCalledTimes(1);
	});

	it('ends, and says nothing is there', async () => {
		let over = false;
		const look = vi.fn(async () => NOTHING);
		const found = onceTableSeen(look, 5_000);
		void found.then(() => (over = true));
		await vi.advanceTimersByTimeAsync(4_900);
		expect(over).toBe(false);
		await vi.advanceTimersByTimeAsync(200);
		expect(over).toBe(true);
		expect(await found).toEqual(NOTHING);
	});

	it.each([
		['a contract that is no table', '0x6080604052', 1],
		['a clone never opened', tableCodeOf(IMPLEMENTATION, CLOCK), 0],
	])('looks once at %s', async (_what, code, seats) => {
		const getCode = vi.fn(async () => code);
		const waiting = vi.fn();
		const resolution = await onceTableSeen(
			() =>
				resolveTable(
					{
						getCode,
						readContract: async () => [{seats, openedAtBlock: 7}, []],
					} as never,
					TABLE,
					IMPLEMENTATION,
				),
			5_000,
			waiting,
		);
		expect(resolution.kind).toBe('not-a-table');
		expect(getCode).toHaveBeenCalledTimes(1);
		expect(waiting).not.toHaveBeenCalled();
	});

	it('looks again when the code came from one node and the roster from one that is behind', async () => {
		const nothing = await readOfNothing();
		expect(isNothingThere(nothing)).toBe(true);
		expect(isNothingThere(new Error('fetch failed'))).toBe(false);
		let reads = 0;
		const found = onceTableSeen(
			() =>
				resolveTable(
					{
						getCode: async () => tableCodeOf(IMPLEMENTATION, CLOCK),
						readContract: async () => {
							if (++reads === 1) throw nothing;
							return [{seats: 2, openedAtBlock: 7}, []];
						},
					} as never,
					TABLE,
					IMPLEMENTATION,
				),
			5_000,
		);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await found).toEqual(THERE);
	});
});

describe('the gate', () => {
	it('says it is still looking, then opens the table', async () => {
		let looks = 0;
		const opening = createContextOpening({
			table: TABLE,
			implementation: () => IMPLEMENTATION,
			chain: () => FAST,
			reader: async () => ({}) as never,
			compose: (table) => ({table}),
			resolve: async () => (++looks <= 2 ? NOTHING : THERE),
		});
		expect(get(opening)).toEqual({step: 'Opening', address: TABLE});
		await vi.advanceTimersByTimeAsync(0);
		expect(get(opening)).toEqual({
			step: 'Opening',
			address: TABLE,
			lookingAgain: true,
		});
		await vi.advanceTimersByTimeAsync(2_000);
		expect(get(opening)).toMatchObject({step: 'Ready'});
	});

	it('refuses an address where nothing came, and looks no more', async () => {
		const resolve = vi.fn(async () => NOTHING);
		const opening = createContextOpening({
			table: TABLE,
			implementation: () => IMPLEMENTATION,
			chain: () => FAST,
			reader: async () => ({}) as never,
			compose: () => ({}),
			resolve,
		});
		await vi.advanceTimersByTimeAsync(5_100);
		expect(get(opening)).toMatchObject({step: 'NotATable'});
		const looks = resolve.mock.calls.length;
		await vi.advanceTimersByTimeAsync(20_000);
		expect(resolve).toHaveBeenCalledTimes(looks);
	});
});

describe("the table's own store, read right after", () => {
	async function storeWhoseReads(fail: unknown) {
		const store = createTableStore({
			deps: {
				publicClient: {
					readContract: async () => {
						throw fail;
					},
				},
				deployments: {get: () => ({chain: FAST})},
			} as never,
			table: TABLE,
			you: {subscribe: () => () => {}} as never,
		});
		await store.update();
		return store;
	}

	it('is still loading while a node has no table, then says why', async () => {
		const store = await storeWhoseReads(await readOfNothing());
		expect(get(store)).toEqual({step: 'Loading'});
		await vi.advanceTimersByTimeAsync(5_000);
		await store.update();
		expect(get(store)).toMatchObject({step: 'Failed'});
	});

	it('says any other failure at once', async () => {
		const store = await storeWhoseReads(new Error('fetch failed'));
		expect(get(store)).toEqual({step: 'Failed', message: 'fetch failed'});
	});
});

describe("the lobby's list", () => {
	it('stays as it was while a node has no roster for a table another one lists', async () => {
		let fail: unknown;
		const lobby = createTablesLobby({
			deps: {
				publicClient: {
					readContract: async ({functionName}: {functionName: string}) => {
						if (fail) throw fail;
						// how many tables there are, then which
						return functionName === 'numGames' ? 0n : [];
					},
				},
				deployments: {get: () => ({chain: FAST})},
			} as never,
			lobby: {factory: () => ({address: IMPLEMENTATION})} as never,
			storage: {getItem: () => null, setItem() {}, removeItem() {}} as never,
		});
		fail = await readOfNothing();
		await lobby.refresh();
		expect(get(lobby.tables).step, 'nothing was ever listed').toBe('Failed');
		fail = undefined;
		await lobby.refresh();
		fail = await readOfNothing();
		await lobby.refresh();
		expect(get(lobby.tables).step).toBe('Loaded');
		fail = new Error('fetch failed');
		await lobby.refresh();
		expect(get(lobby.tables).step).toBe('Failed');
	});
});
