import {describe, it, expect, vi} from 'vitest';
import {get, readable, writable} from 'svelte/store';
import {
	clampOptionValue,
	clampTableCycles,
	defaultOptionValues,
	encodeTableOptions,
	createTableStore,
	DEFAULT_TABLE_CYCLES,
	describeDuration,
	describeTableProgress,
	FEWEST_TABLE_CYCLES,
	isMember,
	MOST_TABLE_CYCLES,
	NO_GAME_OPTIONS,
	memberLabel,
	readTables,
	cloneCodeOf,
	resolveTable,
	tableAllowsPlay,
	tableFromParam,
	tableScreenOf,
	tableProgressOf,
	tableSettingsOf,
	type Roster,
	type TableOptionField,
	type TableOptions,
	type TableState,
	tableCodeOf,
	tableClockOfCode,
	isPlayableTableClock,
	defaultTableClockOf,
	describeTableClock,
	tableSpeedsOffered,
} from '#lib/game/lobby/table.js';
import {tableAtRoster} from '#lib/game/lobby/seats.js';

/**
 * TABLES, the client half: which table a page is at, how a roster is laid out
 * as seats, and what the store says this account may do there.
 *
 * The rules of a seat (who may take one, when the creator may start, whom they
 * may forfeit) are the contract's and are tested there
 * (`contracts/test/js/CommitRevealRoster.test.ts`, `Lobby.test.ts`); what is
 * tested here is only that the client reads them back faithfully, since a
 * mismatch would show a Start button the contract then refuses, or hide one it
 * would accept.
 */

const ALICE = '0x00000000000000000000000000000000000a11ce' as const;
const BOB = '0x0000000000000000000000000000000000000b0b' as const;
const TABLE = '0x1111111111111111111111111111111111111111' as const;

/** A roster not started yet, with whatever a test says on top. */
function rosterOf(overrides: Partial<Roster> = {}): Roster {
	return {
		creator: ALICE,
		seats: 3,
		started: false,
		cycles: 10,
		startedWith: 0,
		members: [],
		cycleNumber: 5n,
		lastCycleNumber: 0n,
		ended: false,
		gameOptions: NO_GAME_OPTIONS,
		openedAtBlock: 42,
		...overrides,
	};
}

/** A reader answering the lobby's three views from one roster. */
function lobbyReader(rosterAt: (address: string) => Roster) {
	return vi.fn(
		async (request: {
			address: string;
			functionName: string;
			args?: readonly unknown[];
		}): Promise<unknown> => {
			const roster = rosterAt(request.address);
			if (request.functionName === 'getRoster') {
				return [
					{
						creator: roster.creator,
						seats: roster.seats,
						started: roster.started,
						cycles: roster.cycles,
						startedWith: roster.startedWith,
						openedAtBlock: roster.openedAtBlock,
					},
					roster.members,
				];
			}
			if (request.functionName === 'getEnd') {
				return [roster.cycleNumber, roster.lastCycleNumber, roster.ended];
			}
			if (request.functionName === 'getGameOptions') {
				return roster.gameOptions;
			}
			throw new Error(`unexpected ${request.functionName}`);
		},
	);
}

describe('the table a page is at', () => {
	it('is the address `?game=` names', () => {
		expect(tableFromParam(TABLE)).toBe(TABLE);
	});

	it('is no table when the parameter is absent or not an address', () => {
		// A typo in a link must land on the world, not on a context composed
		// for a contract that is not there.
		expect(tableFromParam(undefined)).toBeUndefined();
		expect(tableFromParam('')).toBeUndefined();
		expect(tableFromParam('0x1234')).toBeUndefined();
		expect(tableFromParam(['0x', TABLE])).toBeUndefined();
	});
});

