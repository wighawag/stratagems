/**
 * TABLES: games for a fixed set of players, created by anyone, each at an
 * address of its own (the commit-reveal base's `CommitRevealGameFactory`
 * clones a game's lobby implementation per table).
 *
 * A TABLE IS AN ADDRESS, AND THAT IS ALMOST ALL THE CLIENT NEEDS TO KNOW.
 * Everything it keys by is the game contract's address already (the stored
 * submission, the delegation, the reveal service's slot, an indexer), so a
 * table is the app composed with a deployment record whose game is at the
 * table's address: `?game=<address>` on any page. Which record that is, is the
 * GAME's answer ({@link TableLobby}, exported as `lobby` by its `#app-specific`
 * module): the names of its lobby implementation and its factory are its own.
 *
 * THE ONE THING MORE IS WHERE IT STARTS. A record's `startBlock` is where a
 * reader of its history begins, and a table's is the block it was created in,
 * not its implementation's deployment: so the page RESOLVES the table before
 * composing its context ({@link resolveTable}, run by `#lib/context/index.js`'s gate),
 * which also checks that the address is a clone of this game's own
 * implementation, since a stake there approves it.
 *
 * THE ROSTER'S RULES ARE THE CONTRACT'S (`UsingCommitReveal._openRoster`): a
 * seat is taken by staking while the table has not started and a seat is
 * free; the creator starts it once two are seated, and may forfeit a member
 * who has not committed in the current commit phase. This module reads the
 * roster and sends the creator's two transactions; it decides none of it.
 *
 * A TABLE ENDS after the number of cycles its creator chose: after the last
 * one the contract refuses every commitment, advance and forfeit
 * (`CommitReveal.start` fixes the last cycle). And it carries the GAME'S own
 * options (`gameOptions`, a `bytes32` the base stores and never reads), which
 * only the game's module encodes and decodes; the reference game sends none.
 *
 * A TABLE HAS ITS OWN CLOCK, chosen by its creator ({@link TableClock}): the
 * lobby implementation's routes read it from the table's clone, which carries
 * it after the 45 bytes of EIP-1167, so one implementation and one factory
 * make a Manual table offline and timed tables of any speed online. The
 * client reads it off the same code it checks ({@link resolveTable}), and a
 * table's record carries it where the world's carries its own
 * ({@link tableLinkedData}), so everything reading the cycle reads the table's.
 */
import {derived, get, readable, writable, type Readable} from 'svelte/store';
import {parseAbi, parseEventLogs, isAddress} from 'viem';
import type {CoreServices} from '#lib/context/core.js';
import type {TypedDeployments} from '#lib/deployments-store.js';
import {sendMove} from '#lib/game/core/commit-reveal/send.js';
import {
	askOnceFunded,
	NoLongerWantedError,
	justFundedOn,
	type JustFunded,
	InsufficientFundsError,
	isUserRejectionError,
} from '#lib/core/transaction/index.js';
import {createBalanceStore} from '#lib/core/connection/balance.js';
import {effectiveGasPrice} from '#lib/core/connection/gasFee.js';
import type {FundPayerResult} from '#lib/ui/credits/get-credits.js';
import type {CycleConfig} from '#lib/game/core/cycle.js';
import {
	createCreatedTable,
	tabStorage,
	type CreationAsked,
	type CreationStorage,
} from './created-table';
import {isNothingThere, tableNotSeenMs} from './not-seen-yet';
import {tableAtRoster, type TableSeat} from './seats';

/** The lobby's routes, as `ICommitRevealLobby` declares them. */
export const LOBBY_ABI = parseAbi([
	'function getRoster() view returns ((address creator, uint8 seats, bool started, uint16 cycles, uint8 startedWith, uint48 openedAtBlock) roster, uint256[] members)',
	'function getEnd() view returns (uint64 cycleNumber, uint64 lastCycleNumber, bool ended)',
	'function getGameOptions() view returns (bytes32)',
	'function start() returns (uint64 cycleNumber)',
	'function forfeitMember(uint256 player)',
]);

/** The factory, as `CommitRevealGameFactory` declares it. */
export const FACTORY_ABI = parseAbi([
	'function createGame(uint8 seats, uint16 cycles, bytes32 gameOptions, (uint8 cyclePolicy, uint32 commitPhaseDuration, uint32 revealPhaseDuration) clock) returns (address game)',
	'function numGames() view returns (uint256)',
	'function getGames(uint256 start, uint256 limit) view returns (address[] games)',
	'event GameCreated(address indexed game, address indexed creator, uint8 seats, uint16 cycles, bytes32 gameOptions, (uint8 cyclePolicy, uint32 commitPhaseDuration, uint32 revealPhaseDuration) clock)',
]);

/**
 * A TABLE'S CLOCK, as `CommitRevealGameFactory.createGame` takes it
 * (`UsingCommitRevealTypes.TableClock`) and a deployment's `linkedData` spells
 * a clock: the contract's policy by value (`Timed` 0, `Manual` 1,
 * `TimedWithEarlyAdvance` 2), and both phases in seconds.
 */
export type TableClock = {
	cyclePolicy: number;
	commitPhaseDuration: number;
	revealPhaseDuration: number;
};

/** The contract's policies, by value: `UsingCommitRevealTypes.CyclePolicy`. */
export const TABLE_CYCLE_POLICY = {
	Timed: 0,
	Manual: 1,
	TimedWithEarlyAdvance: 2,
} as const;

/** The most seconds a phase may last: a `uint32`. */
const MOST_PHASE_SECONDS = 2 ** 32 - 1;

/**
 * WHETHER A TABLE CAN BE PLAYED ON THIS CLOCK: the contract's rule
 * (`UsingCommitReveal._requireValidClock`), which refuses the table at its
 * creation otherwise (a Manual clock has both phases zero, a timed one both
 * non-zero: a zero phase makes every commitment impossible or unopenable),
 * and one of this client's: Manual or `TimedWithEarlyAdvance`, never plain
 * `Timed`. The contract plays a `Timed` table, re-anchored at its start like
 * any table, but this client follows a `Timed` cycle by arithmetic from the
 * record's start time without asking the chain (`#lib/game/core/cycle.js`,
 * the indexer's cycle stamp), so it would put the table's members on a grid
 * the chain left at the start. Such a table is refused as no table here.
 */
