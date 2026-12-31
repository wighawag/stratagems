import {describe, it, expect, expectTypeOf, vi} from 'vitest';
import {get, readable, writable, type Readable} from 'svelte/store';
import {
	advanceOrderAt,
	canTakeTurnNow,
	createCommitRevealGame,
	onEachCycleEnd,
	onEachNewCycle,
	setupNeeded,
	signWithLocalSigner,
} from '#lib/game/core/commit-reveal-game.js';
import type {CoreServices} from '#lib/context/core.js';
import type {TableState} from '#lib/game/lobby/table.js';
import type {Attendance} from '#lib/game/core/advance.js';
import type {DelegationValue} from '#lib/onchain/delegation.js';
import type {OnchainStateStore} from '#lib/game/core/seams.js';
import type {AccountDataLifecycle} from '#lib/account/lifecycle.js';
import * as submissionModule from '#lib/game/core/submission.js';
import type {SubmissionStorage} from '#lib/game/core/submission.js';

// The skeleton's wiring into the submission is observed at the call: what it
// hands `createSubmission` is the whole of what a game can choose there.
vi.mock('#lib/game/core/submission.js', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('#lib/game/core/submission.js')>();
	return {...actual, createSubmission: vi.fn(actual.createSubmission)};
});

/**
 * The skeleton is WIRING: which store asks what of the chain, and when. Most of
 * it is runtime behaviour the e2e suite plays through; what is pinned here is
 * the part a game can get wrong without any suite noticing, because nothing
 * fails, the player just stops being told something.
 */

const ACCOUNT = '0x1111111111111111111111111111111111111111' as const;
const authorised: DelegationValue = {
	step: 'Loaded',
	allowed: true,
	withdrawn: false,
};
const notAuthorised: DelegationValue = {
	step: 'Loaded',
	allowed: false,
	withdrawn: false,
};

describe('the setup gate, framework half', () => {
	it('asks to sign in before anything, even before the game', () => {
		expect(
			setupNeeded({
				account: undefined,
				delegation: notAuthorised,
				stake: {step: 'stake'},
			}),
		).toEqual({step: 'sign-in'});
	});

	it("puts the game's stake step BEFORE the authorisation", () => {
		// Acquiring a stake carries the authorisation with it, so asking to
		// authorise first demands a transaction the next step includes.
		expect(
			setupNeeded({
				account: ACCOUNT,
				delegation: notAuthorised,
				stake: {step: 'deposit'},
			}),
		).toEqual({step: 'deposit'});
	});

	it('asks to authorise once the stake is there', () => {
		expect(
			setupNeeded({
				account: ACCOUNT,
				delegation: notAuthorised,
				stake: undefined,
			}),
		).toEqual({step: 'authorise'});
	});

	it('does not ask while the delegation is still being read', () => {
		expect(
			setupNeeded({
				account: ACCOUNT,
				delegation: {step: 'Unloaded'} as DelegationValue,
				stake: undefined,
			}),
		).toBeUndefined();
	});

	it('gets out of the way once everything is done', () => {
		expect(
			setupNeeded({account: ACCOUNT, delegation: authorised, stake: undefined}),
		).toBeUndefined();
	});
});

describe('whether a turn can be taken now', () => {
	it('never while setup is pending', () => {
		expect(
			canTakeTurnNow({
				setup: {step: 'sign-in'},
				phase: 'play',
				onlyInPlayPhase: false,
			}),
		).toBe(false);
	});

	it('in any phase, for a game that did not ask otherwise', () => {
		expect(
			canTakeTurnNow({
				setup: undefined,
				phase: 'reveal',
				onlyInPlayPhase: false,
			}),
		).toBe(true);
	});

	it('only in the play phase, for a game that asked', () => {
		expect(
			canTakeTurnNow({setup: undefined, phase: 'play', onlyInPlayPhase: true}),
		).toBe(true);
		for (const phase of ['commit', 'reveal', 'catching-up'] as const) {
			expect(
				canTakeTurnNow({setup: undefined, phase, onlyInPlayPhase: true}),
			).toBe(false);
		}
	});
});