describe('a roster laid out as seats', () => {
	it('names this identity YOU, every other member a remote human, the rest empty', () => {
		const seats = tableAtRoster(4, [BigInt(BOB), BigInt(ALICE)], BigInt(ALICE));
		expect(seats.map((seat) => seat.occupant?.kind)).toEqual([
			'remote-human',
			'you',
			undefined,
			undefined,
		]);
		expect(seats[0].occupant).toEqual({
			kind: 'remote-human',
			player: BigInt(BOB),
		});
	});

	it('compares identities as numbers, so a token identity is you too', () => {
		// Where a game plays as a token, a member is the token: the account that
		// owns it is nowhere in the roster.
		const token = 7n;
		const seats = tableAtRoster(2, [token], token);
		expect(seats[0].occupant).toEqual({kind: 'you'});
	});

	it('shows every member as a remote human to a visitor with no identity', () => {
		const seats = tableAtRoster(2, [BigInt(ALICE)], undefined);
		expect(seats[0].occupant?.kind).toBe('remote-human');
		expect(seats[1].occupant).toBeUndefined();
	});

	it('is a member check that agrees with the layout', () => {
		const roster = rosterOf({members: [BigInt(ALICE)]});
		expect(isMember(roster, BigInt(ALICE))).toBe(true);
		expect(isMember(roster, BigInt(BOB))).toBe(false);
		expect(isMember(roster, undefined)).toBe(false);
	});

	it('names a member by its address when it is one, by its number when it is a token', () => {
		expect(memberLabel(BigInt(BOB))).toBe('0x0000...0b0b');
		expect(memberLabel(1n << 200n)).toBe(`#${1n << 200n}`);
	});
});

describe('the tables a factory lists', () => {
	it('reads the most recent ones, newest first, each with its roster', async () => {
		const games = [
			'0x0000000000000000000000000000000000000001',
			'0x0000000000000000000000000000000000000002',
			'0x0000000000000000000000000000000000000003',
		] as const;
		const lobby = lobbyReader((address) =>
			rosterOf({
				seats: 2,
				started: address === games[0],
				members: [BigInt(ALICE)],
			}),
		);
		const readContract = vi.fn(
			async (request: {
				address: string;
				functionName: string;
				args?: readonly unknown[];
			}) => {
				if (request.functionName === 'numGames') return 3n;
				if (request.functionName === 'getGames') {
					const [start, limit] = request.args as [bigint, bigint];
					return games.slice(Number(start), Number(start + limit));
				}
				return lobby(request);
			},
		);
		const tables = await readTables({readContract} as never, TABLE, {
			limit: 2,
		});
		// The two most recent, so the window starts at the second game.
		expect(tables.map((table) => table.address)).toEqual([games[2], games[1]]);
		expect(tables[0]).toMatchObject({
			creator: ALICE,
			seats: 2,
			started: false,
			cycles: 10,
			// where its history starts, read with its roster
			openedAtBlock: 42,
		});
	});
});