export function isPlayableTableClock(clock: TableClock): boolean {
	const {cyclePolicy, commitPhaseDuration, revealPhaseDuration} = clock;
	const phase = (n: number) =>
		Number.isInteger(n) && n >= 0 && n <= MOST_PHASE_SECONDS;
	if (!phase(commitPhaseDuration) || !phase(revealPhaseDuration)) return false;
	if (cyclePolicy === TABLE_CYCLE_POLICY.Manual) {
		return commitPhaseDuration === 0 && revealPhaseDuration === 0;
	}
	if (cyclePolicy !== TABLE_CYCLE_POLICY.TimedWithEarlyAdvance) {
		return false;
	}
	return commitPhaseDuration > 0 && revealPhaseDuration > 0;
}

/**
 * The clock the factory offers a creator first: its record's
 * `defaultTableClock` (`contracts/deploy/030_deploy_lobby.ts`, this
 * environment's `data.Lobby`: Manual offline, timed online). Throws when the
 * record has none a game can play, which is a deployment this build cannot
 * create tables on.
 */
export function defaultTableClockOf(linkedData: unknown): TableClock {
	const declared = (linkedData as {defaultTableClock?: unknown} | undefined)
		?.defaultTableClock as Record<string, unknown> | undefined;
	const clock = {
		cyclePolicy: Number(declared?.cyclePolicy),
		commitPhaseDuration: Number(declared?.commitPhaseDuration),
		revealPhaseDuration: Number(declared?.revealPhaseDuration),
	};
	if (!declared || !isPlayableTableClock(clock)) {
		throw new Error(
			"The factory's record declares no playable defaultTableClock: redeploy the lobby.",
		);
	}
	return clock;
}

/** The nine bytes a table's clone carries after EIP-1167: its clock. */
export function encodeTableClock(clock: TableClock): string {
	const hex = (n: number, bytes: number) =>
		n.toString(16).padStart(bytes * 2, '0');
	return (
		hex(clock.cyclePolicy, 1) +
		hex(clock.commitPhaseDuration, 4) +
		hex(clock.revealPhaseDuration, 4)
	);
}

/**
 * The record a table composes on: the factory's `linkedData` with the
 * table's own clock where the world's record has its clock, so the cycle,
 * the countdowns and the HUD all read the table's. Its start time is zero: a
 * table's clock is anchored when its creator starts it.
 */
export function tableLinkedData(
	linkedData: unknown,
	table: ResolvedTable,
): Record<string, unknown> {
	return {
		...(linkedData as Record<string, unknown>),
		startTime: 0,
		cyclePolicy: table.clock.cyclePolicy,
		commitPhaseDuration: table.clock.commitPhaseDuration,
		revealPhaseDuration: table.clock.revealPhaseDuration,
	};
}

/** The fewest and most seats a table offers; the contract refuses fewer than two. */
export const FEWEST_TABLE_SEATS = 2;
export const MOST_TABLE_SEATS = 8;

/**
 * How many cycles a table may be created to play. The contract refuses only
 * zero (every table ends); the bounds are the client's: at the quick speed
 * (45 + 15 s) the default (10) is ten minutes and the most under two hours,
 * less with early advance; a daily table plays a cycle a day.
 */
export const FEWEST_TABLE_CYCLES = 2;
export const MOST_TABLE_CYCLES = 100;
export const DEFAULT_TABLE_CYCLES = 10;

/** The options of a game that reads none: what the reference game sends. */
export const NO_GAME_OPTIONS =
	'0x0000000000000000000000000000000000000000000000000000000000000000' as const;

/** A count of cycles the lobby offers, or the default for anything else. */
export function clampTableCycles(cycles: unknown): number {
	const n = typeof cycles === 'number' ? Math.floor(cycles) : NaN;
	if (!Number.isFinite(n)) return DEFAULT_TABLE_CYCLES;
	return Math.min(MOST_TABLE_CYCLES, Math.max(FEWEST_TABLE_CYCLES, n));
}

/**
 * A GAME'S TABLES: where its factory is, and the deployment record of one of
 * its tables. Exported as `lobby` by the game's `#app-specific` module; a game
 * with no tables exports nothing, and has none.
 */
export type TableLobby = {
	/**
	 * The factory every table of this game is created by, and its record's
	 * `linkedData`: every table's rules but its clock, and the clock offered
	 * first (`defaultTableClock`).
	 */
	factory(deployments: TypedDeployments): {
		address: `0x${string}`;
		linkedData?: unknown;
	};
	/** The lobby implementation every table of this game is a clone of. */
	implementation(deployments: TypedDeployments): {address: `0x${string}`};
	/**
	 * The world's record, with the game at the table: its lobby
	 * implementation's ABI and its factory's config, and as its `startBlock`
	 * the table's own ({@link ResolvedTable}), on EVERY contract of the record
	 * a reader folds the table's history from.
	 */
	deploymentsAt(
		deployments: TypedDeployments,
		table: ResolvedTable,
	): TypedDeployments;
	/**
	 * What the creator chooses for the GAME at a table, if the game reads
	 * anything (its `gameOptions`): the lobby asks for each field and sends
	 * what `encode` makes of the answers. A game that reads none leaves it out,
	 * and its tables are created with {@link NO_GAME_OPTIONS}.
	 */
	options?: TableOptions;
};

/** One number the creator chooses for the game, as the lobby asks for it. */
export type TableOptionField = {
	id: string;
	label: string;
	min: number;
	max: number;
	default: number;
	/** Said after the number, e.g. `gems` or `%`. */
	unit?: string;
	/**
	 * The only values allowed, each with what the creator reads: the lobby asks
	 * with a select instead of a number, and any other value is the default.
	 */
	choices?: readonly TableOptionChoice[];
};

/** One value a field with choices allows, and how the lobby names it. */
export type TableOptionChoice = {value: number; label: string};

/** A game's options at a table: what to ask, how to send it, how to say it. */
export type TableOptions = {
	fields: readonly TableOptionField[];
	/** The `bytes32` the game's contract reads, from one value per field. */
	encode(values: Readonly<Record<string, number>>): `0x${string}`;
	/** What a table's options mean, as a person reads them; nothing when unreadable. */
	describe(
		gameOptions: `0x${string}`,
	): readonly {label: string; value: string}[];
};

/** Every field at its default. */
export function defaultOptionValues(
	options: TableOptions,
): Record<string, number> {
	return Object.fromEntries(options.fields.map((f) => [f.id, f.default]));
}

/**
 * A value the field allows: one of its choices when it has some, else a whole
 * number inside its bounds; its default otherwise. A select answers a string,
 * so a field with choices reads one.
 */
