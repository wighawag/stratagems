import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';
import {get} from 'svelte/store';

/**
 * THE WIRING BETWEEN THE FRAMEWORK'S LOBBY AND THIS WORLD.
 *
 * WHAT IS LEFT TO ASSERT HERE IS THE TWO ENDS, and that is the whole file. How a
 * lobby behaves - when it asks, when it must not ask again, what it remembers
 * before a boot - is `#lib/game/lobby/lobby.js`'s and is asserted against fake
 * deps in `test/lib/game/lobby/lobby.test.ts`, with nothing mocked. What is
 * THIS world's is which world gets started and which key says one is already
 * here, and both of those are things a mock can get wrong while every test
 * passes, which is why the last one below reads the real module.
 *
 * `#app-specific/offline` is mocked, and that is the point rather than a convenience: a
 * real boot would take a chain, a deploy and a browser to say the same thing.
 * The world's own half is asserted for real in `test/lib/placement/embedded-world.test.ts`,
 * against a chain.
 */
const started: {table: {occupant: {kind: string}}[]}[] = [];
/** What the mocked boot resolves to; a test may hand back a world. */
let booted: unknown = {step: 'Booting', what: 'in a test'};

vi.mock('#app-specific/offline', () => mockedWorld());
/**
 * The game's `#app-specific` module, as far as the lobby reads it: whether it
 * has tables (`lobby`). None by default, so the cases above are the world's in
 * every game; a test that wants tables mocks one.
 */
vi.mock('#app-specific', () => ({}));

/** What the mocked world was asked to set a table up with. */
const tablesStarted: {
	table: {occupant: {kind: string}}[];
	cycles: number;
	gameOptions: string;
}[] = [];
/** A world that can play a table offline, as the one export it adds. */
const withTables = {
	TABLE_STORAGE_KEY: 'offline-world:table',
	startOfflineTable: (choice: (typeof tablesStarted)[number]) => {
		tablesStarted.push(choice);
		return Promise.resolve(booted);
	},
};
const aGameLobby = {
	factory: () => ({address: '0x'}),
	implementation: () => ({address: '0x'}),
	deploymentsAt: (deployments: unknown) => deployments,
	options: {
		fields: [{id: 'size', label: 'Size', min: 1, max: 9, default: 5}],
		encode: (values: Record<string, number>) =>
			`0x${values.size.toString(16).padStart(64, '0')}`,
		describe: () => [],
	},
};

/** The mocked world; `extra` is what a test adds to its exports. */
function mockedWorld(extra: Record<string, unknown> = {}) {
	return {
		CHAIN_ID_STORAGE_KEY: 'offline-world:chain-id',
		startOfflineWorld: (params: {table: {occupant: {kind: string}}[]}) => {
			started.push(params);
			return Promise.resolve(booted);
		},
		...extra,
	};
}

const store = new Map<string, string>();
let reloads = 0;

/**
 * The module each test imported, so its claim can be released after it. The
 * lock is Node's own and process-wide, the way a browser's is origin-wide, so a
 * claim one test left held would refuse the next test's lobby.
 */
let imported: typeof import('#lib/offline-lobby.js') | undefined;
const releases: (() => Promise<void>)[] = [];

beforeEach(async () => {
	started.length = 0;
	tablesStarted.length = 0;
	booted = {step: 'Booting', what: 'in a test'};
	reloads = 0;
	store.clear();
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value),
		removeItem: (key: string) => void store.delete(key),
	});
	vi.stubGlobal('location', {reload: () => void reloads++});
	// THE LAST TEST'S `vi.doMock` RESETS LAND BEFORE THIS ONE QUEUES ITS OWN.
	// vitest registers queued mocks at the next import, all at once, so a reset
	// and a new mock of the same module with no import between them race, and
	// the reset sometimes won: a test that mocked tables read a game with none.
	vi.resetModules();
	await import('#app-specific');
	await import('#app-specific/offline');
	vi.resetModules();
});

afterEach(async () => {
	await imported?.offlineWorldClaim.release();
	imported = undefined;
	await Promise.all(releases.splice(0).map((release) => release()));
	vi.unstubAllGlobals();
});

/** A visit to `/offline/`, and one to `/offline/?continue` (a reload). */
const ARRIVING = {continueRequested: false};
const RELOADING = {continueRequested: true};

async function lobby() {
	imported = await import('#lib/offline-lobby.js');
	return imported.offlineLobby;
}

/**
 * The key the (mocked) world says it is remembered under, read rather than
 * spelled, so these cases hold unchanged in a game that versions the key.
 */
async function chainIdKey(): Promise<string> {
	return (await import('#app-specific/offline')).CHAIN_ID_STORAGE_KEY;
}