describe('a table store', () => {
	function storeWith(roster: Roster, account: `0x${string}` | undefined) {
		const accountStore = writable(account);
		// A game that plays as the account: the identity follows it.
		const you = writable(account === undefined ? undefined : BigInt(account));
		const readContract = lobbyReader(() => roster);
		const table = createTableStore({
			deps: {
				publicClient: {readContract},
				account: accountStore,
				signerExecutor: readable({status: 'not-connected'}),
			} as never,
			table: TABLE,
			you,
		});
		return {table, accountStore, you};
	}

	it('tells the creator they start it, and a seated guest that they are seated', async () => {
		const roster = rosterOf({members: [BigInt(ALICE), BigInt(BOB)]});
		const {table, accountStore, you} = storeWith(roster, ALICE);
		await table.update();
		let state = get(table);
		if (state.step !== 'Loaded') throw new Error(state.step);
		expect(state.isCreator).toBe(true);
		expect(state.seated).toBe(true);

		// The creator's powers follow the ACCOUNT, so they move with it, read
		// again without another round trip to the chain.
		const stop = table.startPolling();
		accountStore.set(BOB.toUpperCase().replace('0X', '0x') as `0x${string}`);
		you.set(BigInt(BOB));
		state = get(table);
		stop();
		if (state.step !== 'Loaded') throw new Error(state.step);
		expect(state.isCreator).toBe(false);
		expect(state.seated).toBe(true);
	});

	it("counts this browser's key as the creator: an account that cannot send creates from it", async () => {
		// An email account has no wallet, so its table is created by the key the
		// app derives for it (the same key in every browser it signs in from),
		// and the contract lets the creator start and forfeit as itself.
		const roster = rosterOf({creator: BOB});
		const table = createTableStore({
			deps: {
				publicClient: {readContract: lobbyReader(() => roster)},
				account: writable(ALICE),
				signerExecutor: readable({status: 'ready', address: BOB}),
			} as never,
			table: TABLE,
			you: writable(BigInt(ALICE)),
		});
		await table.update();
		const state = get(table);
		if (state.step !== 'Loaded') throw new Error(state.step);
		expect(state.isCreator).toBe(true);
	});

	it('fails visibly when the address is not a table', async () => {
		const table = createTableStore({
			deps: {
				publicClient: {
					readContract: async () => {
						throw new Error('execution reverted');
					},
				},
				account: writable(undefined),
			} as never,
			table: TABLE,
			you: writable(undefined),
		});
		await table.update();
		expect(get(table)).toEqual({step: 'Failed', message: 'execution reverted'});
	});

	it('names a member as the world names its seat, and by its identity otherwise', () => {
		// AN OFFLINE TABLE (stratagems' plan, step OT1, OT1-7): its seats named as
		// its lobby named them; online, no labels, and the identity as before.
		const labelled = createTableStore({
			deps: {publicClient: {}, account: writable(undefined)} as never,
			table: TABLE,
			you: writable(undefined),
			labels: (member) => (member === BigInt(BOB) ? 'Player 2' : undefined),
		});
		expect(labelled.labelOf(BigInt(BOB))).toBe('Player 2');
		expect(labelled.labelOf(BigInt(ALICE))).toBe(memberLabel(BigInt(ALICE)));
		const online = createTableStore({
			deps: {publicClient: {}, account: writable(undefined)} as never,
			table: TABLE,
			you: writable(undefined),
		});
		expect(online.labelOf(BigInt(BOB))).toBe(memberLabel(BigInt(BOB)));
	});
});

