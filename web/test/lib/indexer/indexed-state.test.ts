// No `.svelte.` infix, so this runs in the `server` project: node, no DOM.
import {afterEach, describe, expect, it, vi} from 'vitest';
import {get, writable, type Readable} from 'svelte/store';
import {
	createChainClock,
	keepChainClock,
} from '#lib/core/connection/chain-clock.js';
import type {CycleConfig} from '#lib/game/core/cycle.js';
import type {OnchainStateStatus} from '#lib/game/core/seams.js';
import {createIndexedState} from '#lib/indexer/indexed-state.js';
import type {StateFollowerSpec, StateRead} from '#lib/indexer/follower.js';
import {CHAIN_REFUSES_AFTER_MS} from '#lib/indexer/indexed.js';
import {RESTART_AFTER_MS} from '#lib/indexer/stopped.js';
import {createHeads, type WakeSource} from '#lib/indexer/heads.js';
import type {WakeMode} from '#lib/indexer/wake.js';

/**
 * THE GAME'S INDEXED STATE (`#lib/indexer/indexed-state.js`), held to its
 * seam with the indexer itself faked: what the tab does with a port, a
 * progress readable and the follower's reads, and when. The worker, its fold
 * and GraphQL are etherfold's (and `./follower.ts`'s, tested beside this), and
 * the reference game's board runs the whole of it against a real fold
 * (`test/lib/placement/indexer.test.ts`).
 *
 * So `@etherfold/browser`'s port and progress are fakes this file drives: a
 * port that records being stopped and closed, a progress readable the test
 * sets and that records being closed, and the `onConnect` it was handed, for a
 * refusal. The follower is the real one, over a spec whose reads the test
 * answers (each one held until the test releases it), so a read can land
 * after the store has stopped.
 */

type Fakes = {
	connects: {
		/** The provider a worker reads through, when one was handed over. */
		provider?: {request(args: unknown): Promise<unknown>};
		onConnect?: (outcome: {accepted: boolean; error?: unknown}) => void;
	}[];
	ports: {stopped: number; closed: number}[];
	/** How many times each port was woken, by index. */
	wakes: number[];
	progress: {
		store: {set(value: unknown): void};
		closed: number;
	}[];
};

const fakes = vi.hoisted((): Fakes => ({
	connects: [],
	ports: [],
	wakes: [],
	progress: [],
}));

vi.mock('@etherfold/browser', () => ({
	connectToIndexerHost: (
		_host: unknown,
		options: Fakes['connects'][number],
	) => {
		fakes.connects.push(options);
		const port = {stopped: 0, closed: 0};
		const index = fakes.ports.push(port) - 1;
		fakes.wakes[index] = 0;
		return {
			onStateMoved: () => () => undefined,
			wake: async () => {
				fakes.wakes[index]++;
			},
			stopIndexing: async () => {
				port.stopped++;
			},
			close: () => {
				port.closed++;
			},
		};
	},
	createProgressReadable: () => {
		const store = writableOf(undefined);
		const entry = {store, closed: 0};
		fakes.progress.push(entry);
		return {
			subscribe: store.subscribe,
			close: () => {
				entry.closed++;
			},
		};
	},
	dedicatedWorkerHost: () => ({}),
}));

vi.mock('@etherfold/graphql/worker', () => ({
	workerExecutor: () => async () => ({data: {}}),
}));

/** A writable the mock makes without importing svelte/store. */
function writableOf<T>(initial: T) {
	let value = initial;
	const listeners = new Set<(value: T) => void>();
	return {
		set(next: T) {
			value = next;
			for (const listener of listeners) listener(value);
		},
		subscribe(listener: (value: T) => void) {
			listeners.add(listener);
			listener(value);
			return () => listeners.delete(listener);
		},
	};
}

afterEach(() => {
	fakes.connects.length = 0;
	fakes.ports.length = 0;
	fakes.wakes.length = 0;
	fakes.progress.length = 0;
});

type Data = {cells: number; cycle?: number};
type State = {cells: number; cycleNumber: number};