describe("this page's place in the advance", () => {
	const loaded = {
		step: 'Loaded',
		roster: {members: [10n, 20n]},
	} as unknown as TableState;
	const online = {
		canSend: true,
		ownWorld: true,
		table: loaded,
		you: 20n,
		cycleNumber: 2,
		blockTimeMs: () => 12_000,
	};

	it('is among the members of its table', () => {
		expect(advanceOrderAt(online)).toEqual({
			place: 'member',
			rank: 1,
			blockTimeMs: 12_000,
		});
		expect(advanceOrderAt({...online, cycleNumber: 3})).toMatchObject({
			rank: 0,
		});
	});

	it("is a bystander's without a seat, a key, or a roster read", () => {
		const bystander = {place: 'bystander'};
		expect(advanceOrderAt({...online, you: 30n})).toEqual(bystander);
		expect(advanceOrderAt({...online, you: undefined})).toEqual(bystander);
		expect(advanceOrderAt({...online, canSend: false})).toEqual(bystander);
		expect(advanceOrderAt({...online, table: {step: 'Loading'}})).toEqual(
			bystander,
		);
		// a key is needed anywhere
		expect(
			advanceOrderAt({...online, canSend: false, table: undefined}),
		).toEqual(bystander);
	});

	it('asks for the block time only where somebody waits by it', () => {
		const blockTimeMs = vi.fn(() => 12_000);
		advanceOrderAt({...online, blockTimeMs, you: 30n});
		advanceOrderAt({...online, blockTimeMs, ownWorld: false});
		expect(blockTimeMs).not.toHaveBeenCalled();
		advanceOrderAt({...online, blockTimeMs});
		expect(blockTimeMs).toHaveBeenCalledOnce();
	});

	it('gives way to nobody in a world of one page, nor where there is no table', () => {
		const unordered = {place: 'unordered'};
		// the chain in the tab: this page plays every seat of the table
		expect(advanceOrderAt({...online, ownWorld: false})).toEqual(unordered);
		expect(advanceOrderAt({...online, table: undefined})).toEqual(unordered);
	});
});

describe('once per cycle', () => {
	it('runs on a turnover, not on the first reading and not on every tick', () => {
		const cycleInfo = writable({currentCycleNumber: 4});
		const run = vi.fn();
		const stop = onEachNewCycle({cycleInfo, run});
		expect(run).not.toHaveBeenCalled();

		// The clock re-emits the same cycle every tick.
		cycleInfo.set({currentCycleNumber: 4});
		expect(run).not.toHaveBeenCalled();

		cycleInfo.set({currentCycleNumber: 5});
		expect(run).toHaveBeenCalledOnce();

		stop();
		cycleInfo.set({currentCycleNumber: 6});
		expect(run).toHaveBeenCalledOnce();
	});
});