describe('a table before its start', () => {
	const loaded = (overrides: {
		started?: boolean;
		ended?: boolean;
		members?: bigint[];
		seats?: number;
		isCreator?: boolean;
		seated?: boolean;
	}): TableState => {
		const members = overrides.members ?? [BigInt(ALICE)];
		const roster = rosterOf({
			seats: overrides.seats ?? 3,
			started: overrides.started ?? false,
			ended: overrides.ended ?? false,
			members,
		});
		return {
			step: 'Loaded',
			roster,
			table: [],
			isCreator: overrides.isCreator ?? false,
			seated: overrides.seated ?? false,
		};
	};

	it('takes no turn until the table has started, and then only from a member', () => {
		// The contract refuses a commitment before the start from anyone, and
		// after it from anyone not seated: a plan made then could only revert.
		expect(tableAllowsPlay(undefined)).toBe(true);
		expect(tableAllowsPlay({step: 'Loading'})).toBe(false);
		expect(tableAllowsPlay(loaded({seated: true}))).toBe(false);
		expect(tableAllowsPlay(loaded({started: true, seated: false}))).toBe(false);
		expect(tableAllowsPlay(loaded({started: true, seated: true}))).toBe(true);
		// After its last cycle the contract refuses every commitment.
		expect(
			tableAllowsPlay(loaded({started: true, seated: true, ended: true})),
		).toBe(false);
	});

	it('keeps the board for a member once it has ended, and tells anyone else it has', () => {
		expect(
			tableScreenOf(loaded({started: true, seated: true, ended: true})),
		).toEqual({screen: 'playing'});
		const closed = tableScreenOf(loaded({started: true, ended: true}));
		if (closed.screen !== 'closed') throw new Error(closed.screen);
		expect(closed.status).toMatch(/has ended/);
	});

	it('shows its lobby until it starts, the board to a member after, and a closed door to anyone else', () => {
		expect(tableScreenOf(loaded({})).screen).toBe('lobby');
		expect(tableScreenOf(loaded({started: true, seated: true}))).toEqual({
			screen: 'playing',
		});
		expect(tableScreenOf(loaded({started: true})).screen).toBe('closed');
	});

	it('tells each person what they are waiting for', () => {
		const status = (state: TableState) => {
			const screen = tableScreenOf(state);
			if (screen.screen !== 'lobby') throw new Error(screen.screen);
			return screen;
		};
		const visitor = status(loaded({}));
		expect(visitor.seatFree).toBe(true);
		expect(visitor.status).toMatch(/take a seat to join/i);

		const guest = status(
			loaded({members: [BigInt(ALICE), BigInt(BOB)], seated: true}),
		);
		expect(guest.canStart).toBe(false);
		expect(guest.status).toMatch(/waiting for the creator/i);

		const alone = status(loaded({isCreator: true, seated: true}));
		expect(alone.canStart).toBe(false);
		expect(alone.status).toMatch(/at least one more player/i);

		const ready = status(
			loaded({
				isCreator: true,
				seated: true,
				members: [BigInt(ALICE), BigInt(BOB)],
			}),
		);
		expect(ready.canStart).toBe(true);
		expect(ready.status).toMatch(/start now, or wait/i);

		const full = status(
			loaded({members: [BigInt(ALICE), BigInt(BOB)], seats: 2}),
		);
		expect(full.seatFree).toBe(false);
		expect(full.status).toMatch(/every seat is taken/i);
	});

	it('says what this table plays by, from its record', () => {
		expect(
			tableSettingsOf({
				commitPhaseDuration: 45,
				revealPhaseDuration: 15,
				startTime: 0,
				commitTimeAllowance: 5,
				policy: 'hybrid',
			}),
		).toEqual({
			commitPhaseDuration: 45,
			revealPhaseDuration: 15,
			earlyAdvance: true,
			manual: false,
		});
		expect(
			tableSettingsOf({
				commitPhaseDuration: 0,
				revealPhaseDuration: 0,
				startTime: 0,
				commitTimeAllowance: 0.1,
				policy: 'manual',
			}).manual,
		).toBe(true);
		expect(describeDuration(45)).toBe('45 seconds');
		expect(describeDuration(180)).toBe('3 minutes');
		expect(describeDuration(86400)).toBe('24 hours');
	});
});

describe("a table's end", () => {
	it('counts the cycle it plays from one, out of how many, from the last cycle the start fixed', () => {
		expect(tableProgressOf(rosterOf())).toBeUndefined();
		const started = rosterOf({
			started: true,
			cycles: 3,
			lastCycleNumber: 12n,
		});
		expect(tableProgressOf({...started, cycleNumber: 10n})).toEqual({
			step: 'playing',
			cycle: 1,
			of: 3,
		});
		expect(tableProgressOf({...started, cycleNumber: 12n})).toEqual({
			step: 'playing',
			cycle: 3,
			of: 3,
		});
		const ended = tableProgressOf({...started, cycleNumber: 13n, ended: true});
		expect(ended).toEqual({step: 'ended', of: 3});
		expect(describeTableProgress({step: 'playing', cycle: 2, of: 3})).toBe(
			'Cycle 2 of 3',
		);
		expect(describeTableProgress({step: 'ended', of: 3})).toBe(
			'Ended after 3 cycles',
		);
	});

	it('offers a count of cycles inside its bounds, the default for anything unreadable', () => {
		expect(clampTableCycles(7)).toBe(7);
		expect(clampTableCycles(0)).toBe(FEWEST_TABLE_CYCLES);
		expect(clampTableCycles(1e6)).toBe(MOST_TABLE_CYCLES);
		expect(clampTableCycles(4.7)).toBe(4);
		expect(clampTableCycles('9')).toBe(DEFAULT_TABLE_CYCLES);
		expect(clampTableCycles(NaN)).toBe(DEFAULT_TABLE_CYCLES);
	});
});

