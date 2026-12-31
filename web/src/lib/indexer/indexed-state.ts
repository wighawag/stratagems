/**
 * A GAME'S STATE FROM ITS INDEXER, as the framework's state seam
 * (`OnchainStateStore`): an etherfold processor folding the chain in a worker,
 * not the template's poller. What a game hands `createCommitRevealGame` as its
 * `board`, in place of `poll`.
 *
 * The indexer runs in a dedicated worker (`./host.ts`, through the game's two
 * worker entries, `./worker-choice.ts` choosing which); this tab holds a PORT
 * to it and reads the state back through GraphQL with a follower
 * (`./follower.ts`: one full read, then only the parts whose entities moved).
 *
 * THE WORKER READS THROUGH THE PROVIDER IT IS HANDED, which for a game is the
 * framework's (`connection.provider`): the app's RPC when there is one and the
 * wallet's otherwise, so an account with no wallet still sees the board.
 *
 * STAMPED WITH ITS CYCLE, which is what the framework's handover and its
 * `catching-up` phase read: the cycle the chain was in at the block the state
 * is as of. That block is the last read's, or, once the worker is at the tip,
 * the last block it folded, because a block with no event of the game moves no
 * entity and so triggers no read while the state is still current as of it.
 * Without the second, a quiet chain would leave the board a cycle behind the
 * clock for ever. The race this admits (a block folded whose re-read has not
 * landed) cannot hide a reveal at a cycle boundary: reveals land in their own
 * cycle's reveal phase, so their re-reads were asked for by earlier blocks.
 * ON A CHAIN THAT MAKES BLOCKS ONLY ON DEMAND even the tip may be minutes old,
 * and would leave the board behind until somebody sends something, which nobody
 * can on a board that is behind. There, a state folded up to the chain's last
 * block is as of now, by the chain's clock (`core/connection/chain-clock.ts`).
 *
 * How the cycle is known is `./cycle-stamp.ts`: the block's timestamp under the
 * timed policy, the game's own folded `CycleAdvanced` (`cycleOf`) under Manual,
 * and both under the hybrid policy.
 *
 * WOKEN WHERE THE GAME'S CYCLE ENDS, by default: `wake` is `'on-demand'` here
 * (`createIndexed`'s own default is `'each-head'`), because the commit-reveal
 * skeleton calls the store's `wake()` at each cycle's end (`onEachCycleEnd` in
 * `#lib/game/core/commit-reveal-game.js`), so the host folds a whole cycle's
 * blocks in one go rather than block by block, and a chain in the tab still
 * never waits out the host's rest (`createIndexed`'s backstop wakes it once
 * the chain is quiet, `./wake.ts`). `update()` wakes it too, in any mode: the
 * skeleton asks for it when the player's own reveal lands, which then does not
 * wait for the cycle's end. A game switches it with one line of its own board
 * code: `wake: 'each-head'`, or `false` to poll with the rest.
 *
 * SHOWN FROM THE TAB'S OWN BLOCKS, when the game asks (`optimistic`): on a
 * chain this tab runs, each announced head's logs are folded by the game's own
 * processor as an overlay of the last read (`./optimistic.ts`), so the board
 * moves with the chain rather than with the indexer, and each read that lands
 * (the follower re-reads on every `applied` state-moved notification) rebases
 * the overlay on itself. The stamp is then the overlay's last block, whose
 * `CycleAdvanced` under Manual is in the overlay too.
 *
 * THE PLUMBING IS `createIndexed`'S (`./indexed.ts`, jolly-roger's): the port
 * to the worker, the follower, the worker's progress, the refusal and failure
 * statuses, the subscriber lifecycle and the `gate`. What is this file's is the
 * game's half: the stamp, and the mapping onto the framework's state seam.
 *
 * Written first in stratagems (its `board/indexed-board.ts`).
 */
