import {describe, expect, it, vi} from 'vitest';
import {get, readable, writable} from 'svelte/store';
import {encodeAbiParameters, encodeEventTopics, parseAbi} from 'viem';
import {
	CREATE_TABLE_GAS,
	createTablesLobby,
	DEFAULT_TABLE_CYCLES,
	FACTORY_ABI,
	NO_GAME_OPTIONS,
} from '#lib/game/lobby/table.js';
import {InsufficientFundsError} from '#lib/core/transaction/index.js';

/**
 * CREATING A TABLE IS PAID BY THE ACCOUNT, so it goes through the balance
 * check like every other transaction the account pays for: a creator with no
 * ether meets the insufficient-funds modal and its faucet rather than the
 * node's raw error (found by stratagems' LAN rehearsal, where every newcomer
 * starts with nothing).
 */
const FACTORY = '0x00000000000000000000000000000000000fac70' as const;
const TABLE = '0x00000000000000000000000000000000000ab1e5' as const;
const CREATOR = '0x000000000000000000000000000000000000c0de' as const;
/** The clock the factory's record offers first (`defaultTableClock`). */
const DEFAULT_CLOCK = {
	cyclePolicy: 2,
	commitPhaseDuration: 45,
	revealPhaseDuration: 15,
};
const FACTORY_RECORD = {
	address: FACTORY,
	linkedData: {
		defaultTableClock: {
			cyclePolicy: '2',
			commitPhaseDuration: '45',
			revealPhaseDuration: '15',
		},
	},
};

function gameCreatedLog() {
	const topics = encodeEventTopics({
		abi: parseAbi([
			'event GameCreated(address indexed game, address indexed creator, uint8 seats, uint16 cycles, bytes32 gameOptions, (uint8 cyclePolicy, uint32 commitPhaseDuration, uint32 revealPhaseDuration) clock)',
		]),
		eventName: 'GameCreated',
		args: {game: TABLE, creator: CREATOR},
	});
	return {
		address: FACTORY,
		topics,
		data: encodeAbiParameters(
			[
				{type: 'uint8'},
				{type: 'uint16'},
				{type: 'bytes32'},
				{
					type: 'tuple',
					components: [
						{name: 'cyclePolicy', type: 'uint8'},
						{name: 'commitPhaseDuration', type: 'uint32'},
						{name: 'revealPhaseDuration', type: 'uint32'},
					],
				},
			],
			[2, DEFAULT_TABLE_CYCLES, NO_GAME_OPTIONS, DEFAULT_CLOCK],
		),
		blockNumber: 1n,
		transactionHash: `0x${'11'.repeat(32)}`,
		logIndex: 0,
		blockHash: `0x${'22'.repeat(32)}`,
		transactionIndex: 0,
		removed: false,
	};
}

function setup(
	ensureCanAfford: (request: any, config: any) => Promise<unknown>,
) {
	const writeContract = vi.fn(async () => `0x${'33'.repeat(32)}` as const);
	const deps = {
		publicClient: {
			waitForTransactionReceipt: vi.fn(async () => ({
				logs: [gameCreatedLog()],
			})),
			readContract: vi.fn(async () => 0n),
		},
		accountExecutor: readable({
			status: 'ready',
			client: {writeContract},
			account: CREATOR,
			address: CREATOR,
		}),
		connection: {ensureConnected: vi.fn(async () => undefined)},
		deployments: {get: () => ({chain: {}})},
		balanceCheck: {ensureCanAfford: vi.fn(ensureCanAfford)},
		accountBalance: readable({step: 'Loaded', value: 0n}),
	};
	const lobby = {
		factory: () => FACTORY_RECORD,
		deploymentsAt: (d: unknown) => d,
	};
	const store = createTablesLobby({deps: deps as never, lobby: lobby as never});
	return {store, deps, writeContract};
}