describe("a game's options at a table", () => {
	const options: TableOptions = {
		fields: [
			{
				id: 'stake',
				label: 'Stake',
				min: 1,
				max: 100,
				default: 10,
				unit: 'gems',
			},
			{id: 'gap', label: 'Gap', min: 0, max: 200, default: 50, unit: '%'},
		],
		encode: (values) =>
			`0x${((BigInt(values.gap) << 32n) | BigInt(values.stake)).toString(16).padStart(64, '0')}`,
		describe: () => [],
	};

	it('starts every field at its default, and keeps a value inside its bounds', () => {
		expect(defaultOptionValues(options)).toEqual({stake: 10, gap: 50});
		expect(clampOptionValue(options.fields[0], 0)).toBe(1);
		expect(clampOptionValue(options.fields[0], 250)).toBe(100);
		expect(clampOptionValue(options.fields[1], 12.9)).toBe(12);
		expect(clampOptionValue(options.fields[1], undefined)).toBe(50);
	});

	it('encodes what the creator chose, each value clamped to its field first', () => {
		expect(encodeTableOptions(options, {stake: 7, gap: 1000})).toBe(
			`0x${((200n << 32n) | 7n).toString(16).padStart(64, '0')}`,
		);
	});

	const mode: TableOptionField = {
		id: 'mode',
		label: 'Mode',
		min: 0,
		max: 2,
		default: 0,
		choices: [
			{value: 0, label: 'Avatars'},
			{value: 2, label: 'Tokens'},
		],
	};

	it('keeps a field with choices to one of them, its default otherwise', () => {
		expect(clampOptionValue(mode, 2)).toBe(2);
		expect(clampOptionValue(mode, 0)).toBe(0);
		// inside the bounds, but not a choice
		expect(clampOptionValue(mode, 1)).toBe(0);
		expect(clampOptionValue(mode, 7)).toBe(0);
		expect(clampOptionValue(mode, undefined)).toBe(0);
		// a select answers a string
		expect(clampOptionValue(mode, '2')).toBe(2);
	});

	it('encodes the chosen choice', () => {
		const withMode: TableOptions = {
			fields: [mode],
			encode: (values) =>
				`0x${BigInt(values.mode).toString(16).padStart(64, '0')}`,
			describe: () => [],
		};
		expect(encodeTableOptions(withMode, {mode: '2'})).toBe(
			`0x${'2'.padStart(64, '0')}`,
		);
		expect(encodeTableOptions(withMode, {mode: 1})).toBe(
			`0x${'0'.padStart(64, '0')}`,
		);
	});
});