import type {HostProgress} from '@etherfold/browser';
import {readable, writable, type Readable} from 'svelte/store';
import type {EIP1193Provider} from 'viem';
import {logs} from 'named-logs';
import {chainClockOf} from '#lib/core/connection/chain-clock.js';
import type {CycleConfig} from '#lib/game/core/cycle.js';
import type {
	OnchainStateStatus,
	OnchainStateStore,
	OnchainStateValue,
} from '#lib/game/core/seams.js';
import {
	stampedCycleNumber,
	stampNeedsTimestamp,
	type CycleAnchor,
} from './cycle-stamp';
import type {Execute, StateFollowerSpec, StateRead} from './follower';
import type {WakeSource} from './heads';
import {
	createIndexed,
	headsOf,
	type IndexedError,
	type IndexedValue,
	type IndexerHost,
} from './indexed';
import {
	createOptimisticOverlay,
	type OptimisticOptions,
	type OptimisticOverlay,
} from './optimistic';
import type {WakeBackstop, WakeMode} from './wake';
import type {IndexerWorker} from './worker-choice';

export type {IndexerHost} from './indexed';

const logger = logs('indexer:state');

/** What the state needs of a public client: a block's timestamp, under the timed policy. */
export type BlockTimestamps = {
	getBlock(args: {blockNumber: bigint}): Promise<{timestamp: bigint}>;
};

export type IndexedStateOptions<Part extends string, Data, State> = {
	/** The chain the worker folds: the framework's (`connection.provider`). */
	provider: EIP1193Provider;
	/** Where the block timestamps come from (the framework's `publicClient`). */
	publicClient: BlockTimestamps;
	cycle: CycleConfig;
	/** Which worker, and its name (`indexerWorkerFor`). */
	worker: IndexerWorker;
	/**
	 * The worker, started by the GAME's code: two literal
	 * `new Worker(new URL('./x.worker.ts', import.meta.url), {type: 'module', name})`
	 * so the bundler sees both entries. A test hands `host` instead.
	 */
	startWorker?: (worker: IndexerWorker) => Worker;
	/** The host itself, when it is not a dedicated worker (a test's `mainThreadHost`). */
	host?: () => IndexerHost;
	/** What is indexed: the game's contracts and the events its processor folds. */
	source: unknown;
	/** The stream's finality: part of the digest a publication is found by. */
	finality: number;
	/**
	 * Where the publication index is, for a live chain whose snapshot job
	 * publishes one. Asked when the worker starts, in the browser, because the
	 * locations are usually found relative to the page (`location.href`).
	 */
	publication?: () => {locations: string[]} | undefined;
	/** The game's parts and how to read them. */
	follower: StateFollowerSpec<Part, Data>;
	/** Who plays, for a part that depends on it (`accountPart`). */
	player?: Readable<string | undefined>;
	/** Run only while this is truthy (the app's `chainFetchGate`); always when left out. */
	gate?: Readable<boolean>;
	/** The last re-anchoring `CycleAdvanced`, as folded by the game (read under Manual and hybrid). */
	cycleOf: (data: Data) => CycleAnchor | undefined;
	/** What the seam publishes, from a read and its stamp. */
	present: (data: Data, cycleNumber: number) => State;
	/**
	 * When an announced head wakes the host (`./wake.ts`): `'on-demand'` by
	 * default here (the store's `wake()`, which the skeleton calls where the
	 * cycle ends, with a backstop), `'each-head'`, or `false`.
	 */
	wake?: WakeMode;
	/** The on-demand backstop; `createIndexed`'s default when left out. */
	wakeBackstop?: WakeBackstop;
	/** Where announced heads come from: this tab's heads of the source's chain when left out. */
	heads?: WakeSource;
	/**
	 * Show the board from the chain's own blocks before the indexer folds them
	 * (`./optimistic.ts`): the game's processor, the same the worker runs, and
	 * how its rows lay over the game's data. Only a chain whose heads are
	 * announced (one this tab runs) is folded here; left out, the board is the
	 * indexed read alone.
	 */
	optimistic?: OptimisticOptions<Data>;
};

export type IndexedStateStore<State> = OnchainStateStore<State> & {
	/** The worker's own progress, for a syncing indicator. */
	progress: Readable<HostProgress | undefined>;
	/** Fold now (the game's cycle ended): see `OnchainStateStore.wake`. */
	wake(): void;
};