export function clampOptionValue(
	field: TableOptionField,
	value: unknown,
): number {
	if (field.choices) {
		const n =
			typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
		return field.choices.some((choice) => choice.value === n)
			? (n as number)
			: field.default;
	}
	const n = typeof value === 'number' ? Math.floor(value) : NaN;
	if (!Number.isFinite(n)) return field.default;
	return Math.min(field.max, Math.max(field.min, n));
}

/** The options to send, every value clamped to its field. */
export function encodeTableOptions(
	options: TableOptions,
	values: Readonly<Record<string, unknown>>,
): `0x${string}` {
	return options.encode(
		Object.fromEntries(
			options.fields.map((f) => [f.id, clampOptionValue(f, values[f.id])]),
		),
	);
}

/** The table a query parameter names, if it names one. */
export function tableFromParam(param: unknown): `0x${string}` | undefined {
	return typeof param === 'string' && isAddress(param) ? param : undefined;
}

/** A table's roster, as the contract holds it, and where it is against its end. */
export type Roster = {
	creator: `0x${string}`;
	seats: number;
	started: boolean;
	/** How many cycles it plays from its start. */
	cycles: number;
	/** How many were seated when it started (zero before). */
	startedWith: number;
	/** Who holds a seat, as the contract keys them. */
	members: readonly bigint[];
	/** The cycle the chain is in, as of this read. */
	cycleNumber: bigint;
	/** The last cycle it plays; zero before the start. */
	lastCycleNumber: bigint;
	/** Whether it has played its last cycle. */
	ended: boolean;
	/** The game's own options, as created: see {@link NO_GAME_OPTIONS}. */
	gameOptions: `0x${string}`;
	/** The block the roster was opened in: the table's creation. */
	openedAtBlock: number;
};

type Reader = Pick<CoreServices['publicClient'], 'readContract'>;

export async function readRoster(
	publicClient: Reader,
	table: `0x${string}`,
): Promise<Roster> {
	const [[roster, members], [cycleNumber, lastCycleNumber, ended], options] =
		(await Promise.all([
			publicClient.readContract({
				address: table,
				abi: LOBBY_ABI,
				functionName: 'getRoster',
			}),
			publicClient.readContract({
				address: table,
				abi: LOBBY_ABI,
				functionName: 'getEnd',
			}),
			publicClient.readContract({
				address: table,
				abi: LOBBY_ABI,
				functionName: 'getGameOptions',
			}),
		])) as [
			readonly [
				{
					creator: `0x${string}`;
					seats: number;
					started: boolean;
					cycles: number;
					startedWith: number;
					openedAtBlock: number;
				},
				readonly bigint[],
			],
			readonly [bigint, bigint, boolean],
			`0x${string}`,
		];
	return {
		creator: roster.creator,
		seats: Number(roster.seats),
		started: roster.started,
		cycles: Number(roster.cycles),
		startedWith: Number(roster.startedWith),
		members,
		cycleNumber,
		lastCycleNumber,
		ended,
		gameOptions: options,
		openedAtBlock: Number(roster.openedAtBlock),
	};
}

// ---------------------------------------------------------------------------
// Resolving a table before its page is composed
// ---------------------------------------------------------------------------

/** A table, as the page composes it: where it is, where its history starts, its clock. */
export type ResolvedTable = {
	address: `0x${string}`;
	/** The block its roster was opened in, which is its record's `startBlock`. */
	openedAtBlock: number;
	/** The clock its creator chose, read off its clone ({@link tableLinkedData}). */
	clock: TableClock;
};

export type TableResolution =
	| {kind: 'table'; table: ResolvedTable}
	| {
			kind: 'not-a-table';
			address: `0x${string}`;
			reason: string;
			/**
			 * The node asked has nothing at the address, which one that is behind
			 * says of a table just created too: see `./not-seen-yet.ts`.
			 */
			nothingThere?: true;
	  };

/**
 * THE RUNTIME CODE OF AN EIP-1167 CLONE of `implementation`: 45 bytes, the
 * implementation's address in the middle. `CommitRevealGameFactory` appends a
 * table's clock to it (OpenZeppelin's `Clones.cloneWithImmutableArgs`): see
 * {@link tableCodeOf}.
 */
export function cloneCodeOf(implementation: `0x${string}`): `0x${string}` {
	return `0x363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`;
}

/** The runtime code of a table on `clock`, cloned from `implementation`. */
export function tableCodeOf(
	implementation: `0x${string}`,
	clock: TableClock,
): `0x${string}` {
	return `${cloneCodeOf(implementation)}${encodeTableClock(clock)}`;
}

/**
 * The clock in a table's code, when the code is a clone of `implementation`
 * carrying one (the 45 bytes, then exactly nine more); else undefined.
 */
export function tableClockOfCode(
	code: string,
	implementation: `0x${string}`,
): TableClock | undefined {
	const clone = cloneCodeOf(implementation);
	const lower = code.toLowerCase();
	if (!lower.startsWith(clone) || lower.length !== clone.length + 18) {
		return undefined;
	}
	const args = lower.slice(clone.length);
	return {
		cyclePolicy: parseInt(args.slice(0, 2), 16),
		commitPhaseDuration: parseInt(args.slice(2, 10), 16),
		revealPhaseDuration: parseInt(args.slice(10, 18), 16),
	};
}

type TableResolver = Pick<
	CoreServices['publicClient'],
	'readContract' | 'getCode'
>;

/**
 * WHAT IS AT AN INVITE LINK'S ADDRESS: a table of this game, with the block it
 * was created in, or not a table. A clone of this game's own implementation
 * runs this game's rules, so staking there is what the player meant; anything
 * else (another contract, an empty address, a clone of something else) is
 * refused before a single control exists. Throws when the chain could not be
 * read, which is not an answer about the address. Looks ONCE: whoever reads a
 * public chain looks again while there is nothing (`./not-seen-yet.ts`).
 *
 * The code alone does not say the FACTORY made it (anyone may clone the
 * implementation and open its roster), and need not: what a stake trusts is
 * the code it runs. The same code carries the table's CLOCK, which is read
 * here: a clone without one (or with one no game plays, which no table can
 * have been opened on) is no table.
 */