describe('an invite link resolved before its page is composed', () => {
	const IMPLEMENTATION = '0x2222222222222222222222222222222222222222' as const;
	const OTHER = '0x3333333333333333333333333333333333333333' as const;

	function readerWith(code: string | undefined, roster = rosterOf()) {
		return {
			getCode: vi.fn(async () => code as `0x${string}` | undefined),
			readContract: lobbyReader(() => roster),
		};
	}

	const HYBRID = {
		cyclePolicy: 2,
		commitPhaseDuration: 45,
		revealPhaseDuration: 15,
	};

	it('is a table, starting at the block its roster was opened in, on the clock its clone carries, when its code is a clone of the implementation', async () => {
		const reader = readerWith(
			tableCodeOf(IMPLEMENTATION, HYBRID).toUpperCase().replace('0X', '0x'),
			rosterOf({openedAtBlock: 777}),
		);
		expect(await resolveTable(reader as never, TABLE, IMPLEMENTATION)).toEqual({
			kind: 'table',
			table: {address: TABLE, openedAtBlock: 777, clock: HYBRID},
		});
	});

	it('reads the clock as the factory appends it: nine bytes, policy then both phases', () => {
		const code = tableCodeOf(IMPLEMENTATION, {
			cyclePolicy: 2,
			commitPhaseDuration: 79_200,
			revealPhaseDuration: 7_200,
		});
		expect(code).toBe(`${cloneCodeOf(IMPLEMENTATION)}020001356000001c20`);
		expect(tableClockOfCode(code, IMPLEMENTATION)).toEqual({
			cyclePolicy: 2,
			commitPhaseDuration: 79_200,
			revealPhaseDuration: 7_200,
		});
		// none without the nine bytes, or with more, or of another implementation
		expect(tableClockOfCode(cloneCodeOf(IMPLEMENTATION), IMPLEMENTATION)).toBe(
			undefined,
		);
		expect(tableClockOfCode(`${code}00`, IMPLEMENTATION)).toBe(undefined);
		expect(tableClockOfCode(tableCodeOf(OTHER, HYBRID), IMPLEMENTATION)).toBe(
			undefined,
		);
	});

	it('is not a table when its clone carries no clock, or one no game plays', async () => {
		for (const code of [
			cloneCodeOf(IMPLEMENTATION),
			tableCodeOf(IMPLEMENTATION, {
				cyclePolicy: 0,
				commitPhaseDuration: 30,
				revealPhaseDuration: 0,
			}),
			tableCodeOf(IMPLEMENTATION, {
				cyclePolicy: 3,
				commitPhaseDuration: 30,
				revealPhaseDuration: 10,
			}),
			// plain Timed: the contract plays it, this client would not follow it
			tableCodeOf(IMPLEMENTATION, {
				cyclePolicy: 0,
				commitPhaseDuration: 30,
				revealPhaseDuration: 10,
			}),
		]) {
			const resolution = await resolveTable(
				readerWith(code) as never,
				TABLE,
				IMPLEMENTATION,
			);
			expect(resolution.kind).toBe('not-a-table');
		}
	});

	it('is the 45-byte EIP-1167 runtime with the implementation in the middle', () => {
		const code = cloneCodeOf(IMPLEMENTATION);
		expect((code.length - 2) / 2).toBe(45);
		expect(code).toContain(IMPLEMENTATION.slice(2));
	});

	it('is not a table when nothing is there, or something else is', async () => {
		for (const code of [undefined, '0x']) {
			const reader = readerWith(code);
			const resolution = await resolveTable(
				reader as never,
				TABLE,
				IMPLEMENTATION,
			);
			expect(resolution.kind).toBe('not-a-table');
			expect(reader.readContract).not.toHaveBeenCalled();
		}
		// a clone of another implementation runs another game's rules
		const clone = await resolveTable(
			readerWith(tableCodeOf(OTHER, HYBRID)) as never,
			TABLE,
			IMPLEMENTATION,
		);
		expect(clone).toMatchObject({
			kind: 'not-a-table',
			reason: "The contract at this address is not one of this game's tables.",
		});
		const contract = await resolveTable(
			readerWith('0x6080604052') as never,
			TABLE,
			IMPLEMENTATION,
		);
		expect(contract.kind).toBe('not-a-table');
	});

	it('is not a table when the clone never had its roster opened', async () => {
		const resolution = await resolveTable(
			readerWith(
				tableCodeOf(IMPLEMENTATION, HYBRID),
				rosterOf({seats: 0}),
			) as never,
			TABLE,
			IMPLEMENTATION,
		);
		expect(resolution).toMatchObject({kind: 'not-a-table'});
	});

	it('throws when the chain cannot be read, which says nothing of the address', async () => {
		const reader = {
			getCode: async () => {
				throw new Error('fetch failed');
			},
			readContract: vi.fn(),
		};
		await expect(
			resolveTable(reader as never, TABLE, IMPLEMENTATION),
		).rejects.toThrow('fetch failed');
	});
});