describe('where a cycle ends', () => {
	it('ends a cycle once, when the clock moves to a higher one, naming the one that ended', () => {
		const cycleInfo = writable({currentCycleNumber: 4});
		const ended: number[] = [];
		const stop = onEachCycleEnd({
			cycleInfo,
			run: ({cycleNumber}) => ended.push(cycleNumber),
		});
		// the first reading is a baseline, and a re-emit of it is no end
		cycleInfo.set({currentCycleNumber: 4});
		expect(ended).toEqual([]);

		cycleInfo.set({currentCycleNumber: 5});
		cycleInfo.set({currentCycleNumber: 5});
		expect(ended).toEqual([4]);

		// a lagging node reading an older cycle is not an end, nor is coming back
		cycleInfo.set({currentCycleNumber: 4});
		cycleInfo.set({currentCycleNumber: 5});
		expect(ended).toEqual([4]);

		// a tab asleep across several cycles: one end, of the one before the new
		cycleInfo.set({currentCycleNumber: 9});
		expect(ended).toEqual([4, 8]);

		stop();
		cycleInfo.set({currentCycleNumber: 10});
		expect(ended).toEqual([4, 8]);
	});

	it('never hides an end behind a first reading too far on', () => {
		// a timed clock on the wall clock before chain time synced: 6, then 5
		const cycleInfo = writable({currentCycleNumber: 6});
		const ended: number[] = [];
		const stop = onEachCycleEnd({
			cycleInfo,
			run: ({cycleNumber}) => ended.push(cycleNumber),
		});
		cycleInfo.set({currentCycleNumber: 5});
		expect(ended).toEqual([]);
		cycleInfo.set({currentCycleNumber: 6});
		expect(ended).toEqual([5]);
		stop();
	});

	it('ends again the cycles a clock ended too early, once it was set back', () => {
		let setBack = 0;
		const cycleInfo = writable({currentCycleNumber: 16});
		const ended: number[] = [];
		const stop = onEachCycleEnd({
			cycleInfo,
			run: ({cycleNumber}) => ended.push(cycleNumber),
			timesSetBack: () => setBack,
		});
		cycleInfo.set({currentCycleNumber: 17});
		expect(ended).toEqual([16]);
		setBack++;
		cycleInfo.set({currentCycleNumber: 2});
		cycleInfo.set({currentCycleNumber: 3});
		expect(ended).toEqual([16, 2]);
		stop();
	});

	it("wakes the board and calls the game's hook when this browser's advance ends the cycle, and not before", async () => {
		let chainCycle = 2;
		const boardWake = vi.fn();
		const onCycleEnd = vi.fn();
		const {crg} = compose({
			manual: {readCycle: async () => chainCycle},
			boardWake,
			onCycleEnd,
		});
		const stop = crg.start();
		expect(boardWake).not.toHaveBeenCalled();

		// the advance that opens the reveal phase: the same cycle, no end
		await crg.game.cycleAdvance.advance();
		expect(boardWake).not.toHaveBeenCalled();

		// the advance that opens the next cycle: the skeleton re-reads the cycle
		// once it is mined, and that turnover is the end
		chainCycle = 3;
		await crg.game.cycleAdvance.advance();
		expect(boardWake).toHaveBeenCalledOnce();
		expect(onCycleEnd).toHaveBeenCalledExactlyOnceWith({cycleNumber: 2});

		chainCycle = 4;
		await crg.game.cycleAdvance.advance();
		expect(boardWake).toHaveBeenCalledTimes(2);
		expect(onCycleEnd).toHaveBeenLastCalledWith({cycleNumber: 3});

		stop();
		chainCycle = 5;
		await crg.game.cycleAdvance.advance();
		expect(boardWake).toHaveBeenCalledTimes(2);
	});

	it('leaves a board with nothing to wake alone', async () => {
		let chainCycle = 2;
		const onCycleEnd = vi.fn();
		const {crg} = compose({
			manual: {readCycle: async () => chainCycle},
			onCycleEnd,
		});
		const stop = crg.start();
		chainCycle = 3;
		await crg.game.cycleAdvance.advance();
		expect(onCycleEnd).toHaveBeenCalledOnce();
		stop();
	});
});

describe('the secret signer', () => {
	it('refuses rather than falling back to a random secret', async () => {
		const sign = signWithLocalSigner(
			readable({
				status: 'not-ready',
			}) as unknown as CoreServices['signerExecutor'],
		);
		await expect(sign('message')).rejects.toThrow(/no local signer/);
	});

	it('signs with the signer account, without a prompt', async () => {
		const signMessage = vi.fn(async () => '0xsigned' as const);
		const sign = signWithLocalSigner(
			readable({
				status: 'ready',
				account: {signMessage},
			}) as unknown as CoreServices['signerExecutor'],
		);
		await expect(sign('hello')).resolves.toBe('0xsigned');
		expect(signMessage).toHaveBeenCalledWith({message: 'hello'});
	});
});

// ---------------------------------------------------------------------------
// The composition itself, on fakes. Off-browser, so nothing here starts IO of
// its own: the chain clock and the trackers stay inert, which is what lets the
// wiring be observed one trigger at a time.
// ---------------------------------------------------------------------------

type Board = {cycleNumber: number; cells: number};