export async function resolveTable(
	reader: TableResolver,
	address: `0x${string}`,
	implementation: `0x${string}`,
): Promise<TableResolution> {
	const code = await reader.getCode({address});
	if (!code || code === '0x') {
		return {
			kind: 'not-a-table',
			address,
			reason: 'There is no contract at this address.',
			nothingThere: true,
		};
	}
	const clock = tableClockOfCode(code, implementation);
	if (!clock) {
		return {
			kind: 'not-a-table',
			address,
			reason: "The contract at this address is not one of this game's tables.",
		};
	}
	if (!isPlayableTableClock(clock)) {
		return {
			kind: 'not-a-table',
			address,
			reason: 'This table runs on a clock this app does not follow.',
		};
	}
	let roster: {seats: number; openedAtBlock: number};
	try {
		[roster] = (await reader.readContract({
			address,
			abi: LOBBY_ABI,
			functionName: 'getRoster',
		})) as readonly [typeof roster, readonly bigint[]];
	} catch (error) {
		// Not the node that gave the code, and it has none.
		if (!isNothingThere(error)) throw error;
		return {
			kind: 'not-a-table',
			address,
			reason: 'The contract at this address does not answer.',
			nothingThere: true,
		};
	}
	if (Number(roster.seats) === 0) {
		return {
			kind: 'not-a-table',
			address,
			reason: 'This table was never opened.',
		};
	}
	return {
		kind: 'table',
		table: {address, openedAtBlock: Number(roster.openedAtBlock), clock},
	};
}

/**
 * HOW FAR A STARTED TABLE IS: the cycle it plays (counted from one) out of
 * how many, or that it has ended. Nothing before the start, when the first
 * cycle is not fixed yet.
 */
export type TableProgress =
	{step: 'playing'; cycle: number; of: number} | {step: 'ended'; of: number};

export function tableProgressOf(roster: Roster): TableProgress | undefined {
	if (!roster.started || roster.lastCycleNumber === 0n) return undefined;
	if (roster.ended) return {step: 'ended', of: roster.cycles};
	const first = roster.lastCycleNumber - BigInt(roster.cycles) + 1n;
	const cycle = Number(roster.cycleNumber - first) + 1;
	return {
		step: 'playing',
		cycle: Math.min(roster.cycles, Math.max(1, cycle)),
		of: roster.cycles,
	};
}

/** The progress as a person reads it, for a panel or a list. */
export function describeTableProgress(progress: TableProgress): string {
	return progress.step === 'ended'
		? `Ended after ${progress.of} cycles`
		: `Cycle ${progress.cycle} of ${progress.of}`;
}

/** A table as the lobby lists it. */
export type TableSummary = Roster & {address: `0x${string}`};

/** The most recent tables a factory created, newest first. */
export async function readTables(
	publicClient: Reader,
	factory: `0x${string}`,
	options?: {limit?: number},
): Promise<TableSummary[]> {
	const limit = BigInt(options?.limit ?? 20);
	const total = (await publicClient.readContract({
		address: factory,
		abi: FACTORY_ABI,
		functionName: 'numGames',
	})) as bigint;
	const start = total > limit ? total - limit : 0n;
	const games = (await publicClient.readContract({
		address: factory,
		abi: FACTORY_ABI,
		functionName: 'getGames',
		args: [start, limit],
	})) as readonly `0x${string}`[];
	const tables = await Promise.all(
		games.map(async (address) => ({
			address,
			...(await readRoster(publicClient, address)),
		})),
	);
	return tables.reverse();
}

/** Whether `you` (an identity as the contract keys it) holds a seat. */
export function isMember(roster: Roster, you: bigint | undefined): boolean {
	return you !== undefined && roster.members.some((member) => member === you);
}

/**
 * How a member is named on screen: an identity that fits an address is shown
 * as one (shortened), anything bigger (a token) by its number.
 */
export function memberLabel(player: bigint): string {
	if (player < 1n << 160n) {
		const address = `0x${player.toString(16).padStart(40, '0')}`;
		return `${address.slice(0, 6)}...${address.slice(-4)}`;
	}
	return `#${player}`;
}

// ---------------------------------------------------------------------------
// The lobby: the tables, and creating one
// ---------------------------------------------------------------------------

/** A speed the lobby offers a creator: a clock, and how a person reads it. */
export type TableSpeed = {
	id: string;
	label: string;
	/** One sentence: what the clock does. */
	detail: string;
	clock: TableClock;
};

const hybrid = (commit: number, reveal: number): TableClock => ({
	cyclePolicy: TABLE_CYCLE_POLICY.TimedWithEarlyAdvance,
	commitPhaseDuration: commit,
	revealPhaseDuration: reveal,
});

/**
 * THE SPEEDS A TABLE IS OFFERED AT: the members' own pace (Manual: no clock,
 * every phase closed by its members), and three clocks with early advance (a
 * phase closes the moment every member has acted, the clock only keeps a
 * table moving when one vanishes).
 */
export const TABLE_SPEEDS: readonly TableSpeed[] = [
	speed('pace', "At the players' pace", {
		cyclePolicy: TABLE_CYCLE_POLICY.Manual,
		commitPhaseDuration: 0,
		revealPhaseDuration: 0,
	}),
	speed('quick', 'Quick', hybrid(45, 15)),
	speed('relaxed', 'Relaxed', hybrid(180, 60)),
	speed('daily', 'Daily', hybrid(79_200, 7_200)),
];

function speed(id: string, label: string, clock: TableClock): TableSpeed {
	return {id, label, detail: describeTableClock(clock), clock};
}

const sameClock = (a: TableClock, b: TableClock) =>
	a.cyclePolicy === b.cyclePolicy &&
	a.commitPhaseDuration === b.commitPhaseDuration &&
	a.revealPhaseDuration === b.revealPhaseDuration;

/**
 * The speeds to offer, and which is chosen first: the factory's default
 * clock, one of {@link TABLE_SPEEDS} or added before them when it is none
 * (an unknown default, none at all, chooses the quick one).
 */
export function tableSpeedsOffered(defaultClock: TableClock | undefined): {
	offered: readonly TableSpeed[];
	chosen: string;
} {
	if (!defaultClock || !isPlayableTableClock(defaultClock)) {
		return {offered: TABLE_SPEEDS, chosen: 'quick'};
	}
	const known = TABLE_SPEEDS.find((s) => sameClock(s.clock, defaultClock));
	if (known) return {offered: TABLE_SPEEDS, chosen: known.id};
	return {
		offered: [speed('default', 'Default', defaultClock), ...TABLE_SPEEDS],
		chosen: 'default',
	};
}