describe("a table's clock", () => {
	const MANUAL = {
		cyclePolicy: 1,
		commitPhaseDuration: 0,
		revealPhaseDuration: 0,
	};

	it('is playable as the contract rules (Manual with no phases, timed with both), and never plain Timed, which this client would follow off the chain', () => {
		expect(isPlayableTableClock(MANUAL)).toBe(true);
		expect(
			isPlayableTableClock({
				cyclePolicy: 0,
				commitPhaseDuration: 30,
				revealPhaseDuration: 10,
			}),
		).toBe(false);
		expect(
			isPlayableTableClock({
				cyclePolicy: 2,
				commitPhaseDuration: 45,
				revealPhaseDuration: 15,
			}),
		).toBe(true);
		for (const refused of [
			{cyclePolicy: 1, commitPhaseDuration: 30, revealPhaseDuration: 0},
			{cyclePolicy: 0, commitPhaseDuration: 30, revealPhaseDuration: 0},
			{cyclePolicy: 2, commitPhaseDuration: 0, revealPhaseDuration: 15},
			{cyclePolicy: 3, commitPhaseDuration: 30, revealPhaseDuration: 10},
			{cyclePolicy: 2, commitPhaseDuration: 2 ** 32, revealPhaseDuration: 10},
			{cyclePolicy: 2, commitPhaseDuration: 1.5, revealPhaseDuration: 10},
		]) {
			expect(isPlayableTableClock(refused)).toBe(false);
		}
	});

	it("is offered first as the factory's record declares it, and refused when it declares none", () => {
		expect(
			defaultTableClockOf({
				defaultTableClock: {
					cyclePolicy: '1',
					commitPhaseDuration: '0',
					revealPhaseDuration: '0',
				},
			}),
		).toEqual(MANUAL);
		expect(() => defaultTableClockOf({})).toThrow(/defaultTableClock/);
		expect(() =>
			defaultTableClockOf({
				defaultTableClock: {
					cyclePolicy: 1,
					commitPhaseDuration: 5,
					revealPhaseDuration: 0,
				},
			}),
		).toThrow(/defaultTableClock/);
	});

	it('offers the speeds with the default chosen, adding it when it is none of them', () => {
		expect(tableSpeedsOffered(MANUAL).chosen).toBe('pace');
		const odd = {
			cyclePolicy: 2,
			commitPhaseDuration: 30,
			revealPhaseDuration: 10,
		};
		const offered = tableSpeedsOffered(odd);
		expect(offered.chosen).toBe('default');
		expect(offered.offered[0]).toEqual({
			id: 'default',
			label: 'Default',
			detail:
				'30 seconds to play, 10 seconds to reveal, sooner once every player has acted.',
			clock: odd,
		});
		expect(tableSpeedsOffered(undefined).chosen).toBe('quick');
		// a plain Timed default is never offered (see isPlayableTableClock)
		expect(
			tableSpeedsOffered({...odd, cyclePolicy: 0}).offered.map((s) => s.id),
		).not.toContain('default');
	});

	it('is described as a person reads it', () => {
		expect(describeTableClock(MANUAL)).toBe(
			'No clock: each phase closes when every player has acted.',
		);
		expect(
			describeTableClock({
				cyclePolicy: 2,
				commitPhaseDuration: 79_200,
				revealPhaseDuration: 7_200,
			}),
		).toBe(
			'22 hours to play, 2 hours to reveal, sooner once every player has acted.',
		);
	});
});