type TestGame = {
	identity: `0x${string}`;
	action: number;
	board: Board;
	view: {cells: number};
	planning: {plan: Readable<number[]>; toggle: (n: number) => void};
	missedReveal: {
		value: {blocks: boolean};
		check: () => Promise<void>;
		commitment: Readable<undefined>;
	};
	stake: {step: 'stake'};
	surface: unknown;
	/** A layer's namespace, as a layer would export it and a game compose it. */
	extensions: TestLayer;
};

/** What a layer keeps with each turn, under its own namespace. */
type TestLayer = {test?: {slot: string; batch: number}};

function compose(
	overrides: {
		stake?: {step: 'stake'} | undefined;
		submission?: Parameters<
			typeof createCommitRevealGame<TestGame>
		>[1]['submission'];
		scheduler?: Parameters<
			typeof createCommitRevealGame<TestGame>
		>[1]['scheduler'];
		lifecycle?: AccountDataLifecycle;
		storage?: SubmissionStorage<number>;
		hover?: (position: {x: number; y: number} | undefined) => void;
		/** A Manual cycle read from this, in place of the timed one. */
		manual?: {readCycle: () => Promise<number>};
		/** The board's wake, when it has one. */
		boardWake?: () => void;
		onCycleEnd?: (ended: {cycleNumber: number}) => void;
		/** What the framework hands the game, over the fakes below. */
		core?: Record<string, unknown>;
		readAttendance?: () => Promise<Attendance>;
		advance?: () => Promise<unknown>;
	} = {},
) {
	const lifecycle = writable<AccountDataLifecycle>(
		overrides.lifecycle ?? {status: 'ready', account: ACCOUNT},
	);
	const account = writable<`0x${string}` | undefined>(ACCOUNT);
	const identity = writable<`0x${string}` | undefined>(ACCOUNT);
	const delegation = writable<DelegationValue>(authorised);
	const core = {
		account,
		delegation,
		deployments: {get: () => ({chain: {id: 31337}})},
		publicClient: {},
		signerExecutor: readable({status: 'not-ready'}),
		signerBalance: writable({step: 'Unloaded'}),
		accountData: {watchField: () => readable({}), lifecycle$: lifecycle},
		appConfig: {blockTimeMs: 12_000},
		ownWorld: true,
		...overrides.core,
	} as unknown as CoreServices;

	const board = writable({step: 'Loaded', cycleNumber: 0, cells: 0});
	const boardStore = {
		subscribe: board.subscribe,
		status: readable({}),
		update: vi.fn(async () => {}),
		...(overrides.boardWake ? {wake: overrides.boardWake} : {}),
	} as unknown as OnchainStateStore<Board>;
	const manual = overrides.manual;

	const check = vi.fn(async () => {});
	const refresh = vi.fn();
	const toggle = vi.fn();
	const stopGame = vi.fn();
	const startGame = vi.fn(() => stopGame);

	const crg = createCommitRevealGame<TestGame>(core, {
		identity,
		contract: '0x2222222222222222222222222222222222222222',
		cycle: {
			config: manual
				? {
						policy: 'manual',
						startTime: 0,
						commitPhaseDuration: 0,
						revealPhaseDuration: 0,
						commitTimeAllowance: 0,
					}
				: {
						policy: 'timed',
						startTime: 0,
						commitPhaseDuration: 100,
						revealPhaseDuration: 50,
						commitTimeAllowance: 0,
					},
			readCycle: async () => {
				if (!manual) throw new Error('a timed cycle reads nothing');
				return {
					cycleNumber: await manual.readCycle(),
					isCommitPhase: true,
					phaseStart: 0,
					phaseEnd: 0,
				};
			},
			readAttendance:
				overrides.readAttendance ??
				(async () => ({waitedFor: 0, committed: 0, revealed: 0})),
			advance: overrides.advance ?? (async () => {}),
			contractIsTheJudge: true,
		},
		camera: {
			initialVisible: {x: 0, y: 0, width: 10, height: 10},
			limits: {},
		} as never,
		board: () => boardStore,
		missedReveal: () => ({
			value: {blocks: false},
			check,
			commitment: readable(undefined),
		}),
		blocksCommitting: (value) => value.blocks,
		adapter: () =>
			({
				commit: async () => {},
				reveal: async () => {},
			}) as never,
		buildCommitment: () => ({hash: '0x'}),
		storageFor: () =>
			overrides.storage ?? {
				load: () => undefined,
				save: () => {},
				clear: () => {},
			},
		isOutOfGas: () => false,
		...(overrides.submission ? {submission: overrides.submission} : {}),
		...(overrides.scheduler ? {scheduler: overrides.scheduler} : {}),
		stake: {
			refresh,
			needed: readable('stake' in overrides ? overrides.stake : undefined),
			acquisition: {
				address: '0x2222222222222222222222222222222222222222',
				functionName: 'acquire',
			} as never,
			grant: {action: 'test'},
		},
		planning: () => ({plan: readable([]), toggle}),
		hold: ({latest}) => latest,
		holdPlan: ({plan}) => plan,
		merge: ({onchain}) => ({cells: onchain.cells}),
		renderer: () => ({}) as never,
		click: (position, {planning}) => planning.toggle(position.x),
		...(overrides.hover
			? {
					hover: (position: {x: number; y: number} | undefined) =>
						overrides.hover?.(position),
				}
			: {}),
		...(overrides.onCycleEnd ? {onCycleEnd: overrides.onCycleEnd} : {}),
		start: startGame,
	});
	return {crg, identity, check, toggle, startGame, stopGame, lifecycle};
}