describe('creating a table', () => {
	it('asks the balance check first, with the account paying, then sends what it returns', async () => {
		const {store, deps, writeContract} = setup(async (request) => ({
			...request.contract,
			gas: 123n,
		}));
		expect((await store.create(2))?.toLowerCase()).toBe(TABLE);

		const [request, config] = deps.balanceCheck.ensureCanAfford.mock.calls[0];
		expect(request.contract.address).toBe(FACTORY);
		expect(request.contract.abi).toBe(FACTORY_ABI);
		expect(request.contract.functionName).toBe('createGame');
		// No count, no options, no clock: the default count, none, and the
		// clock the factory offers first.
		expect(request.contract.args).toEqual([
			2,
			DEFAULT_TABLE_CYCLES,
			NO_GAME_OPTIONS,
			DEFAULT_CLOCK,
		]);
		expect(config.sender).toBe(CREATOR);
		expect(config.balance).toBe(deps.accountBalance);
		// what the check returned is what is sent
		expect((writeContract.mock.calls[0] as unknown[])[0]).toMatchObject({
			functionName: 'createGame',
			gas: 123n,
		});
		const created = get(store.creating);
		expect(created.step).toBe('Created');
		expect((created as {table: string}).table.toLowerCase()).toBe(TABLE);
	});

	/** The account's data with a save under way, as `saving` settles. */
	function withASave(saving: Promise<void>) {
		const all = setup(async (request) => request.contract);
		const flush = vi.fn(() => saving);
		Object.assign(all.deps, {accountData: {get: () => ({flush})}});
		return {...all, flush};
	}

	it('says the table is there once the account data is saved, for the page then leaves', async () => {
		let saved = () => {};
		const {store, flush} = withASave(new Promise((r) => (saved = r)));
		const creating = store.create(2);
		await vi.waitFor(() => expect(flush).toHaveBeenCalled());
		expect(get(store.creating).step).toBe('Creating');
		saved();
		expect((await creating)?.toLowerCase()).toBe(TABLE);
		expect(get(store.creating).step).toBe('Created');
	});

	it('says so all the same when that save fails', async () => {
		const {store} = withASave(Promise.reject(new Error('timed out')));
		await store.create(2);
		expect(get(store.creating).step).toBe('Created');
	});

	it('says so all the same when that save never ends', async () => {
		vi.useFakeTimers();
		try {
			const {store} = withASave(new Promise(() => {}));
			const creating = store.create(2);
			await vi.advanceTimersByTimeAsync(4_000);
			expect(get(store.creating).step).toBe('Creating');
			await vi.advanceTimersByTimeAsync(1_500);
			await creating;
			expect(get(store.creating).step).toBe('Created');
		} finally {
			vi.useRealTimers();
		}
	});

	it('goes back to idle, sending nothing, when the creator stops at the insufficient-funds modal', async () => {
		const {store, writeContract} = setup(async () => {
			throw new InsufficientFundsError(0n, 1n);
		});
		expect(await store.create(2)).toBeUndefined();
		expect(writeContract).not.toHaveBeenCalled();
		expect(get(store.creating)).toEqual({step: 'Idle'});
	});

	it("sends the creator's count of cycles, kept inside the bounds, and the game's options", async () => {
		const {store, deps} = setup(async (request) => request.contract);
		const options = `0x${'00'.repeat(31)}2a` as const;
		await store.create(3, {cycles: 4, gameOptions: options});
		expect(
			deps.balanceCheck.ensureCanAfford.mock.calls[0][0].contract.args,
		).toEqual([3, 4, options, DEFAULT_CLOCK]);
		await store.create(3, {cycles: 1000});
		expect(
			deps.balanceCheck.ensureCanAfford.mock.calls[1][0].contract.args,
		).toEqual([3, 100, NO_GAME_OPTIONS, DEFAULT_CLOCK]);
	});

	it("sends the creator's clock, and refuses one no table can be played on without sending", async () => {
		const {store, deps, writeContract} = setup(
			async (request) => request.contract,
		);
		const manual = {
			cyclePolicy: 1,
			commitPhaseDuration: 0,
			revealPhaseDuration: 0,
		};
		await store.create(2, {clock: manual});
		expect(
			deps.balanceCheck.ensureCanAfford.mock.calls[0][0].contract.args,
		).toEqual([2, DEFAULT_TABLE_CYCLES, NO_GAME_OPTIONS, manual]);
		const sent = writeContract.mock.calls.length;
		expect(
			await store.create(2, {
				clock: {
					cyclePolicy: 0,
					commitPhaseDuration: 30,
					revealPhaseDuration: 0,
				},
			}),
		).toBeUndefined();
		expect(writeContract.mock.calls.length).toBe(sent);
		expect(get(store.creating)).toEqual({
			step: 'Failed',
			message: 'A table cannot be played on this clock.',
		});
	});

	it('offers the speeds, the factory default chosen first', () => {
		const {store} = setup(async (request) => request.contract);
		const {offered, chosen} = store.speeds();
		expect(chosen).toBe('quick');
		expect(offered.find((s) => s.id === chosen)?.clock).toEqual(DEFAULT_CLOCK);
		expect(offered.map((s) => s.id)).toEqual([
			'pace',
			'quick',
			'relaxed',
			'daily',
		]);
	});
});