export function createIndexedState<Part extends string, Data, State>(
	options: IndexedStateOptions<Part, Data, State>,
): IndexedStateStore<State> {
	if (!options.startWorker && !options.host) {
		throw new Error(
			`an indexed state needs the game's worker (startWorker) or a host`,
		);
	}
	// the overlay reads through the executor the follower reads with (a new one
	// per port), so the follower's reads say which it is
	let execute: Execute | undefined;
	const overlay: OptimisticOverlay<Data> | undefined = options.optimistic
		? createOptimisticOverlay({
				options: options.optimistic,
				provider: options.provider,
				source: options.source,
			})
		: undefined;
	const follower: StateFollowerSpec<Part, Data> = overlay
		? {
				...options.follower,
				read: (through, parts, readOptions) => {
					execute = through;
					return options.follower.read(through, parts, readOptions);
				},
			}
		: options.follower;
	const overlayHeads = overlay
		? headsOf({heads: options.heads, source: options.source})
		: undefined;
	const indexed = createIndexed({
		provider: options.provider,
		worker: options.worker,
		startWorker: options.startWorker,
		host: options.host,
		source: options.source,
		finality: options.finality,
		publication: options.publication,
		follower,
		account: options.player,
		gate: options.gate,
		wake: options.wake ?? 'on-demand',
		...(options.wakeBackstop ? {wakeBackstop: options.wakeBackstop} : {}),
		...(options.heads ? {heads: options.heads} : {}),
	});
	const value = writable<OnchainStateValue<State>>({step: 'Unloaded'});
	const status = writable<OnchainStateStatus>({loading: true});
	const progressStore = writable<HostProgress | undefined>(undefined);

	let lastRead: StateRead<Data> | undefined;
	let lastProgress: HostProgress | undefined;
	let lastError: IndexedError | undefined;
	let stampedBlock = -1;
	let stampedCycle: number | undefined;
	/** When the worker last told of a block it had not folded before. */
	let foldedAt = 0;
	// bumped when the last subscriber leaves: a stamp still in flight then is dropped
	let run = 0;
	// bumped each time the overlay moves: a stamp of an older overlay is dropped
	let overlaid = 0;
	const timestamps = new Map<number, Promise<number>>();
	// only a chain that makes blocks on demand has one
	const clock = stampNeedsTimestamp(options.cycle)
		? chainClockOf(options.publicClient)
		: undefined;

	function timestampOf(block: number): Promise<number> {
		const folded = overlay?.timestampOf(block);
		if (folded !== undefined) return Promise.resolve(folded);
		let known = timestamps.get(block);
		if (!known) {
			known = options.publicClient
				.getBlock({blockNumber: BigInt(block)})
				.then((b) => Number(b.timestamp));
			known.catch(() => timestamps.delete(block));
			timestamps.set(block, known);
			if (timestamps.size > 64) {
				const oldest = timestamps.keys().next().value;
				if (oldest !== undefined) timestamps.delete(oldest);
			}
		}
		return known;
	}

	/**
	 * When the state folded up to `block` is as of: the block's own time, or now
	 * where no block has been made since (on a chain that makes them on demand).
	 *
	 * Not right after a block was made, nor right after the worker folded it when
	 * the read is of an earlier one: what it changed may not have been read yet, and
	 * a new cycle must not open on a board that lacks the last reveals of the one
	 * before. A block that changed nothing is never read, so this ends by the time
	 * that takes. The clock below asks again.
	 */
	async function asOf(
		block: number,
		read: StateRead<Data>,
		atTip: boolean,
	): Promise<number> {
		const made = await timestampOf(block);
		if (!clock || !atTip) return made;
		const settling = 2 * clock.blockTimeMs;
		const now = clock.now();
		if ((now - made) * 1000 < settling) return made;
		// either way: a device's clock put back must not make the wait longer
		const sinceFolded = Math.abs(Date.now() - foldedAt);
		if ((read.block ?? 0) < block && sinceFolded < settling) return made;
		// the clock is that of a whole client, which reads the last block too
		const client = options.publicClient as unknown as {
			getBlock(args: {blockTag: 'latest'}): Promise<{number: bigint}>;
		};
		const latest = await client
			.getBlock({blockTag: 'latest'})
			.catch(() => undefined);
		return Number(latest?.number) === block ? Math.floor(now) : made;
	}

	/** Whether the last read has yet to be stamped with the cycle it is by the clock. */
	function isBehindTheClock(): boolean {
		if (!clock || !lastRead || lastProgress?.phase !== 'at-tip') return false;
		if (stampedCycle === undefined) return true;
		const now = Math.floor(clock.now());
		const anchor = options.cycleOf(lastRead.data);
		return stampedCycleNumber(options.cycle, anchor, now) > stampedCycle;
	}

	/** Publish the last read, stamped with the cycle of the block it is as of. */
	async function publish() {
		const read = lastRead;
		if (!read) return;
		const publishing = run;
		const publishingOverlay = overlaid;
		const atTip = lastProgress?.phase === 'at-tip';
		const shown = overlay
			? overlay.over(read)
			: {data: read.data, block: read.block};
		const block = Math.max(
			shown.block ?? 0,
			atTip ? (lastProgress?.lastToBlock ?? 0) : 0,
		);
		if (block === 0) return;
		try {
			const timestamp = stampNeedsTimestamp(options.cycle)
				? await asOf(block, read, atTip)
				: undefined;
			// stopped meanwhile, or a later publish overtook this one while the block was read
			if (
				publishing !== run ||
				read !== lastRead ||
				publishingOverlay !== overlaid ||
				block < stampedBlock
			) {
				return;
			}
			stampedBlock = block;
			const cycleNumber = stampedCycleNumber(
				options.cycle,
				options.cycleOf(shown.data),
				timestamp,
			);
			stampedCycle = cycleNumber;
			value.set({
				step: 'Loaded',
				...options.present(shown.data, cycleNumber),
			});
			// what the node refuses still stands: this read is what was indexed before
			if (lastError?.kind === 'chain') return;
			status.set({loading: !atTip, lastSuccessfulFetch: Date.now()});
		} catch (error) {
			if (publishing !== run) return;
			logger.error(`could not read block ${block}`, error);
			status.update((s) => ({
				...s,
				error: {message: `could not read block ${block}`, cause: error},
			}));
		}
	}

	/** What `createIndexed` publishes, onto the seam's value, status and progress. */
	function follow(next: IndexedValue<Data>) {
		const progressMoved = next.progress !== lastProgress;
		const readMoved = next.read !== lastRead;
		lastRead = next.read;
		if (readMoved && next.read && overlay && execute) {
			overlay.rebase(next.read, execute);
		}
		if (progressMoved) {
			if (next.progress?.lastToBlock !== lastProgress?.lastToBlock) {
				foldedAt = Date.now();
			}
			lastProgress = next.progress;
			progressStore.set(next.progress);
		}
		const error = next.error;
		if (error !== lastError) {
			const wasRefusedByTheChain = lastError?.kind === 'chain';
			lastError = error;
			if (error) {
				const seamError = {message: error.message, cause: error.cause};
				if (error.kind === 'query') {
					status.update((s) => ({...s, error: seamError}));
				} else {
					// a refusal or a stop: the state is not current, and will not be; or
					// the node refuses the indexer, which is still trying
					status.set({loading: false, error: seamError});
				}
			} else if (wasRefusedByTheChain) {
				status.update(({error: _, ...s}) => ({...s, loading: true}));
			}
		}
		// a new read or progress is published (which clears a failed query's
		// error, as a read landing does), unless the indexer refused or stopped
		const over = error?.kind === 'refused' || error?.kind === 'stopped';
		if ((readMoved || progressMoved) && !over) {
			void publish();
		}
	}

	// Started by its first subscriber (in the browser only, while the gate is
	// open: `createIndexed`'s rules), and stopped by its last.
	const lifecycle = readable<OnchainStateValue<State>>(
		{step: 'Unloaded'},
		(set) => {
			const stopValue = value.subscribe(set);
			const stopOverlay = overlay?.onChange(() => {
				overlaid++;
				void publish();
			});
			const stopHeads = overlay ? overlayHeads?.(overlay.head) : undefined;
			const stopIndexed = indexed.subscribe(follow);
			// no block, so nothing the indexer would tell of: the clock alone moves
			const ticking = clock
				? setInterval(() => {
						if (isBehindTheClock()) void publish();
					}, clock.blockTimeMs)
				: undefined;
			return () => {
				run++;
				clearInterval(ticking);
				stopIndexed();
				stopHeads?.();
				stopOverlay?.();
				overlay?.clear();
				execute = undefined;
				stopValue();
			};
		},
	);

	return {
		subscribe: lifecycle.subscribe,
		status: {subscribe: status.subscribe},
		progress: {subscribe: progressStore.subscribe},
		async update() {
			// asked to be current (the player's own reveal landed, a table changed):
			// fold now in any mode, not at the cycle's end or the backstop
			indexed.wake();
			await indexed.refresh();
		},
		wake() {
			indexed.wake();
		},
	};
}