/** What a clock does, as a person reads it. */
export function describeTableClock(clock: TableClock): string {
	if (clock.cyclePolicy === TABLE_CYCLE_POLICY.Manual) {
		return 'No clock: each phase closes when every player has acted.';
	}
	const phases = `${describeDuration(clock.commitPhaseDuration)} to play, ${describeDuration(clock.revealPhaseDuration)} to reveal`;
	return clock.cyclePolicy === TABLE_CYCLE_POLICY.TimedWithEarlyAdvance
		? `${phases}, sooner once every player has acted.`
		: `${phases}.`;
}

export type TablesState =
	| {step: 'Idle'}
	| {step: 'Loading'}
	| {step: 'Loaded'; tables: readonly TableSummary[]}
	| {step: 'Failed'; message: string};

export type CreateTableState =
	| {step: 'Idle'}
	| {step: 'Creating'; seats: number; cycles: number}
	/**
	 * An account that cannot send creates from this browser's key, which holds
	 * too little: the faucet funds it on a click (`claim`), since a faucet may
	 * answer with a popup and a browser opens one only on a click.
	 */
	| {
			step: 'Funding';
			seats: number;
			cycles: number;
			/** This browser's key, which the faucet funds. */
			address: `0x${string}`;
			/** The faucet has been asked and has not answered yet. */
			claiming?: boolean;
			/** What the faucet said when it refused. */
			error?: string;
	  }
	/**
	 * The table is there, and a page opens it when it sees this, whatever said
	 * so first: the receipt, or the list {@link TablesLobby.refresh} reads, which
	 * also finds the one this tab was creating before it was reloaded
	 * (`./created-table.ts`).
	 */
	| {step: 'Created'; table: `0x${string}`}
	| {step: 'Failed'; message: string};

export type TablesLobby = {
	tables: Readable<TablesState>;
	creating: Readable<CreateTableState>;
	/**
	 * Read the tables again. A page calls it every few seconds while it is
	 * shown, which is also what finds a table being created.
	 */
	refresh(): Promise<void>;
	/**
	 * The speeds the lobby offers a creator, and which is chosen first (the
	 * factory's `defaultTableClock`): see {@link tableSpeedsOffered}.
	 */
	speeds(): {offered: readonly TableSpeed[]; chosen: string};
	/**
	 * Create a table of `seats` playing `cycles` (the default when omitted) on
	 * `clock` (the factory's default when omitted), with the game's own
	 * options (none when omitted), the connected ACCOUNT its creator (or this
	 * browser's key, for an account that cannot send: see
	 * {@link createTablesLobby}); resolves to its address, or undefined when it
	 * stopped (at the `Funding` step among others). A page opens the table on
	 * `creating`'s `Created`, not on this, which a reload loses.
	 */
	create(
		seats: number,
		options?: {
			cycles?: number;
			gameOptions?: `0x${string}`;
			clock?: TableClock;
		},
	): Promise<`0x${string}` | undefined>;
	/**
	 * Answer `Funding`: ask the faucet to fund this browser's key, then create
	 * the table from it; resolves to its address.
	 */
	claim(): Promise<`0x${string}` | undefined>;
};

/**
 * Gas to keep back when asking whether this browser's key can create a table:
 * a clone and its roster, generously rounded. For the dearest chain: 991,742
 * measured since Ethereum's Glamsterdam upgrade (227,590 before).
 */
export const CREATE_TABLE_GAS = 1_100_000n;

/** How long a table just created waits for the account's data to be saved. */
const SAVED_WITHIN_MS = 5_000;

/**
 * The lobby's store. The table is created from the ACCOUNT (the wallet), not
 * the browser's key: its creator is whoever sends it, and the creator should
 * be who plays.
 *
 * EXCEPT FOR AN ACCOUNT THAT CANNOT SEND (a hosted one, signed in by email, in
 * a browser with no wallet), given `fundSigner`: it creates from this
 * browser's key, which the app derives from the account (the same key in every
 * browser it signs in from), funded by the faucet when it holds too little.
 * The key is then the creator, which the contract lets start and forfeit as
 * itself, and the table's store counts as "you" ({@link createTableStore}).
 * No contract can check at creation that a key acts for an account: the
 * delegation is per table, and a new table has none.
 */