describe('the advance, wired', () => {
	const signer = readable({status: 'ready', address: ACCOUNT});
	const OTHER = '0x3333333333333333333333333333333333333333';
	/** A Manual cycle everybody has committed in. */
	const committed = (core: Record<string, unknown>) => {
		const advance = vi.fn(async () => {});
		const {crg} = compose({
			manual: {readCycle: async () => 2},
			readAttendance: async () => ({waitedFor: 2, committed: 2, revealed: 0}),
			advance,
			core,
		});
		return {crg, advance};
	};
	/** At a table with these members. */
	const at = (members: string[]) => ({
		signerExecutor: signer,
		table: '0x4444444444444444444444444444444444444444',
		publicClient: {
			readContract: async ({functionName}: {functionName: string}) =>
				functionName === 'getRoster'
					? [{creator: ACCOUNT, seats: 2, started: true}, members.map(BigInt)]
					: functionName === 'getEnd'
						? [2n, 9n, false]
						: '0x',
		},
	});

	it('is not sent by a page with no key, and is by one that has it', async () => {
		const watching = committed({});
		await watching.crg.game.cycleAdvance.check();
		expect(watching.advance).not.toHaveBeenCalled();

		const playing = committed({signerExecutor: signer});
		await playing.crg.game.cycleAdvance.check();
		expect(playing.advance).toHaveBeenCalledOnce();
	});

	it('at a table is sent at once by the member whose cycle it is, and by no other', async () => {
		const check = async (members: string[], core = {}) => {
			const {crg, advance} = committed({...at(members), ...core});
			await crg.game.table!.update();
			await crg.game.cycleAdvance.check();
			return advance.mock.calls.length;
		};
		expect(await check([ACCOUNT, OTHER]), 'first in cycle two').toBe(1);
		expect(await check([OTHER, ACCOUNT]), 'second: it waits').toBe(0);
		expect(await check([OTHER]), 'a watcher').toBe(0);
		// the chain in the tab: one page plays every seat, so it never waits
		expect(await check([OTHER, ACCOUNT], {ownWorld: false})).toBe(1);
	});
});

