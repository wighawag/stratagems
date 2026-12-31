import {describe, expect, it, vi} from 'vitest';
import {get, readable} from 'svelte/store';
import {encodeAbiParameters, encodeEventTopics} from 'viem';
import {
	CREATION_LOOKED_FOR_MS,
	createCreatedTable,
} from '#lib/game/lobby/created-table.js';
import {
	createTablesLobby,
	FACTORY_ABI,
	NO_GAME_OPTIONS,
	type TableSummary,
} from '#lib/game/lobby/table.js';

/**
 * THE TABLE BEING CREATED IS OPENED HOWEVER ITS CREATION ENDS: a creator who
 * reloaded while it was pending, or whose wait for the receipt failed, was left
 * on the lobby with a table nobody opened (conquest, on Sepolia).
 */
const CREATOR = '0x000000000000000000000000000000000000c0de' as const;
const OTHER = '0x0000000000000000000000000000000000000b0b' as const;
const FACTORY = '0x00000000000000000000000000000000000fac70' as const;
const at = (n: number) => `0x${String(n).repeat(40)}` as `0x${string}`;

function mapStorage() {
	const kept = new Map<string, string>();
	return {
		kept,
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
		removeItem: (key: string) => void kept.delete(key),
	};
}

describe('the note of a table being created', () => {
	const table = (n: number, creator: string) =>
		({
			address: at(n),
			creator,
			seats: 2,
			cycles: 10,
			gameOptions: NO_GAME_OPTIONS,
		}) as unknown as TableSummary;
	const asked = table(0, CREATOR);

	function setup() {
		const storage = mapStorage();
		let time = 1_800_000_000_000;
		const page = (key = 'here') =>
			createCreatedTable({storage, key: () => key, now: () => time});
		return {page, storage, pass: (ms: number) => (time += ms)};
	}

	it('finds the new one of its creator, after a reload', () => {
		const {page} = setup();
		page().begin(asked, [table(1, CREATOR)]);
		const reloaded = page();
		const others = [table(2, OTHER), table(1, CREATOR)];
		expect(reloaded.found(others)).toBeUndefined();
		expect(
			reloaded.found([table(3, CREATOR.replace('c0de', 'C0dE')), ...others]),
		).toBe(at(3));
		reloaded.forget();
		expect(page().found([table(3, CREATOR)])).toBeUndefined();
	});

	it('is not looked for unless one was being created, nor for ever', () => {
		const {page, pass} = setup();
		expect(page().found([table(1, CREATOR)])).toBeUndefined();
		page().begin(asked, []);
		pass(CREATION_LOOKED_FOR_MS + 1);
		expect(page().found([table(1, CREATOR)])).toBeUndefined();
	});

	it("is the deployment's own", () => {
		const {page} = setup();
		page('here').begin(asked, []);
		expect(page('elsewhere').found([table(1, CREATOR)])).toBeUndefined();
	});

	it('is no more than a missing note where storage is refused or broken', () => {
		const refuses = () => {
			throw new Error('refused');
		};
		const refused = createCreatedTable({
			storage: {getItem: refuses, setItem: refuses, removeItem: refuses},
			key: () => 'here',
		});
		refused.begin(asked, []);
		refused.forget();
		expect(refused.found([table(1, CREATOR)])).toBeUndefined();
		const {page, storage} = setup();
		storage.setItem('here', '{"before":[]}');
		expect(page().found([table(1, CREATOR)])).toBeUndefined();
	});
});

/** A chain whose tables and receipt the test decides, and pages of one tab on it. */
function aTab(accountData?: {get(): {flush(): Promise<void>}}) {
	const storage = mapStorage();
	const clock = {
		cyclePolicy: 2,
		commitPhaseDuration: 45,
		revealPhaseDuration: 15,
	};
	const games: {
		address: `0x${string}`;
		creator: `0x${string}`;
		seats: number;
	}[] = [];
	let answer!: {resolve(receipt: unknown): void; reject(error: Error): void};
	const writeContract = vi.fn(async () => `0x${'33'.repeat(32)}` as const);
	const deps = {
		publicClient: {
			waitForTransactionReceipt: vi.fn(
				() => new Promise((resolve, reject) => (answer = {resolve, reject})),
			),
			readContract: vi.fn(async ({address, functionName}: any) => {
				if (functionName === 'numGames') return BigInt(games.length);
				if (functionName === 'getGames') return games.map((g) => g.address);
				if (functionName === 'getEnd') return [0n, 0n, false];
				if (functionName === 'getGameOptions') return NO_GAME_OPTIONS;
				const {creator, seats} = games.find((g) => g.address === address)!;
				return [{creator, seats, started: false, cycles: 10}, []];
			}),
		},
		accountExecutor: readable({
			status: 'ready',
			client: {writeContract},
			account: CREATOR,
			address: CREATOR,
		}),
		connection: {ensureConnected: vi.fn(async () => undefined)},
		deployments: {get: () => ({chain: {id: 31337, genesisHash: '0x9e'}})},
		balanceCheck: {
			ensureCanAfford: vi.fn(async (request: any) => request.contract),
		},
		accountBalance: readable({step: 'Loaded', value: 1n}),
		accountData,
	};
	/** The lobby as a page makes it, and every table it was told to open. */
	const page = () => {
		const lobby = createTablesLobby({
			deps: deps as never,
			lobby: {
				factory: () => ({
					address: FACTORY,
					linkedData: {defaultTableClock: clock},
				}),
			} as never,
			storage,
		});
		const opened: string[] = [];
		const leave = lobby.creating.subscribe((state) => {
			if (state.step === 'Created') opened.push(state.table);
		});
		return {...lobby, opened, leave};
	};
	const receiptOf = (game: `0x${string}`) => ({
		logs: [
			{
				address: FACTORY,
				topics: encodeEventTopics({
					abi: FACTORY_ABI,
					eventName: 'GameCreated',
					args: {game, creator: CREATOR},
				}),
				data: encodeAbiParameters(
					[
						{type: 'uint8'},
						{type: 'uint16'},
						{type: 'bytes32'},
						{type: 'uint8'},
						{type: 'uint32'},
						{type: 'uint32'},
					],
					[2, 10, NO_GAME_OPTIONS, 2, 45, 15],
				),
			},
		],
	});
	return {
		page,
		storage,
		writeContract,
		mined: (
			address: `0x${string}`,
			creator = CREATOR as `0x${string}`,
			seats = 2,
		) => void games.unshift({address, creator, seats}),
		receipt: (game: `0x${string}`) => answer.resolve(receiptOf(game)),
		noReceipt: () => answer.reject(new Error('Timed out')),
		sent: () =>
			vi.waitFor(() =>
				expect(deps.publicClient.waitForTransactionReceipt).toHaveBeenCalled(),
			),
	};
}