export function createTablesLobby(params: {
	deps: Pick<
		CoreServices,
		| 'publicClient'
		| 'accountExecutor'
		| 'connection'
		| 'deployments'
		| 'balanceCheck'
		| 'accountBalance'
		| 'signerExecutor'
		| 'gasFee'
		| 'accountData'
	>;
	lobby: TableLobby;
	/**
	 * Send the faucet at this browser's key, given when the app has a faucet:
	 * see above. The acquisition's of the same name (`game/acquire`).
	 */
	fundSigner?: (address: `0x${string}`) => Promise<FundPayerResult>;
	/** Where the table being created is noted: the tab's storage when omitted. */
	storage?: CreationStorage;
}): TablesLobby {
	const {deps, lobby} = params;
	const tables = writable<TablesState>({step: 'Idle'});
	/** Whether anybody is there to open the table: a page left for another is not. */
	let watched = false;
	const creating = writable<CreateTableState>({step: 'Idle'}, () => {
		watched = true;
		return () => {
			watched = false;
		};
	});
	const factory = () => lobby.factory(deps.deployments.get()).address;
	const defaultClock = () =>
		defaultTableClockOf(lobby.factory(deps.deployments.get()).linkedData);

	const storage = params.storage ?? tabStorage();
	const created = createCreatedTable({
		storage,
		// The factory's address alone could be another chain's too, or the same
		// chain's before it was started again.
		key: () => {
			const {id, genesisHash} = deps.deployments.get().chain;
			return `__table_being_created__${id}_${genesisHash}_${factory()}`;
		},
	});
	/** Tells the creation being sent that the list has its table already. */
	let listHasIt: ((table: `0x${string}`) => void) | undefined;

	async function refresh() {
		if (get(tables).step !== 'Loaded') tables.set({step: 'Loading'});
		try {
			const read = await readTables(deps.publicClient, factory());
			tables.set({step: 'Loaded', tables: read});
			const table = created.found(read);
			if (table) await (listHasIt ?? opens)(table);
		} catch (error) {
			// a node behind has no table the one that listed them has: the next read
			if (get(tables).step === 'Loaded' && isNothingThere(error)) return;
			tables.set({step: 'Failed', message: messageOf(error)});
		}
	}

	/**
	 * The table being created is there: noted still, for a page left meanwhile.
	 *
	 * SAID ONCE WHAT THE CREATION LEFT TO SAVE IS SAVED. A page opens the table by
	 * leaving for it, and its transaction has just been recorded in the account's
	 * data, or its receipt has: left while that is being written, the browser asks
	 * whether to leave (found on conquest, on playnet). A save that fails or takes
	 * too long does not hold the table back.
	 */
	async function opens(table: `0x${string}`) {
		const from = get(creating);
		const data = deps.accountData?.get();
		if (data) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			// timed here too: `flush` looks at its own limit between saves only
			await Promise.race([
				data.flush(SAVED_WITHIN_MS).catch(() => undefined),
				new Promise(
					(resolve) => (timer = setTimeout(resolve, SAVED_WITHIN_MS)),
				),
			]);
			clearTimeout(timer);
		}
		// said already, or another one is being created since
		if (get(creating) !== from) return;
		if (watched) created.forget();
		awaitingFunds = undefined;
		creating.set({step: 'Created', table});
	}

	/** Note the table about to be created, for the list to find it. */
	async function noteCreation(asked: CreationAsked) {
		if (!storage) return;
		const now = get(tables);
		try {
			const before =
				now.step === 'Loaded'
					? now.tables
					: await readTables(deps.publicClient, factory());
			created.begin(asked, before);
		} catch {
			// Which tables were there is not known, so none could be told to be new.
		}
	}

	/**
	 * What `Funding` waits on: the table the creator asked for, and the key it
	 * is for. Also the token of the attempt: a claim compares it after the
	 * faucet answers, so a newer `create` wins.
	 */
	let awaitingFunds:
		| {
				seats: number;
				cycles: number;
				gameOptions: `0x${string}`;
				clock: TableClock;
				key: `0x${string}`;
		  }
		| undefined;

	function speeds() {
		let fallback: TableClock | undefined;
		try {
			fallback = defaultClock();
		} catch {
			fallback = undefined;
		}
		return tableSpeedsOffered(fallback);
	}

	async function create(
		seats: number,
		options?: {
			cycles?: number;
			gameOptions?: `0x${string}`;
			clock?: TableClock;
		},
	) {
		// NEVER TWO AT ONCE: a table is created per click, and one already being
		// sent, or funded by a claim in flight, would be a second table.
		const now = get(creating);
		if (now.step === 'Creating' || (now.step === 'Funding' && now.claiming)) {
			return undefined;
		}
		const cycles = clampTableCycles(options?.cycles ?? DEFAULT_TABLE_CYCLES);
		const gameOptions = options?.gameOptions ?? NO_GAME_OPTIONS;
		awaitingFunds = undefined;
		created.forget();
		creating.set({step: 'Creating', seats, cycles});
		try {
			const clock = options?.clock ?? defaultClock();
			// The contract refuses it in the same transaction; saying so here
			// costs the creator nothing.
			if (!isPlayableTableClock(clock)) {
				throw new Error('A table cannot be played on this clock.');
			}
			await deps.connection.ensureConnected();
			const executor = get(deps.accountExecutor);
			if (executor.status === 'ready') {
				return await send(executor, deps.accountBalance, {
					seats,
					cycles,
					gameOptions,
					clock,
				});
			}
			const key = keyThatCanCreate();
			if (!key) {
				throw new Error('Connect a wallet to create a table.');
			}
			if (!(await keyCanPay(key.address))) {
				awaitingFunds = {seats, cycles, gameOptions, clock, key: key.address};
				creating.set({step: 'Funding', seats, cycles, address: key.address});
				return undefined;
			}
			return await send(key, keyBalance(key.address), {
				seats,
				cycles,
				gameOptions,
				clock,
			});
		} catch (error) {
			return failed(error);
		}
	}

	/** This browser's key, when the faucet route is open, else undefined. */
	function keyThatCanCreate() {
		if (!params.fundSigner) return undefined;
		const signer = get(deps.signerExecutor);
		return signer.status === 'ready' ? signer : undefined;
	}

	function keyBalance(address: `0x${string}`) {
		return createBalanceStore({
			publicClient: deps.publicClient,
			account: readable(address),
		});
	}

	/**
	 * Whether the key already holds the gas of creating a table, at the chain
	 * fee: no stricter than the balance check, which still catches a key short
	 * at its own price (see the acquisition's `keyCanPay`).
	 */
	async function keyCanPay(address: `0x${string}`): Promise<boolean> {
		const balance = await deps.publicClient.getBalance({address});
		const $gasFee = get(deps.gasFee);
		const maxFeePerGas =
			$gasFee.step === 'Loaded' ? effectiveGasPrice($gasFee) : 0n;
		// Nothing at all is never enough, even when the fee is not known yet.
		return balance > 0n && balance >= CREATE_TABLE_GAS * maxFeePerGas;
	}

	async function claim() {
		const current = get(creating);
		const key = keyThatCanCreate();
		if (
			current.step !== 'Funding' ||
			current.claiming ||
			!awaitingFunds ||
			!key ||
			!params.fundSigner
		) {
			return undefined;
		}
		const asked = awaitingFunds;
		const {seats, cycles} = asked;
		if (key.address.toLowerCase() !== asked.key.toLowerCase()) {
			// Another account since: its key is not the one that was short.
			awaitingFunds = undefined;
			creating.set({step: 'Idle'});
			return undefined;
		}
		creating.set({...current, claiming: true, error: undefined});
		try {
			const result = await params.fundSigner(key.address);
			if (awaitingFunds !== asked) return undefined;
			// Another account while the faucet worked: its key is not the one
			// that was short, and the old key would create a table nobody here
			// counts as theirs.
			const now = keyThatCanCreate();
			if (!now || now.address.toLowerCase() !== asked.key.toLowerCase()) {
				awaitingFunds = undefined;
				creating.set({step: 'Idle'});
				return undefined;
			}
			if (result.status === 'cancelled') {
				// Closing the faucet is an answer: the claim stays on offer.
				creating.set({step: 'Funding', seats, cycles, address: key.address});
				return undefined;
			}
			if (result.status === 'error') {
				creating.set({
					step: 'Funding',
					seats,
					cycles,
					address: key.address,
					error: `The faucet did not fund this browser: ${result.message}`,
				});
				return undefined;
			}
			awaitingFunds = undefined;
			creating.set({step: 'Creating', seats, cycles});
			return await send(key, keyBalance(key.address), asked, {
				justFunded: justFundedOn(deps.deployments.get().chain),
				wanted: () =>
					keyThatCanCreate()?.address.toLowerCase() === asked.key.toLowerCase(),
			});
		} catch (error) {
			return failed(error);
		}
	}

	/**
	 * Send `createGame` from `executor`, through the balance check, and learn
	 * the table's address from its receipt or from the list. `justFunded`:
	 * the faucet just paid `executor`, which not every node has seen;
	 * `wanted`: whether it is still the key to create with after waiting for that.
	 */
	async function send(
		executor: {
			address: `0x${string}`;
			account: unknown;
			client: {writeContract(request: never): Promise<`0x${string}`>};
		},
		balance: CoreServices['accountBalance'],
		table: {
			seats: number;
			cycles: number;
			gameOptions: `0x${string}`;
			clock: TableClock;
		},
		{
			justFunded,
			wanted,
		}: {justFunded?: JustFunded; wanted?: () => boolean} = {},
	) {
		const {seats, cycles, gameOptions, clock} = table;
		// THROUGH THE BALANCE CHECK, as every transaction the account pays for:
		// a creator with no ether is shown the insufficient-funds modal and its
		// remedy (the faucet, where there is one) rather than the node's raw
		// "exceeds the balance of the account". On a LAN box every newcomer
		// starts with nothing, and creating a table is the first thing a host
		// does (found by stratagems' LAN rehearsal, its plan's step L2).
		const request = await deps.balanceCheck.ensureCanAfford(
			{
				contract: {
					address: factory(),
					abi: FACTORY_ABI,
					functionName: 'createGame',
					args: [seats, cycles, gameOptions, clock],
					account: executor.account as never,
				},
			},
			{balance, sender: executor.address, justFunded},
		);
		const inList = new Promise<`0x${string}`>((resolve) => {
			listHasIt = resolve;
		});
		try {
			await noteCreation({
				creator: executor.address,
				seats,
				cycles,
				gameOptions,
			});
			const hash = await askOnceFunded(
				justFunded,
				() =>
					executor.client.writeContract({
						...(request as object),
						chain: null,
					} as never),
				wanted,
			);
			// Whichever says so first: a node that lags may give the receipt late,
			// or never.
			const game = await Promise.race([createdBy(hash), inList]);
			await opens(game);
			void refresh();
			return game;
		} finally {
			listHasIt = undefined;
		}
	}

	/** The table a transaction created, from its receipt. */
	async function createdBy(hash: `0x${string}`): Promise<`0x${string}`> {
		const receipt = await deps.publicClient.waitForTransactionReceipt({hash});
		const [log] = parseEventLogs({
			abi: FACTORY_ABI,
			logs: receipt.logs,
			eventName: 'GameCreated',
		});
		if (!log) {
			created.forget();
			throw new Error('The table was not created.');
		}
		return log.args.game;
	}

	function failed(error: unknown): undefined {
		// Refused before it was sent. Any other failure may come after that, on a
		// node that lags, so the table is still looked for.
		if (isUserRejectionError(error)) created.forget();
		if (error instanceof NoLongerWantedError) {
			created.forget();
			creating.set({step: 'Idle'});
			return undefined;
		}
		// The modal has already said why and offered the remedy; the creator
		// chose to stop, which is not a failure to paint again.
		if (error instanceof InsufficientFundsError) {
			creating.set({step: 'Idle'});
			return undefined;
		}
		creating.set({step: 'Failed', message: messageOf(error)});
		return undefined;
	}

	return {
		tables: {subscribe: tables.subscribe},
		creating: {subscribe: creating.subscribe},
		refresh,
		speeds,
		create,
		claim,
	};
}