describe('the skeleton, wired', () => {
	it("asks about a missed reveal on start and on every identity change, and starts and stops the game's own IO", () => {
		const {crg, identity, check, startGame, stopGame} = compose();
		const stop = crg.start();
		// Once on start, once for the identity subscription's first reading.
		const onStart = check.mock.calls.length;
		expect(onStart).toBeGreaterThanOrEqual(1);
		expect(startGame).toHaveBeenCalledOnce();

		identity.set('0x3333333333333333333333333333333333333333');
		expect(check.mock.calls.length).toBe(onStart + 1);

		stop();
		expect(stopGame).toHaveBeenCalledOnce();
		identity.set(ACCOUNT);
		expect(check.mock.calls.length).toBe(onStart + 1);
	});

	it('hands a click to the game only once the player could commit it', () => {
		const ready = compose();
		const stopReady = ready.crg.start();
		ready.crg.render.eventEmitter.emit('clicked', {x: 7, y: 1});
		expect(ready.toggle).toHaveBeenCalledWith(7);
		stopReady();

		const notReady = compose({stake: {step: 'stake'}});
		const stopNotReady = notReady.crg.start();
		expect(get(notReady.crg.game.setup)).toEqual({step: 'stake'});
		notReady.crg.render.eventEmitter.emit('clicked', {x: 7, y: 1});
		expect(notReady.toggle).not.toHaveBeenCalled();
		stopNotReady();
	});

	it('hands a hover to the game while it is ready, and nowhere otherwise', () => {
		const hovers: ({x: number; y: number} | undefined)[] = [];
		const {crg, lifecycle} = compose({
			lifecycle: {status: 'loading', account: ACCOUNT},
			hover: (position) => hovers.push(position),
		});
		const stop = crg.start();
		const emit = (position: {x: number; y: number} | undefined) =>
			crg.render.eventEmitter.emit('hovered', position);

		// Not ready: a hover must not promise a click that would be ignored.
		emit({x: 3, y: 4});
		expect(hovers.at(-1)).toBeUndefined();

		lifecycle.set({status: 'ready', account: ACCOUNT});
		emit({x: 3, y: 4});
		expect(hovers.at(-1)).toEqual({x: 3, y: 4});
		emit(undefined);
		expect(hovers.at(-1)).toBeUndefined();

		// Lit while ready, and out the moment the game stops being ready, with no
		// mouse move in between.
		emit({x: 5, y: 6});
		lifecycle.set({status: 'loading', account: ACCOUNT});
		expect(hovers.at(-1)).toBeUndefined();

		stop();
		const seen = hovers.length;
		emit({x: 1, y: 1});
		lifecycle.set({status: 'ready', account: ACCOUNT});
		expect(hovers).toHaveLength(seen);
	});

	it("hands the game's reveal mode to the submission, and today's when it chose none", () => {
		const createSubmission = vi.mocked(submissionModule.createSubmission);

		createSubmission.mockClear();
		compose({submission: {autoReveal: 'fallback', fallbackRevealAfter: 0.25}});
		expect(createSubmission).toHaveBeenCalledOnce();
		expect(createSubmission.mock.calls[0][0]).toMatchObject({
			autoReveal: 'fallback',
			fallbackRevealAfter: 0.25,
		});

		// Nothing chosen: nothing passed, so the submission's own defaults
		// (`immediately`, half the phase) are what runs, as before.
		createSubmission.mockClear();
		compose();
		const params = createSubmission.mock.calls[0][0];
		expect(params.autoReveal).toBeUndefined();
		expect(params.fallbackRevealAfter).toBeUndefined();
	});

	it("hands the game's reveal scheduler to the submission", () => {
		const createSubmission = vi.mocked(submissionModule.createSubmission);
		const scheduler = {
			prepare: async () => ({payee: ACCOUNT, value: 0n}),
			submit: async () => {},
		};
		createSubmission.mockClear();
		compose({scheduler});
		expect(createSubmission.mock.calls[0][0].scheduler).toBe(scheduler);

		createSubmission.mockClear();
		compose();
		expect(createSubmission.mock.calls[0][0].scheduler).toBeUndefined();
	});

	it('blocks play while the saved turn loads, and on a load error, never showing an empty turn', () => {
		const {crg, lifecycle, toggle} = compose({
			lifecycle: {status: 'loading', account: ACCOUNT},
		});
		const stop = crg.start();
		const states: unknown[] = [];
		const unsubscribe = crg.game.savedTurn.subscribe((v) => states.push(v));

		expect(get(crg.game.savedTurn)).toEqual({status: 'loading'});
		expect(get(crg.game.readyToPlay)).toBe(false);
		crg.render.eventEmitter.emit('clicked', {x: 7, y: 1});
		expect(toggle).not.toHaveBeenCalled();
		// The rest of the app is not blocked: the setup gate still answers.
		expect(get(crg.game.setup)).toBeUndefined();

		const error = new Error('could not decrypt');
		lifecycle.set({status: 'error', account: ACCOUNT, error});
		expect(get(crg.game.savedTurn)).toEqual({status: 'error', error});
		expect(get(crg.game.readyToPlay)).toBe(false);

		lifecycle.set({status: 'ready', account: ACCOUNT});
		expect(get(crg.game.savedTurn)).toEqual({status: 'ready'});
		expect(get(crg.game.readyToPlay)).toBe(true);
		crg.render.eventEmitter.emit('clicked', {x: 7, y: 1});
		expect(toggle).toHaveBeenCalledWith(7);

		unsubscribe();
		stop();
	});

	it("follows the identity's storage readiness, and passes the durable write through", async () => {
		const ready = writable(false);
		const saved: unknown[] = [];
		const createSubmission = vi.mocked(submissionModule.createSubmission);
		createSubmission.mockClear();
		const {identity} = compose({
			storage: {
				load: () => undefined,
				save: () => {},
				clear: () => {},
				ready,
				saveDurably: async (s) => void saved.push(s),
			},
		});
		const storage = createSubmission.mock.calls[0][0].storage;
		const seen: boolean[] = [];
		const unsubscribe = storage.ready!.subscribe((v) => seen.push(v));
		ready.set(true);
		expect(seen).toEqual([false, true]);
		ready.set(false);
		expect(seen.at(-1)).toBe(false);
		// Nobody playing: nothing to load, so nothing to wait for.
		identity.set(undefined);
		expect(seen.at(-1)).toBe(true);
		unsubscribe();

		identity.set(ACCOUNT);
		await storage.saveDurably!({
			cycleNumber: 1,
			actions: [],
			secret: '0x01',
			committed: false,
		});
		expect(saved).toHaveLength(1);
	});

	it("keeps a game's composed extension type end to end, with no cast", () => {
		type Persisted = submissionModule.PersistedSubmission<number, TestLayer>;
		// What the scheduler part may return is the layer's namespace...
		type Scheduler = NonNullable<
			Parameters<typeof createCommitRevealGame<TestGame>>[1]['scheduler']
		>;
		expectTypeOf<
			Awaited<ReturnType<Scheduler['submit']>>
		>().toEqualTypeOf<Partial<TestLayer> | void>();
		// ...what the game's storage stores and loads carries it...
		type Storage = ReturnType<
			Parameters<typeof createCommitRevealGame<TestGame>>[1]['storageFor']
		>;
		expectTypeOf<ReturnType<Storage['load']>>().toEqualTypeOf<
			Persisted | undefined
		>();
		// ...and the submission hands it to the game typed.
		const {crg} = compose();
		expectTypeOf(crg.game.submission.adopt)
			.parameter(0)
			.toEqualTypeOf<Persisted>();
		const loaded: Persisted = {
			cycleNumber: 1,
			actions: [1],
			secret: '0x01',
			committed: true,
			extensions: {test: {slot: 'cycle_1', batch: 2}},
		};
		expectTypeOf(loaded.extensions!.test!.batch).toEqualTypeOf<number>();
		// The type assertions above are checked by `pnpm check`; this one runs.
		expect(loaded.extensions?.test?.batch).toBe(2);
		// And a game with no layer gets `{}`, not `unknown`.
		type NoLayer = Omit<TestGame, 'extensions'>;
		expectTypeOf<
			ReturnType<
				ReturnType<
					Parameters<typeof createCommitRevealGame<NoLayer>>[1]['storageFor']
				>['load']
			>
		>().toEqualTypeOf<
			submissionModule.PersistedSubmission<number, {}> | undefined
		>();
	});

	it('shows the board through the held store and the game merge', () => {
		const {crg} = compose();
		const stop = crg.start();
		const unsubscribe = crg.viewState.subscribe(() => {});
		expect(get(crg.viewState)).toEqual({
			step: 'Loaded',
			cycleNumber: 0,
			cells: 0,
		});
		unsubscribe();
		stop();
	});
});