/**
 * Another tab holding the world: a claim of the same name, from the module the
 * lobby itself uses, whose reload releases the lock as closing a document does.
 */
async function anotherTabHolds(letGo: () => Promise<void> = async () => {}) {
	const {createWorldClaim} = await import('#lib/embedded/claim.js');
	let reloaded = 0;
	const other = createWorldClaim({
		name: 'offline-world',
		letGo,
		reload: () => {
			reloaded++;
			void other.release();
		},
	});
	expect(await other.claim()).toBe(true);
	releases.push(() => other.release());
	return {other, reloaded: () => reloaded};
}

describe('the offline world\u2019s lobby', () => {
	it('offers a table first, and the world, to a game with tables whose world can play them', async () => {
		vi.doMock('#app-specific/offline', () => mockedWorld(withTables));
		vi.doMock('#app-specific', () => ({lobby: aGameLobby}));
		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);
		expect(get(offlineLobby)).toMatchObject({
			step: 'Choosing',
			mode: 'table',
			modeChoices: ['table', 'world'],
		});
		expect(get(offlineLobby).optionFields.map((field) => field.id)).toEqual([
			'size',
		]);
		offlineLobby.chooseSeats(2);
		offlineLobby.chooseCycles(2);
		offlineLobby.chooseOption('size', 7);
		offlineLobby.sitDown(get(offlineLobby).seats);
		expect(started).toHaveLength(0);
		expect(tablesStarted).toHaveLength(1);
		expect(tablesStarted[0]).toMatchObject({
			cycles: 2,
			gameOptions: `0x${(7).toString(16).padStart(64, '0')}`,
		});
		expect(tablesStarted[0].table).toHaveLength(2);
		expect(store.get('offline-world:mode')).toBe('table');
		expect(store.get('offline-world:cycles')).toBe('2');
		expect(store.get('offline-world:game-options')).toBe(
			tablesStarted[0].gameOptions,
		);

		// Leaving the table is leaving the world: every record goes, the table's
		// address with it.
		const chainId = await chainIdKey();
		store.set(chainId, '9007199254740123');
		store.set('offline-world:table', '0x1234');
		offlineLobby.leaveTheTable();
		for (const key of [
			chainId,
			'offline-world:table',
			'offline-world:mode',
			'offline-world:cycles',
			'offline-world:game-options',
			'offline-world:seats',
		]) {
			expect(store.has(key), key).toBe(false);
		}
		vi.doMock('#app-specific/offline', () => mockedWorld());
		vi.doMock('#app-specific', () => ({}));
	});

	it('offers the world only to a game with tables whose world cannot play them yet', async () => {
		// A GAP (`test/offline-tables-boundary.test.ts`): online tables, no
		// `startOfflineTable`. A table the world could not boot is not offered.
		vi.doMock('#app-specific', () => ({lobby: aGameLobby}));
		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);
		expect(get(offlineLobby)).toMatchObject({
			mode: 'world',
			modeChoices: ['world'],
		});
		vi.doMock('#app-specific', () => ({}));
	});

	it('offers a table only, and starts one, to a game whose world declares tables only', async () => {
		vi.doMock('#app-specific/offline', () =>
			mockedWorld({...withTables, OFFLINE_MODES: ['table']}),
		);
		vi.doMock('#app-specific', () => ({lobby: aGameLobby}));
		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);
		expect(get(offlineLobby)).toMatchObject({
			step: 'Choosing',
			mode: 'table',
			modeChoices: ['table'],
		});
		offlineLobby.sitDown(get(offlineLobby).seats);
		expect(started).toHaveLength(0);
		expect(tablesStarted).toHaveLength(1);
		vi.doMock('#app-specific/offline', () => mockedWorld());
		vi.doMock('#app-specific', () => ({}));
	});

	it('offers the world only to a world that can play a table of a game with none', async () => {
		vi.doMock('#app-specific/offline', () => mockedWorld(withTables));
		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);
		expect(get(offlineLobby).modeChoices).toEqual(['world']);
		vi.doMock('#app-specific/offline', () => mockedWorld());
	});

	it('starts THIS world, with the table the player took', async () => {
		const offlineLobby = await lobby();
		offlineLobby.chooseSeats(5);
		offlineLobby.sitDown(get(offlineLobby).seats);

		expect(started).toHaveLength(1);
		expect(started[0].table).toHaveLength(5);
		expect(started[0].table.map((seat) => seat.occupant.kind)).toEqual([
			'you',
			'the-world',
			'the-world',
			'the-world',
			'the-world',
		]);
	});

	it('reads the chain id to know a world is already here, and its seats beside it', async () => {
		// BOTH KEYS ARE THIS FILE'S, in one namespace, and this is what the lobby
		// is handed instead of knowing: the chain id because the world writes it,
		// the seat count because the world cannot be counted before it boots.
		store.set('offline-world:chain-id', '9007199254740123');
		store.set('offline-world:seats', '4');

		const offlineLobby = await lobby();
		await offlineLobby.enter(RELOADING);

		expect(get(offlineLobby)).toMatchObject({step: 'Sat', seats: 4});
		expect(started[0].table).toHaveLength(4);
	});

	it('offers continuing the world here, or a new one, to a visit that does not ask to continue', async () => {
		// THE ARRIVAL: a player who had played before opened offline mode, found
		// themselves in an old world, and concluded it had no configuration. So
		// the world is described and nothing boots until they choose.
		store.set(await chainIdKey(), '9007199254740123');
		store.set('offline-world:seats', '4');

		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);

		expect(get(offlineLobby)).toMatchObject({
			step: 'Saved',
			mode: 'world',
			seats: 4,
		});
		expect(started).toHaveLength(0);

		offlineLobby.continueTheSavedGame();
		expect(get(offlineLobby)).toMatchObject({step: 'Sat', seats: 4});
		expect(started).toHaveLength(1);
		expect(started[0].table).toHaveLength(4);
		expect(store.get(await chainIdKey())).toBe('9007199254740123');
	});

	it('forgets the world here for a new game exactly as leaving does, with no reload, and shows the setup', async () => {
		vi.doMock('#app-specific/offline', () => mockedWorld(withTables));
		vi.doMock('#app-specific', () => ({lobby: aGameLobby}));
		const chainId = await chainIdKey();
		const records = {
			[chainId]: '9007199254740123',
			'offline-world:table': '0x1234',
			'offline-world:seats': '3',
			'offline-world:humans': '1',
			'offline-world:levels': '["random","random"]',
			'offline-world:mode': 'table',
			'offline-world:cycles': '4',
			'offline-world:game-options': `0x${'0'.repeat(64)}`,
		};
		for (const [key, value] of Object.entries(records)) store.set(key, value);

		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);
		expect(get(offlineLobby)).toMatchObject({
			step: 'Saved',
			mode: 'table',
			seats: 3,
			cycles: 4,
		});

		offlineLobby.startANewGame();
		for (const key of Object.keys(records)) {
			expect(store.has(key), key).toBe(false);
		}
		expect(reloads).toBe(0);
		expect(get(offlineLobby).step).toBe('Choosing');
		expect(started).toHaveLength(0);
		expect(tablesStarted).toHaveLength(0);
		vi.doMock('#app-specific/offline', () => mockedWorld());
		vi.doMock('#app-specific', () => ({}));
	});

	it('shows the setup to a visit asking to continue a world that is not here', async () => {
		const offlineLobby = await lobby();
		await offlineLobby.enter(RELOADING);
		expect(get(offlineLobby).step).toBe('Choosing');
		expect(started).toHaveLength(0);
	});

	it('forgets the chain id when the player leaves, which is what makes it a NEW world', async () => {
		// Everything a player keeps is keyed by the chain id, so forgetting it is
		// the whole mechanism: the next boot mints one and builds beside the old
		// world rather than into it. Leaving the id behind would restore the old
		// membership under a new count, silently.
		store.set('offline-world:chain-id', '9007199254740123');
		store.set('offline-world:seats', '4');

		const offlineLobby = await lobby();
		offlineLobby.leaveTheTable();

		expect(store.has('offline-world:chain-id')).toBe(false);
		expect(store.has('offline-world:seats')).toBe(false);
		expect(reloads).toBe(1);
	});

	it('offers no level to a world that exports no AI_LEVELS', async () => {
		const offlineLobby = await lobby();
		expect(get(offlineLobby).levelChoices).toEqual([]);
	});

	it("offers the world's AI_LEVELS per world seat, and keeps them beside the seats", async () => {
		// The same mock, with the export a game with AI seats adds.
		const aiLevels = [
			{id: 'random', label: 'Random'},
			{id: 'greedy', label: 'Greedy'},
		];
		vi.doMock('#app-specific/offline', () =>
			mockedWorld({AI_LEVELS: aiLevels}),
		);
		const offlineLobby = await lobby();
		expect(get(offlineLobby).levelChoices).toEqual(aiLevels);
		offlineLobby.chooseLevel(0, 'greedy');
		offlineLobby.sitDown(get(offlineLobby).seats);
		expect(store.get('offline-world:levels')).toBe('["greedy","random"]');
		expect(started[0].table[1].occupant).toMatchObject({
			kind: 'the-world',
			level: 'greedy',
		});

		offlineLobby.leaveTheTable();
		expect(store.has('offline-world:levels')).toBe(false);
		vi.doMock('#app-specific/offline', () => mockedWorld());
	});

	it('never starts a world, nor offers a table, while another tab has the world', async () => {
		// The second tab of a browser that already holds a world. Booting would
		// restore the same chain beside the first tab's and the two would diverge;
		// offering the chooser would let it write a seat count over the world it
		// cannot play. So it is refused before the lobby looks.
		store.set(await chainIdKey(), '9007199254740123');
		store.set('offline-world:seats', '4');
		await anotherTabHolds();

		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);

		expect(started).toHaveLength(0);
		expect(get(offlineLobby).step).toBe('Opening');
		expect(get(imported!.offlineWorldClaim).step).toBe('Refused');
		expect(store.get('offline-world:seats')).toBe('4');
	});

	it('never starts a world while another tab has it, even when asked to continue', async () => {
		store.set(await chainIdKey(), '9007199254740123');
		store.set('offline-world:seats', '4');
		await anotherTabHolds();

		const offlineLobby = await lobby();
		await offlineLobby.enter(RELOADING);

		expect(started).toHaveLength(0);
		expect(get(offlineLobby).step).toBe('Opening');
		expect(get(imported!.offlineWorldClaim).step).toBe('Refused');
	});

	it('takes the world over, then boots it by the ordinary restore', async () => {
		// A visit that did not ask to continue, refused, then taking the world
		// over: taking it over is the choice, so it boots without asking.
		store.set(await chainIdKey(), '9007199254740123');
		store.set('offline-world:seats', '4');
		const {reloaded} = await anotherTabHolds();

		const offlineLobby = await lobby();
		await offlineLobby.enter(ARRIVING);
		expect(started).toHaveLength(0);

		await imported!.takeTheWorldOver();

		expect(reloaded()).toBe(1);
		expect(get(imported!.offlineWorldClaim).step).toBe('Held');
		expect(get(offlineLobby)).toMatchObject({step: 'Sat', seats: 4});
		expect(started).toHaveLength(1);
		expect(started[0].table).toHaveLength(4);
	});

	it('lets its world go when another tab asks: its boot awaited, the node disposed, one more request, then a reload', async () => {
		const calls: string[] = [];
		booted = {
			step: 'Ready',
			world: {
				dispose: async () => void calls.push('dispose'),
				provider: {
					request: async (args: {method: string}) => {
						calls.push(args.method);
						return '0x1';
					},
				},
			},
		};
		store.set(await chainIdKey(), '9007199254740123');
		store.set('offline-world:seats', '4');
		vi.stubGlobal('location', {
			reload: () => {
				reloads++;
				calls.push('reload');
				void imported?.offlineWorldClaim.release();
			},
		});

		const offlineLobby = await lobby();
		await offlineLobby.enter(RELOADING);
		expect(started).toHaveLength(1);

		const {createWorldClaim} = await import('#lib/embedded/claim.js');
		const asking = createWorldClaim({
			name: 'offline-world',
			letGo: async () => {},
		});
		releases.push(() => asking.release());
		await asking.takeOver();

		expect(calls).toEqual(['dispose', 'eth_blockNumber', 'reload']);
		expect(get(asking).step).toBe('Held');
	});

	// A COLD IMPORT OF THE WHOLE OFFLINE WORLD (a chain, the deploy scripts, the
	// app context), about three seconds alone and the one thing here that is not
	// mocked. Vitest's default five seconds made it fail intermittently once the
	// suite ran beside heavier files: measured in bomber-world, 2 of 3 full runs,
	// while it passed every time on its own.
	it(
		'forgets the key the world actually writes',
		{timeout: 30_000},
		async () => {
			// Guards the guard. Every assertion above is written against the mock's
			// copy of the key, so a rename in `#app-specific/offline` would leave them green
			// while this file cleared a key nothing uses - and "leave this table" would
			// quietly go back into the same world.
			vi.doUnmock('#app-specific/offline');
			vi.doUnmock('#app-specific');
			vi.resetModules();
			const real = await import('#app-specific/offline');
			expect(real.CHAIN_ID_STORAGE_KEY).toBe('offline-world:chain-id');
			// The table's record, where a world has tables: in the same namespace,
			// the one the mock spells and the lobby forgets.
			if ('TABLE_STORAGE_KEY' in real) {
				expect(
					(real as unknown as {TABLE_STORAGE_KEY: string}).TABLE_STORAGE_KEY,
				).toBe('offline-world:table');
			}
			// And whatever levels the real world offers (a game may offer none),
			// `random` is among them: it is every seat's level until one is
			// chosen. Not which levels, which is the game's answer and not this
			// file's (it is identical in every game).
			const levels = (real as unknown as {AI_LEVELS?: {id: string}[]})
				.AI_LEVELS;
			if (levels !== undefined) {
				expect(levels.map((level) => level.id)).toContain('random');
			}
		},
	);
});