/**
 * AN ACCOUNT THAT CANNOT SEND (a hosted one, signed in by email, in a browser
 * with no wallet) creates its table from this browser's key, funded by the
 * faucet when it holds too little. Found on conquest's demo: /lobby/ said
 * "Connect a wallet to create a table" while the faucet was right there.
 */
const KEY = '0x00000000000000000000000000000000000000bb' as const;

function hosted(
	options: {keyBalance?: bigint; fundSigner?: boolean; fee?: bigint} = {},
) {
	let keyBalance = options.keyBalance ?? 0n;
	const keyWrite = vi.fn(async () => `0x${'44'.repeat(32)}` as const);
	const fundSigner = vi.fn(async (address: `0x${string}`) => {
		expect(address).toBe(KEY);
		keyBalance += 10n ** 16n;
		return {status: 'funded' as const, dispensed: 10n ** 16n};
	});
	const signer = writable<any>({
		status: 'ready',
		client: {writeContract: keyWrite},
		account: KEY,
		address: KEY,
	});
	const deps = {
		publicClient: {
			waitForTransactionReceipt: vi.fn(async () => ({
				logs: [gameCreatedLog()],
			})),
			readContract: vi.fn(async () => 0n),
			getBalance: vi.fn(async () => keyBalance),
		},
		accountExecutor: readable({status: 'cannot-send'}),
		signerExecutor: signer,
		connection: {ensureConnected: vi.fn(async () => undefined)},
		deployments: {get: () => ({chain: {}})},
		gasFee: readable(
			options.fee === undefined
				? {step: 'Idle'}
				: {
						step: 'Loaded',
						baseFeePerGas: options.fee,
						average: {maxPriorityFeePerGas: 0n},
					},
		),
		balanceCheck: {
			ensureCanAfford: vi.fn(async (request: any) => request.contract),
		},
		accountBalance: readable({step: 'Loaded', value: 0n}),
	};
	const lobby = {
		factory: () => FACTORY_RECORD,
		deploymentsAt: (d: unknown) => d,
	};
	const store = createTablesLobby({
		deps: deps as never,
		lobby: lobby as never,
		fundSigner: options.fundSigner === false ? undefined : fundSigner,
	});
	return {store, deps, keyWrite, fundSigner, signer};
}