describe('the lobby and the table being created', () => {
	it('opens it after a reload, from the list, once', async () => {
		const tab = aTab();
		tab.mined(at(1));
		void tab.page().create(2);
		await tab.sent();

		const reloaded = tab.page();
		await reloaded.refresh();
		expect(reloaded.opened).toEqual([]);
		tab.mined(at(2), OTHER);
		await reloaded.refresh();
		expect(reloaded.opened).toEqual([]);
		tab.mined(at(3));
		await reloaded.refresh();
		await reloaded.refresh();
		expect(reloaded.opened).toEqual([at(3)]);

		// and coming back to the lobby opens nothing
		const back = tab.page();
		await back.refresh();
		expect(back.opened).toEqual([]);
	});

	it('is not opened once another one is being created, a save later', async () => {
		let saved = () => {};
		const flush = vi.fn(() => new Promise<void>((r) => (saved = r)));
		const tab = aTab({get: () => ({flush})});
		void tab.page().create(2);
		await tab.sent();

		const reloaded = tab.page();
		tab.mined(at(3));
		const looking = reloaded.refresh();
		await vi.waitFor(() => expect(flush).toHaveBeenCalled());
		void reloaded.create(5);
		saved();
		await looking;
		expect(reloaded.opened).toEqual([]);
		expect(get(reloaded.creating)).toMatchObject({step: 'Creating', seats: 5});
	});

	it('opens it once when the list has it before the receipt', async () => {
		const tab = aTab();
		const page = tab.page();
		const creating = page.create(2);
		await tab.sent();
		tab.mined(at(3));
		await page.refresh();
		tab.receipt(at(3));
		expect(await creating).toBe(at(3));
		expect(page.opened).toEqual([at(3)]);
	});

	it('opens it once when the receipt comes first', async () => {
		const tab = aTab();
		const page = tab.page();
		const creating = page.create(2);
		await tab.sent();
		tab.mined(at(3));
		tab.receipt(at(3));
		await creating;
		await page.refresh();
		expect(page.opened).toEqual([at(3)]);
		expect(tab.storage.kept.size).toBe(0);
	});

	it('opens it although the wait for its receipt failed', async () => {
		const early = aTab();
		const page = early.page();
		const creating = page.create(2);
		await early.sent();
		early.noReceipt();
		expect(await creating).toBeUndefined();
		expect(get(page.creating).step).toBe('Failed');
		early.mined(at(3));
		await page.refresh();
		expect(page.opened).toEqual([at(3)]);
	});

	it('opens it when the creator comes back to a lobby they had left', async () => {
		const tab = aTab();
		const left = tab.page();
		const creating = left.create(2);
		await tab.sent();
		left.leave();
		tab.mined(at(3));
		tab.receipt(at(3));
		await creating;
		expect(left.opened).toEqual([]);
		const back = tab.page();
		await back.refresh();
		expect(back.opened).toEqual([at(3)]);
	});

	it('opens the one last asked for, not another of theirs on its way', async () => {
		const tab = aTab();
		void tab.page().create(2);
		await tab.sent();
		const reloaded = tab.page();
		void reloaded.create(4);
		await vi.waitFor(() => expect(tab.writeContract).toHaveBeenCalledTimes(2));
		tab.mined(at(1));
		await reloaded.refresh();
		expect(reloaded.opened).toEqual([]);
		tab.mined(at(2), CREATOR, 4);
		await reloaded.refresh();
		await vi.waitFor(() => expect(reloaded.opened).toEqual([at(2)]));
	});

	it('waits for no receipt once the list has it, so one that comes late says nothing', async () => {
		const tab = aTab();
		const page = tab.page();
		const creating = page.create(2);
		await tab.sent();
		tab.mined(at(3));
		await page.refresh();
		expect(await creating).toBe(at(3));
		void page.create(4);
		tab.noReceipt();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(get(page.creating)).toMatchObject({step: 'Creating', seats: 4});
		expect(page.opened).toEqual([at(3)]);
	});

	it('looks for nothing when the creator refused to send it', async () => {
		const tab = aTab();
		tab.writeContract.mockRejectedValueOnce(
			Object.assign(new Error('no'), {code: 4001}),
		);
		const page = tab.page();
		await page.create(2);
		expect(tab.storage.kept.size).toBe(0);
		tab.mined(at(3));
		await page.refresh();
		expect(page.opened).toEqual([]);
	});
});