// ---------------------------------------------------------------------------
// At a table: its roster, and the creator's two powers
// ---------------------------------------------------------------------------

export type TableState =
	| {step: 'Loading'}
	| {
			step: 'Loaded';
			roster: Roster;
			/** The seats, laid out with their occupants. */
			table: readonly TableSeat[];
			/**
			 * Whether this account (or this browser's key, for an account that
			 * cannot send) created the table, and so starts it.
			 */
			isCreator: boolean;
			/** Whether this browser's identity holds a seat. */
			seated: boolean;
	  }
	| {step: 'Failed'; message: string};

export type TableAction =
	| {step: 'Idle'}
	| {step: 'Sending'; action: 'start' | 'forfeit'}
	| {step: 'Failed'; action: 'start' | 'forfeit'; message: string};

export type TableStore = Readable<TableState> & {
	address: `0x${string}`;
	/** What the table's page shows: see {@link tableScreenOf}. */
	screen: Readable<TableScreen>;
	action: Readable<TableAction>;
	update(): Promise<void>;
	/** The creator starts the table (sent by this browser's key, a delegate of theirs). */
	start(): Promise<void>;
	/** The creator forfeits a member who has not committed in this commit phase. */
	forfeit(member: bigint): Promise<void>;
	/**
	 * How a member is named: as the world names its seat where it does (an
	 * offline table), else by {@link memberLabel}.
	 */
	labelOf(member: bigint): string;
	startPolling(): () => void;
};