/** A game of one part whose reads the test answers, one at a time. */
function heldGame() {
	const pending: {
		account: string;
		answer: (data: Data, block: number) => void;
		fail: (error: Error) => void;
	}[] = [];
	const spec: StateFollowerSpec<'board', Data> = {
		parts: ['board'],
		partOf: {cell: 'board'},
		read: (_execute, _parts, {account}) =>
			new Promise<StateRead<Data>>((resolve, reject) => {
				pending.push({
					account,
					answer: (data, block) => resolve({data, block}),
					fail: reject,
				});
			}),
	};
	return {spec, pending};
}

const MANUAL: CycleConfig = {
	commitPhaseDuration: 0,
	revealPhaseDuration: 0,
	startTime: 0,
	commitTimeAllowance: 0,
	policy: 'manual',
};

const TIMED: CycleConfig = {
	commitPhaseDuration: 60,
	revealPhaseDuration: 40,
	startTime: 1000,
	commitTimeAllowance: 0,
	policy: 'timed',
};

function indexedState(options: {
	spec: StateFollowerSpec<'board', Data>;
	cycle?: CycleConfig;
	getBlock?: (args: {blockNumber: bigint}) => Promise<{timestamp: bigint}>;
	player?: Readable<string | undefined>;
	gate?: Readable<boolean>;
	wake?: WakeMode;
	heads?: WakeSource;
	/** The whole client, for a chain whose time is a clock's. */
	publicClient?: {
		getBlock(args: {blockNumber: bigint}): Promise<{timestamp: bigint}>;
	};
}) {
	let hosts = 0;
	const state = createIndexedState<'board', Data, State>({
		provider: {request: async () => undefined} as never,
		publicClient: options.publicClient ?? {
			getBlock: options.getBlock ?? (async () => ({timestamp: 0n})),
		},
		cycle: options.cycle ?? MANUAL,
		worker: {kind: 'live', name: 'indexed-state-test'},
		host: () => {
			hosts++;
			return {} as never;
		},
		source: {},
		finality: 12,
		follower: options.spec,
		player: options.player,
		cycleOf: (data) =>
			data.cycle === undefined ? undefined : {cycleNumber: data.cycle},
		present: (data, cycleNumber) => ({cells: data.cells, cycleNumber}),
		gate: options.gate,
		...(options.wake !== undefined ? {wake: options.wake} : {}),
		...(options.heads ? {heads: options.heads} : {}),
		// short, so the backstop is seen inside a test
		wakeBackstop: {idleMs: 30, maxWaitMs: 60},
	});
	return {state, hosts: () => hosts};
}

/** Let every queued promise run. */
async function settle() {
	for (let i = 0; i < 10; i++) await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
}

function lastStatus(state: {status: Readable<OnchainStateStatus>}) {
	return get(state.status);
}

