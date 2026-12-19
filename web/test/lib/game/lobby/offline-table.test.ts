import {describe, it, expect} from 'vitest';
import {decodeFunctionData, getAddress} from 'viem';
import {
	offlineSeatLabels,
	offlineTableCreator,
	seatTheOfflineTable,
} from '#lib/game/lobby/offline-table.js';
import {FACTORY_ABI, LOBBY_ABI, tableCodeOf} from '#lib/game/lobby/table.js';
import {seatsPlayedByTheWorld, tableOf} from '#lib/game/lobby/seats.js';
import {TABLE_SEATS} from '#lib/game/lobby/lobby.js';

/**
 * THE OFFLINE TABLE'S GAME-AGNOSTIC HALF (stratagems' plan, step OT3, OT3-2):
 * who creates the table, the boot's steps around the game's stake, and the
 * panel's names for the seats. The steps against a real world (a chain, the
 * game's deploy, its factory) are `test/lib/placement/embedded-world.test.ts`'s.
 */

const ALICE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
// not one of the world's seats' keys (hardhat's third account is one)
const BOB = '0x0000000000000000000000000000000000000B0B' as const;
const MANUAL = {cyclePolicy: 1, commitPhaseDuration: 0, revealPhaseDuration: 0};
const CHAIN = {
	id: 31337,
	name: 'Offline',
	nativeCurrency: {name: 'Ether', symbol: 'ETH', decimals: 18},
	rpcUrls: {default: {http: [] as string[]}},
};

describe('offlineTableCreator', () => {
	it("sends as the wallet's first account, through the wallet's own provider", async () => {
		const sent: {method: string; params?: unknown}[] = [];
		const underlyingProvider = {
			request: async ({method, params}: {method: string; params?: unknown}) => {
				sent.push({method, params});
				if (method === 'eth_chainId') return '0x7a69';
				if (method === 'eth_sendTransaction') return `0x${'11'.repeat(32)}`;
				throw new Error(`unexpected ${method}`);
			},
		};
		const creator = offlineTableCreator(
			{
				accounts: [ALICE, BOB],
				handle: {walletProvider: {underlyingProvider}} as never,
			},
			CHAIN,
		);
		expect(creator.address).toBe(ALICE);
		const factory = '0x00000000000000000000000000000000000000fa' as const;
		const hash = await creator.writeContract({
			address: factory,
			abi: FACTORY_ABI,
			functionName: 'createGame',
			args: [3, 2, `0x${'00'.repeat(32)}`, MANUAL],
		});
		expect(hash).toBe(`0x${'11'.repeat(32)}`);
		const transaction = sent.find(
			(request) => request.method === 'eth_sendTransaction',
		)!;
		const [tx] = transaction.params as [
			{from: `0x${string}`; to: `0x${string}`; data: `0x${string}`},
		];
		expect(getAddress(tx.from)).toBe(ALICE);
		expect(getAddress(tx.to)).toBe(getAddress(factory));
		expect(
			decodeFunctionData({abi: FACTORY_ABI, data: tx.data}).functionName,
		).toBe('createGame');

		// and with a value, as a game seats this account by it
		await creator.writeContract({
			address: factory,
			abi: FACTORY_ABI,
			functionName: 'createGame',
			args: [3, 2, `0x${'00'.repeat(32)}`, MANUAL],
			value: 7n,
		});
		const [paid] = sent.filter((r) => r.method === 'eth_sendTransaction')[1]
			.params as [{value?: `0x${string}`}];
		expect(BigInt(paid.value!)).toBe(7n);
	});
});

describe('seatTheOfflineTable', () => {
	it('refuses a stored record the chain does not hold, with nothing staked or started', async () => {
		const steps: string[] = [];
		let staked = 0;
		const reader = {
			readContract: async ({functionName}: {functionName: string}) => {
				if (functionName === 'numGames') return 0n;
				throw new Error(`unexpected ${functionName}`);
			},
		};
		const opened = await seatTheOfflineTable({
			reader: reader as never,
			creator: {
				address: ALICE,
				writeContract: async () => {
					throw new Error('nothing is sent');
				},
			},
			factory: '0x00000000000000000000000000000000000000fa',
			implementation: '0x00000000000000000000000000000000000000fb',
			storage: {
				getItem: () => '0x00000000000000000000000000000000000000aa',
				setItem: () => {},
			},
			storageKey: 'offline-world:table',
			seats: 2,
			cycles: 2,
			gameOptions: `0x${'00'.repeat(32)}`,
			clock: MANUAL,
			stake: async () => {
				staked++;
			},
			onStep: (what) => steps.push(what),
		});
		expect(opened.kind).toBe('incoherent');
		expect(staked).toBe(0);
		expect(steps).toEqual(['setting the table']);
	});
});

/**
 * A world holding one table of ALICE's, recorded, with whatever `started` says:
 * the reads `seatTheOfflineTable` makes, and the transactions its creator sends.
 */