export function createTableStore(params: {
	deps: Pick<
		CoreServices,
		| 'publicClient'
		| 'account'
		| 'connection'
		| 'signerExecutor'
		| 'deployments'
		| 'signerBalance'
	>;
	table: `0x${string}`;
	/**
	 * This browser's identity as the contract keys it, which is what a member
	 * is (`#lib/game/identity.js`'s `onchainIdentity` of the game's active
	 * identity). The creator is an ACCOUNT, compared with `deps.account`, or
	 * this browser's key (`deps.signerExecutor`), which creates for an account
	 * that cannot send.
	 */
	you: Readable<bigint | undefined>;
	/** Called after the creator's transactions land, so the game re-reads its cycle. */
	onChanged?: () => void;
	/**
	 * How a member is named where the world knows better than their identity
	 * (`CoreServices.tableSeatLabels`); `undefined` falls back to it.
	 */
	labels?: (member: bigint) => string | undefined;
	pollInterval?: number;
}): TableStore {
	const {deps, table} = params;
	const state = writable<TableState>({step: 'Loading'});
	const action = writable<TableAction>({step: 'Idle'});
	let roster: Roster | undefined;
	const opened = performance.now();
	/** Whether a node that has no table here is taken for one that is behind. */
	const mayNotBeSeen = () =>
		performance.now() - opened < tableNotSeenMs(deps.deployments.get().chain);

	/** Whether this browser's key created the table. */
	function keyIsCreator(creator: `0x${string}`): boolean {
		const signer = get(deps.signerExecutor);
		return (
			signer.status === 'ready' &&
			signer.address.toLowerCase() === creator.toLowerCase()
		);
	}

	function publish() {
		if (!roster) return;
		const account = get(deps.account);
		const you = get(params.you);
		state.set({
			step: 'Loaded',
			roster,
			table: tableAtRoster(roster.seats, roster.members, you),
			// The account, or this browser's key: an account that cannot send
			// creates its tables from the key (see `createTablesLobby`), and the
			// contract lets the creator start and forfeit as itself.
			isCreator:
				(account !== undefined &&
					account.toLowerCase() === roster.creator.toLowerCase()) ||
				keyIsCreator(roster.creator),
			seated: isMember(roster, you),
		});
	}

	async function update() {
		try {
			roster = await readRoster(deps.publicClient, table);
			publish();
		} catch (error) {
			if (roster) return;
			// still loading: the next poll may reach a node that has the table
			if (isNothingThere(error) && mayNotBeSeen()) return;
			state.set({step: 'Failed', message: messageOf(error)});
		}
	}

	async function send(
		kind: 'start' | 'forfeit',
		request:
			{functionName: 'start'} | {functionName: 'forfeitMember'; args: [bigint]},
	) {
		action.set({step: 'Sending', action: kind});
		try {
			await deps.connection.ensureConnected();
			const executor = get(deps.signerExecutor);
			if (executor.status !== 'ready') {
				throw new Error('No signing key yet: stake at this table first.');
			}
			await sendMove(
				deps,
				executor,
				{
					address: table,
					abi: LOBBY_ABI,
					...request,
					account: executor.account,
					chain: null,
				},
				kind === 'start' ? 'Starting the table' : 'The forfeit',
			);
			action.set({step: 'Idle'});
			await update();
			params.onChanged?.();
		} catch (error) {
			action.set({step: 'Failed', action: kind, message: messageOf(error)});
		}
	}

	return {
		subscribe: state.subscribe,
		address: table,
		screen: derived(state, tableScreenOf),
		action: {subscribe: action.subscribe},
		update,
		start: () => send('start', {functionName: 'start'}),
		forfeit: (member) =>
			send('forfeit', {functionName: 'forfeitMember', args: [member]}),
		labelOf: (member) => params.labels?.(member) ?? memberLabel(member),
		startPolling() {
			void update();
			const timer = setInterval(
				() => void update(),
				params.pollInterval ?? 2000,
			);
			const stopAccount = deps.account.subscribe(() => publish());
			const stopYou = params.you.subscribe(() => publish());
			return () => {
				clearInterval(timer);
				stopAccount();
				stopYou();
			};
		},
	};
}

function messageOf(error: unknown): string {
	if (error && typeof error === 'object' && 'shortMessage' in error) {
		return String((error as {shortMessage: unknown}).shortMessage);
	}
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Before the start: the table's own lobby screen
// ---------------------------------------------------------------------------

/**
 * WHETHER THE BOARD TAKES A TURN AT THIS TABLE: only once it has started, only
 * from a member, and never once it has ended. Before the start the contract
 * refuses a commitment from anyone (nobody is waited for yet), after it from
 * anyone not seated, and after the last cycle from everyone, so a plan made
 * then could only revert. `undefined` is a game with no table.
 */
export function tableAllowsPlay(state: TableState | undefined): boolean {
	if (state === undefined) return true;
	return (
		state.step === 'Loaded' &&
		state.roster.started &&
		!state.roster.ended &&
		state.seated
	);
}

/** What this table plays by: its own clock, as its record carries it. */
export type TableSettings = {
	commitPhaseDuration: number;
	revealPhaseDuration: number;
	/** Whether a phase closes as soon as every member has acted. */
	earlyAdvance: boolean;
	/** Whether it has no clock: every phase closes when every member has acted. */
	manual: boolean;
};

export function tableSettingsOf(cycle: CycleConfig): TableSettings {
	return {
		commitPhaseDuration: cycle.commitPhaseDuration,
		revealPhaseDuration: cycle.revealPhaseDuration,
		earlyAdvance: cycle.policy === 'hybrid',
		manual: cycle.policy === 'manual',
	};
}

/** A duration in seconds, as a person reads it. */
export function describeDuration(seconds: number): string {
	if (seconds < 120) return `${seconds} seconds`;
	if (seconds < 7200) return `${Math.round(seconds / 60)} minutes`;
	return `${Math.round(seconds / 3600)} hours`;
}

/**
 * WHAT THE TABLE'S PAGE SHOWS: its lobby until it has started, then the board
 * to its members, and a closed door to anyone else.
 */
export type TableScreen =
	| {screen: 'loading'}
	| {screen: 'failed'; message: string}
	| {
			screen: 'lobby';
			/** Whether this browser's identity holds a seat. */
			seated: boolean;
			isCreator: boolean;
			/** Whether the creator may start now (two or more seated). */
			canStart: boolean;
			/** Whether a seat is still free to take. */
			seatFree: boolean;
			taken: number;
			seats: number;
			/** One sentence: what this person is waiting for, or can do. */
			status: string;
	  }
	| {screen: 'playing'}
	| {screen: 'closed'; status: string};

export function tableScreenOf(state: TableState): TableScreen {
	if (state.step === 'Loading') return {screen: 'loading'};
	if (state.step === 'Failed') {
		return {screen: 'failed', message: state.message};
	}
	const {roster, seated, isCreator} = state;
	const taken = roster.members.length;
	if (roster.started) {
		// A member keeps the board after the end: the final board, and whatever
		// the game shows of it, are theirs to see.
		return seated
			? {screen: 'playing'}
			: {
					screen: 'closed',
					status: roster.ended
						? 'This game has ended, and you were not one of its players.'
						: 'This game has started, and you are not one of its players.',
				};
	}
	const seatFree = taken < roster.seats;
	const canStart = isCreator && taken >= 2;
	const count = `${taken} of ${roster.seats} seats taken`;
	let status: string;
	if (!seated && !seatFree) {
		status = `Every seat is taken (${count}).`;
	} else if (!seated) {
		status = isCreator
			? `Take a seat to play at your own table (${count}).`
			: `Take a seat to join (${count}). The game begins when its creator starts it.`;
	} else if (!isCreator) {
		status = `You are seated. Waiting for the creator to start the game (${count}).`;
	} else if (!canStart) {
		status = `Waiting for at least one more player to take a seat (${count}). Send them the invite link.`;
	} else if (seatFree) {
		status = `You can start now, or wait for more players (${count}).`;
	} else {
		status = `Every seat is taken (${count}). Start when you are ready.`;
	}
	return {
		screen: 'lobby',
		seated,
		isCreator,
		canStart,
		seatFree,
		taken,
		seats: roster.seats,
		status,
	};
}