describe("a game's indexed state", () => {
	it('publishes the read stamped with the cycle the game folded, loading until the worker is at the tip', async () => {
		const game = heldGame();
		const {state} = indexedState({spec: game.spec});
		const stop = state.subscribe(() => undefined);
		await settle();
		expect(game.pending).toHaveLength(1);

		game.pending[0].answer({cells: 3, cycle: 5}, 7);
		await settle();
		expect(get(state)).toEqual({step: 'Loaded', cells: 3, cycleNumber: 5});
		expect(lastStatus(state).loading).toBe(true);

		fakes.progress[0].store.set({phase: 'at-tip', lastToBlock: 9});
		await settle();
		expect(lastStatus(state)).toMatchObject({loading: false});
		expect(lastStatus(state).error).toBeUndefined();
		expect(get(state.progress)).toEqual({phase: 'at-tip', lastToBlock: 9});
		stop();
	});

	it("stamps a timed deployment's state from the timestamp of the block it is as of, the tip's once at it", async () => {
		const game = heldGame();
		const asked: bigint[] = [];
		const {state} = indexedState({
			spec: game.spec,
			cycle: TIMED,
			getBlock: async ({blockNumber}) => {
				asked.push(blockNumber);
				// block n at 1000 + 100 n: cycle 2 + n
				return {timestamp: 1000n + 100n * blockNumber};
			},
		});
		const stop = state.subscribe(() => undefined);
		await settle();
		game.pending[0].answer({cells: 1}, 1);
		await settle();
		expect(asked).toEqual([1n]);
		expect(get(state)).toMatchObject({step: 'Loaded', cycleNumber: 3});

		// a quiet chain: no read, but the worker folded up to block 4
		fakes.progress[0].store.set({phase: 'at-tip', lastToBlock: 4});
		await settle();
		expect(asked).toEqual([1n, 4n]);
		expect(get(state)).toMatchObject({step: 'Loaded', cycleNumber: 6});
		stop();
	});

	describe('on a chain that makes blocks only on demand', () => {
		// cycle 2 + n runs from 1000 + 100 n
		const DEVICE = 1000;
		afterEach(() => vi.useRealTimers());

		/** A chain whose last block is `latest.number`, made at `latest.at`. */
		async function quietChain(options: {
			latest: {number: number; at: number};
			now: number;
			fails?: () => boolean;
		}) {
			vi.useFakeTimers({toFake: ['Date', 'setInterval', 'clearInterval']});
			vi.setSystemTime(options.now * 1000);
			const {latest} = options;
			const asked: unknown[] = [];
			const publicClient = {
				getBlock: async (args: {blockNumber?: bigint; blockTag?: string}) => {
					asked.push(args.blockTag ?? args.blockNumber);
					if (args.blockTag && options.fails?.()) throw new Error('away');
					return {number: BigInt(latest.number), timestamp: BigInt(latest.at)};
				},
			};
			keepChainClock(
				publicClient,
				createChainClock({
					properties: {blocksOnDemand: true, averageBlockTimeMs: 1000},
				}),
			);
			const game = heldGame();
			const {state} = indexedState({
				spec: game.spec,
				cycle: TIMED,
				publicClient: publicClient as never,
			});
			const stop = state.subscribe(() => undefined);
			await settle();
			game.pending[0].answer({cells: 1}, latest.number);
			fakes.progress[0].store.set({
				phase: 'at-tip',
				lastToBlock: latest.number,
			});
			await settle();
			return {
				state,
				stop,
				asked,
				latest,
				game,
				async at(seconds: number) {
					vi.setSystemTime((seconds - 1) * 1000);
					vi.advanceTimersByTime(1000);
					await settle();
				},
			};
		}

		it('is as of now while the chain has made no block since', async () => {
			// the last block is of cycle 2, and it is cycle 4
			const {state, stop} = await quietChain({
				latest: {number: 4, at: DEVICE + 10},
				now: DEVICE + 250,
			});
			expect(get(state)).toMatchObject({step: 'Loaded', cycleNumber: 4});
			stop();
		});

		it('moves on when the clock ends the cycle, with no block and no read', async () => {
			const {state, stop, at, asked} = await quietChain({
				latest: {number: 4, at: DEVICE + 10},
				now: DEVICE + 50,
			});
			expect(get(state)).toMatchObject({cycleNumber: 2});
			asked.length = 0;
			await at(DEVICE + 90);
			expect(asked).toEqual([]);
			await at(DEVICE + 101);
			expect(get(state)).toMatchObject({cycleNumber: 3});
			expect(asked).toEqual(['latest']);
			stop();
		});

		it('stays in its cycle while a block it has not folded is there', async () => {
			const {state, stop, at, latest, game} = await quietChain({
				latest: {number: 4, at: DEVICE + 10},
				now: DEVICE + 50,
			});
			latest.number = 5;
			latest.at = DEVICE + 99;
			await at(DEVICE + 103);
			expect(get(state)).toMatchObject({cycleNumber: 2});
			// folded, and what it changed is still being read
			fakes.progress[0].store.set({phase: 'at-tip', lastToBlock: 5});
			await settle();
			expect(get(state)).toMatchObject({cells: 1, cycleNumber: 2});
			await at(DEVICE + 104);
			expect(get(state)).toMatchObject({cells: 1, cycleNumber: 2});
			void state.update();
			await settle();
			game.pending[game.pending.length - 1].answer({cells: 9}, 5);
			await settle();
			expect(get(state)).toMatchObject({cells: 9, cycleNumber: 3});
			stop();
		});

		it('moves on past a block that changed nothing, which is never read', async () => {
			const {state, stop, at, latest} = await quietChain({
				latest: {number: 4, at: DEVICE + 10},
				now: DEVICE + 50,
			});
			latest.number = 5;
			latest.at = DEVICE + 60;
			vi.setSystemTime((DEVICE + 101) * 1000);
			fakes.progress[0].store.set({phase: 'at-tip', lastToBlock: 5});
			await settle();
			expect(get(state)).toMatchObject({cycleNumber: 2});
			await at(DEVICE + 104);
			expect(get(state)).toMatchObject({cycleNumber: 3});
			stop();
		});

		it('gives what the last block changed the time to be read', async () => {
			const {state, stop, at} = await quietChain({
				latest: {number: 4, at: DEVICE + 99},
				now: DEVICE + 99.5,
			});
			await at(DEVICE + 100.5);
			expect(get(state)).toMatchObject({cycleNumber: 2});
			await at(DEVICE + 101.5);
			expect(get(state)).toMatchObject({cycleNumber: 3});
			stop();
		});

		it("does not wait longer when the device's clock is put back", async () => {
			const {state, stop, at, latest} = await quietChain({
				latest: {number: 4, at: DEVICE + 10},
				now: DEVICE + 650,
			});
			expect(get(state)).toMatchObject({cycleNumber: 8});
			latest.number = 5;
			latest.at = DEVICE + 50;
			fakes.progress[0].store.set({phase: 'at-tip', lastToBlock: 5});
			await settle();
			expect(get(state)).toMatchObject({cycleNumber: 2});
			await at(DEVICE + 101);
			expect(get(state)).toMatchObject({cycleNumber: 3});
			stop();
		});

		it('asks again when the last block could not be read', async () => {
			let away = true;
			const {state, stop, at} = await quietChain({
				latest: {number: 4, at: DEVICE + 10},
				now: DEVICE + 250,
				fails: () => away,
			});
			expect(get(state)).toMatchObject({cycleNumber: 2});
			away = false;
			await at(DEVICE + 251);
			expect(get(state)).toMatchObject({cycleNumber: 4});
			stop();
		});
	});

	it('says the worker refused the tab', async () => {
		const refusedGame = heldGame();
		const refused = indexedState({spec: refusedGame.spec}).state;
		const stopRefused = refused.subscribe(() => undefined);
		await settle();
		fakes.connects[0].onConnect?.({accepted: false, error: 'busy'});
		await settle();
		expect(lastStatus(refused)).toEqual({
			loading: false,
			error: {message: 'the indexer refused this tab', cause: 'busy'},
		});
		stopRefused();
	});

	it('starts an index that stopped again, and says so once that did not help', async () => {
		vi.useFakeTimers();
		try {
			const game = heldGame();
			const stopped = indexedState({spec: game.spec}).state;
			const stop = stopped.subscribe(() => undefined);
			const gone = {phase: 'catching-up', failure: 'gone'};
			for (const [nth, wait] of RESTART_AFTER_MS.entries()) {
				await vi.advanceTimersByTimeAsync(0);
				expect(fakes.progress).toHaveLength(nth + 1);
				fakes.progress[nth].store.set(gone);
				await vi.advanceTimersByTimeAsync(wait - 1);
				expect(lastStatus(stopped).error).toBeUndefined();
				expect(fakes.progress).toHaveLength(nth + 1);
				await vi.advanceTimersByTimeAsync(1);
				expect(fakes.progress[nth].closed).toBe(1);
			}
			fakes.progress[RESTART_AFTER_MS.length].store.set(gone);
			expect(lastStatus(stopped)).toEqual({
				loading: false,
				error: {message: 'the indexer stopped', cause: 'gone'},
			});
			stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it('says a read failed and keeps the last good state', async () => {
		const game = heldGame();
		const {state} = indexedState({spec: game.spec});
		const stop = state.subscribe(() => undefined);
		await settle();
		game.pending[0].answer({cells: 2, cycle: 3}, 5);
		await settle();

		const reading = state.update();
		await settle();
		game.pending[1].fail(new Error('rows-examined-bound'));
		await reading;
		await settle();
		expect(lastStatus(state).error).toMatchObject({
			message: 'rows-examined-bound',
		});
		expect(get(state)).toEqual({step: 'Loaded', cells: 2, cycleNumber: 3});
		stop();
	});

	it('reads again when asked, for the player it is told', async () => {
		const game = heldGame();
		const player = writable<string | undefined>('0xABC');
		const {state} = indexedState({spec: game.spec, player});
		const stop = state.subscribe(() => undefined);
		await settle();
		expect(game.pending.map((read) => read.account)).toContain('0xabc');
		for (const read of game.pending) read.answer({cells: 1}, 2);
		await settle();

		const reading = state.update();
		await settle();
		game.pending[game.pending.length - 1].answer({cells: 4}, 3);
		await reading;
		await settle();
		expect(get(state)).toMatchObject({step: 'Loaded', cells: 4});
		stop();
	});

	it('starts no worker outside a browser, and is refused without a worker or a host', () => {
		let started = 0;
		const game = heldGame();
		const base = {
			provider: {request: async () => undefined} as never,
			publicClient: {getBlock: async () => ({timestamp: 0n})},
			cycle: MANUAL,
			worker: {kind: 'live', name: 'indexed-state-test'} as const,
			source: {},
			finality: 12,
			follower: game.spec,
			cycleOf: () => undefined,
			present: (data: Data, cycleNumber: number) => ({...data, cycleNumber}),
		};
		const state = createIndexedState({
			...base,
			startWorker: () => {
				started++;
				throw new Error('no worker here');
			},
		});
		expect(get(state)).toEqual({step: 'Unloaded'});
		expect(started).toBe(0);
		expect(() => createIndexedState(base)).toThrow(
			/needs the game's worker \(startWorker\) or a host/,
		);
	});

	// What the rebuild on `createIndexed` (jolly-roger's `indexed.ts`) gains.

	it('closes the progress readable when its last subscriber leaves', async () => {
		const game = heldGame();
		const {state} = indexedState({spec: game.spec});
		const stop = state.subscribe(() => undefined);
		await settle();
		expect(fakes.progress).toHaveLength(1);
		stop();
		await settle();
		expect(fakes.progress[0].closed).toBe(1);
		expect(fakes.ports[0]).toEqual({stopped: 1, closed: 1});
	});

	it('publishes no read still in flight once its last subscriber has left', async () => {
		const game = heldGame();
		const {state} = indexedState({spec: game.spec});
		const statuses: OnchainStateStatus[] = [];
		const stopStatus = state.status.subscribe((s) => statuses.push(s));
		const stop = state.subscribe(() => undefined);
		await settle();
		stop();
		await settle();
		const before = statuses.length;
		game.pending[0].answer({cells: 9, cycle: 4}, 8);
		await settle();
		expect(statuses).toHaveLength(before);
		expect(get(state.progress)).toBeUndefined();
		stopStatus();
	});

	it("publishes no stamp still waiting for its block's timestamp once its last subscriber has left", async () => {
		const timedGame = heldGame();
		let release: (() => void) | undefined;
		const timed = indexedState({
			spec: timedGame.spec,
			cycle: TIMED,
			getBlock: () =>
				new Promise((resolve) => {
					release = () => resolve({timestamp: 1100n});
				}),
		}).state;
		const timedStatuses: OnchainStateStatus[] = [];
		const stopTimedStatus = timed.status.subscribe((s) =>
			timedStatuses.push(s),
		);
		const values: unknown[] = [];
		const stopTimed = timed.subscribe((v) => values.push(v));
		await settle();
		timedGame.pending[0].answer({cells: 1}, 1);
		await settle();
		expect(release).toBeDefined();
		stopTimed();
		const timedBefore = timedStatuses.length;
		release!();
		await settle();
		expect(timedStatuses).toHaveLength(timedBefore);
		expect(values).toEqual([{step: 'Unloaded'}]);
		stopTimedStatus();
	});

	it('says what the node refuses once the indexer gets no further, and no more once it does', async () => {
		// in our words: the node's may hold its URL, so they are the cause
		const REFUSED = {
			message: 'the node refuses what the indexer asks',
			cause: {message: expect.stringMatching(/personal token/)},
		};
		vi.useFakeTimers();
		// a worker is started in a browser only
		vi.stubGlobal('window', {});
		try {
			const game = heldGame();
			const state = createIndexedState<'board', Data, State>({
				provider: {
					request: async () => {
						throw new Error('Archive requests require a personal token.');
					},
				} as never,
				publicClient: {getBlock: async () => ({timestamp: 0n})},
				cycle: MANUAL,
				worker: {kind: 'live', name: 'indexed-state-test'},
				startWorker: () => ({}) as Worker,
				source: {chainId: '11155111'},
				finality: 12,
				follower: game.spec,
				cycleOf: () => ({cycleNumber: 1}),
				present: (data, cycleNumber) => ({cells: data.cells, cycleNumber}),
			});
			const stop = state.subscribe(() => undefined);
			await expect(
				fakes.connects[0].provider!.request({method: 'eth_getLogs'}),
			).rejects.toThrow(/personal token/);
			await vi.advanceTimersByTimeAsync(CHAIN_REFUSES_AFTER_MS - 1);
			expect(lastStatus(state)).toEqual({loading: true});
			await vi.advanceTimersByTimeAsync(1);
			expect(lastStatus(state)).toMatchObject({
				loading: false,
				error: REFUSED,
			});

			// what was indexed before is still shown, and the refusal still said
			game.pending[0].answer({cells: 4}, 3);
			await vi.advanceTimersByTimeAsync(0);
			expect(get(state)).toMatchObject({step: 'Loaded', cells: 4});
			expect(lastStatus(state)).toMatchObject({
				loading: false,
				error: REFUSED,
			});

			fakes.progress[0].store.set({phase: 'catching-up', lastToBlock: 7});
			expect(lastStatus(state).loading).toBe(true);
			expect(lastStatus(state).error).toBeUndefined();
			stop();
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it('starts nothing while its gate is closed, starts once it opens, and stops when it closes', async () => {
		const game = heldGame();
		const gate = writable(false);
		const {state, hosts} = indexedState({spec: game.spec, gate});
		const stop = state.subscribe(() => undefined);
		await settle();
		expect(hosts()).toBe(0);
		expect(game.pending).toHaveLength(0);

		gate.set(true);
		await settle();
		expect(hosts()).toBe(1);
		game.pending[0].answer({cells: 5, cycle: 2}, 3);
		await settle();
		expect(get(state)).toMatchObject({step: 'Loaded', cells: 5});

		gate.set(false);
		await settle();
		expect(fakes.ports[0]).toEqual({stopped: 1, closed: 1});
		expect(fakes.progress[0].closed).toBe(1);
		stop();
	});

	it("folds where the game's cycle ends by default: its own wake at once, an announced head only through the backstop", async () => {
		const game = heldGame();
		const heads = createHeads();
		const {state} = indexedState({
			spec: game.spec,
			heads: heads.of(1),
		});
		const stop = state.subscribe(() => undefined);
		await settle();
		expect(fakes.wakes[0]).toBe(0);

		// the cycle's end (the skeleton's call): woken at once
		state.wake();
		await settle();
		expect(fakes.wakes[0]).toBe(1);

		// a head mid-cycle: not at once, but once the chain has been quiet
		heads.announce(1);
		await settle();
		expect(fakes.wakes[0]).toBe(1);
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(fakes.wakes[0]).toBe(2);
		stop();

		// stopped: the cycle's end has nothing to wake
		state.wake();
		await settle();
		expect(fakes.wakes[0]).toBe(2);
	});

	it("folds at once when asked to be current, so the player's own reveal does not wait for the cycle's end", async () => {
		const game = heldGame();
		const {state} = indexedState({spec: game.spec});
		const stop = state.subscribe(() => undefined);
		await settle();
		game.pending[0].answer({cells: 1, cycle: 2}, 1);
		await settle();
		const updated = state.update();
		await settle();
		expect(fakes.wakes[0]).toBe(1);
		game.pending[1].answer({cells: 2, cycle: 2}, 2);
		await updated;
		stop();
	});

	it("folds every announced head at once when the game says 'each-head'", async () => {
		const game = heldGame();
		const heads = createHeads();
		const {state} = indexedState({
			spec: game.spec,
			wake: 'each-head',
			heads: heads.of(1),
		});
		const stop = state.subscribe(() => undefined);
		await settle();
		heads.announce(1);
		heads.announce(1);
		await settle();
		expect(fakes.wakes[0]).toBe(2);
		stop();
	});
});