function aWorldWithATable(started: () => boolean) {
	const TABLE = '0x00000000000000000000000000000000000000aa' as const;
	const IMPLEMENTATION = '0x00000000000000000000000000000000000000fb' as const;
	const sent: {
		address: `0x${string}`;
		functionName: string;
		args?: readonly unknown[];
		abi: unknown;
	}[] = [];
	const reader = {
		getCode: async () => tableCodeOf(IMPLEMENTATION, MANUAL),
		readContract: async ({functionName}: {functionName: string}) => {
			if (functionName === 'numGames') return 1n;
			if (functionName === 'getGames') return [TABLE];
			if (functionName === 'getRoster')
				return [
					{
						creator: ALICE,
						seats: 2,
						started: started(),
						cycles: 2,
						startedWith: 0,
						openedAtBlock: 7,
					},
					[],
				];
			if (functionName === 'getEnd') return [0n, 0n, false];
			if (functionName === 'getGameOptions') return `0x${'00'.repeat(32)}`;
			throw new Error(`unexpected ${functionName}`);
		},
		waitForTransactionReceipt: async () => ({status: 'success', logs: []}),
	};
	const params = {
		reader: reader as never,
		creator: {
			address: ALICE,
			writeContract: async (request: (typeof sent)[number]) => {
				sent.push(request);
				return `0x${'22'.repeat(32)}` as const;
			},
		},
		factory: '0x00000000000000000000000000000000000000fa' as const,
		implementation: IMPLEMENTATION,
		storage: {getItem: () => TABLE, setItem: () => {}},
		storageKey: 'offline-world:table',
		seats: 2,
		cycles: 2,
		gameOptions: `0x${'00'.repeat(32)}` as const,
		clock: MANUAL,
		stake: async () => {},
	};
	return {TABLE, sent, params};
}

describe('seatTheOfflineTable starting the table', () => {
	it("sends the base's start() when the game says nothing of it", async () => {
		const world = aWorldWithATable(() => false);
		const opened = await seatTheOfflineTable(world.params);
		expect(opened.kind).toBe('table');
		expect(world.sent).toHaveLength(1);
		expect(world.sent[0].address).toBe(world.TABLE);
		expect(world.sent[0].functionName).toBe('start');
		expect(world.sent[0].args).toBeUndefined();
		expect(world.sent[0].abi).toBe(LOBBY_ABI);
	});

	it("sends the game's start, built from the table once every seat is staked", async () => {
		const world = aWorldWithATable(() => false);
		const order: string[] = [];
		const START_WITH_A_MAP = [
			{
				type: 'function',
				name: 'start',
				stateMutability: 'nonpayable',
				inputs: [{name: 'systems', type: 'uint256[]'}],
				outputs: [],
			},
		] as const;
		const opened = await seatTheOfflineTable({
			...world.params,
			stake: async () => {
				order.push('stake');
			},
			startCall: async (table) => {
				order.push(`start ${table.address} ${table.openedAtBlock}`);
				return {abi: START_WITH_A_MAP, functionName: 'start', args: [[1n, 2n]]};
			},
		});
		expect(opened.kind).toBe('table');
		expect(order).toEqual(['stake', `start ${world.TABLE} 7`]);
		expect(world.sent).toHaveLength(1);
		expect(world.sent[0]).toMatchObject({
			address: world.TABLE,
			functionName: 'start',
			args: [[1n, 2n]],
			abi: START_WITH_A_MAP,
		});
	});

	it('neither builds nor sends a start for a table that has started', async () => {
		const world = aWorldWithATable(() => true);
		let built = 0;
		await seatTheOfflineTable({
			...world.params,
			startCall: async () => {
				built++;
				return {abi: LOBBY_ABI, functionName: 'start'};
			},
		});
		expect(built).toBe(0);
		expect(world.sent).toEqual([]);
	});
});

describe('offlineSeatLabels', () => {
	it('names the other people here by their number and the world by its level', async () => {
		const table = tableOf(4, 2, ['greedy', 'random'], TABLE_SEATS);
		const world = seatsPlayedByTheWorld(table);
		// an identity the chain has to be asked for, as an avatar game's is
		const identityOf = async (address: `0x${string}`) => BigInt(address) + 1n;
		const label = await offlineSeatLabels({
			table,
			accounts: [ALICE, BOB],
			identityOf,
			levels: [
				{id: 'random', label: 'Random'},
				{id: 'greedy', label: 'Greedy'},
			],
		});
		expect(label(BigInt(ALICE) + 1n)).toBe('Player 1');
		expect(label(BigInt(BOB) + 1n)).toBe('Player 2');
		expect(label(BigInt(world[0].address) + 1n)).toBe('The world (Greedy)');
		// a random seat carries no level, and the lobby names it "The world"
		expect(label(BigInt(world[1].address) + 1n)).toBe('The world');
		expect(label(1n)).toBeUndefined();
	});

	it('names every world seat "The world" where the game offers no levels, with a synchronous identity', async () => {
		const table = tableOf(3, 1, [], TABLE_SEATS);
		const label = await offlineSeatLabels({
			table,
			accounts: undefined,
			identityOf: (address) => BigInt(address),
		});
		for (const seat of seatsPlayedByTheWorld(table)) {
			expect(label(BigInt(seat.address))).toBe('The world');
		}
		// no wallet yet: nobody here is named
		expect(label(BigInt(ALICE))).toBeUndefined();
	});
});