describe('creating a table from an account that cannot send', () => {
	it('asks for test funds on a click, then the key creates it', async () => {
		const {store, keyWrite, fundSigner} = hosted();
		expect(await store.create(3, {cycles: 4})).toBeUndefined();
		const funding = get(store.creating);
		expect(funding).toMatchObject({step: 'Funding', address: KEY});
		expect(fundSigner).not.toHaveBeenCalled();
		expect(keyWrite).not.toHaveBeenCalled();

		expect((await store.claim())?.toLowerCase()).toBe(TABLE);
		expect(fundSigner).toHaveBeenCalledTimes(1);
		expect((keyWrite.mock.calls[0] as unknown[])[0]).toMatchObject({
			functionName: 'createGame',
			args: [3, 4, NO_GAME_OPTIONS, DEFAULT_CLOCK],
			account: KEY,
		});
		expect(get(store.creating).step).toBe('Created');
	});

	it('creates it although the node asked has not seen the funds yet, and says nothing of being short', async () => {
		const {store, deps, keyWrite} = hosted();
		await store.create(2);
		keyWrite.mockRejectedValueOnce(
			new Error('insufficient funds for gas * price + value: balance 0'),
		);
		vi.useFakeTimers();
		try {
			const claiming = store.claim();
			await vi.runAllTimersAsync();
			expect((await claiming)?.toLowerCase()).toBe(TABLE);
		} finally {
			vi.useRealTimers();
		}
		expect(keyWrite).toHaveBeenCalledTimes(2);
		expect(
			(deps.balanceCheck.ensureCanAfford.mock.calls[0] as unknown[])[1],
		).toMatchObject({
			sender: KEY,
			justFunded: expect.objectContaining({within: 36_000}),
		});
	});

	it('creates nothing when the account changed while the node had not seen the funds', async () => {
		const {store, keyWrite, signer} = hosted();
		await store.create(2);
		keyWrite.mockRejectedValue(new Error('insufficient funds for gas'));
		vi.useFakeTimers();
		try {
			const claiming = store.claim();
			await vi.advanceTimersByTimeAsync(0);
			signer.set({status: 'not-connected'});
			await vi.runAllTimersAsync();
			expect(await claiming).toBeUndefined();
		} finally {
			vi.useRealTimers();
		}
		expect(keyWrite).toHaveBeenCalledTimes(1);
		expect(get(store.creating)).toEqual({step: 'Idle'});
	});

	it('creates it straight away when the key already holds enough', async () => {
		const {store, keyWrite, fundSigner} = hosted({keyBalance: 10n ** 16n});
		expect((await store.create(2))?.toLowerCase()).toBe(TABLE);
		expect(fundSigner).not.toHaveBeenCalled();
		expect(keyWrite).toHaveBeenCalledTimes(1);
	});

	it('stays on the funding step when the faucet is closed or refuses', async () => {
		const {store, keyWrite, fundSigner} = hosted();
		await store.create(2);
		fundSigner.mockResolvedValueOnce({status: 'cancelled'} as never);
		expect(await store.claim()).toBeUndefined();
		expect(get(store.creating).step).toBe('Funding');
		fundSigner.mockResolvedValueOnce({
			status: 'error',
			message: 'one claim a day',
			details: '',
		} as never);
		await store.claim();
		expect(get(store.creating)).toMatchObject({
			step: 'Funding',
			error: expect.stringMatching(/one claim a day/),
		});
		expect(keyWrite).not.toHaveBeenCalled();
	});

	it('still asks for a wallet when there is no faucet', async () => {
		const {store} = hosted({fundSigner: false});
		await store.create(2);
		expect(get(store.creating)).toMatchObject({
			step: 'Failed',
			message: expect.stringMatching(/wallet/i),
		});
	});
});

describe('creating a table from the key, against the races', () => {
	it('creates one table, not two, when Create is pressed while the faucet is busy', async () => {
		const {store, keyWrite, fundSigner} = hosted();
		await store.create(2);
		let answer!: (value: never) => void;
		fundSigner.mockImplementationOnce(
			() => new Promise((resolve) => (answer = resolve as never)),
		);
		const claiming = store.claim();
		expect(await store.create(2)).toBeUndefined();
		answer({status: 'funded', dispensed: 10n ** 16n} as never);
		await claiming;
		expect(keyWrite).toHaveBeenCalledTimes(1);
	});

	it('creates nothing when the account changed while the faucet was busy', async () => {
		const {store, keyWrite, fundSigner, signer} = hosted();
		await store.create(2);
		let answer!: (value: never) => void;
		fundSigner.mockImplementationOnce(
			() => new Promise((resolve) => (answer = resolve as never)),
		);
		const claiming = store.claim();
		signer.set({status: 'not-connected'});
		answer({status: 'funded', dispensed: 10n ** 16n} as never);
		expect(await claiming).toBeUndefined();
		expect(keyWrite).not.toHaveBeenCalled();
	});

	it('keeps back the gas of creating, at the chain fee', async () => {
		const short = hosted({fee: 1n, keyBalance: CREATE_TABLE_GAS - 1n});
		await short.store.create(2);
		expect(get(short.store.creating).step).toBe('Funding');
		const enough = hosted({fee: 1n, keyBalance: CREATE_TABLE_GAS});
		await enough.store.create(2);
		expect(enough.keyWrite).toHaveBeenCalledTimes(1);
	});
});
