/**
 * THE COMMIT-REVEAL SKELETON: the wiring every game on this template used to
 * write for itself.
 *
 * The framework already owned every MECHANISM a composition wires (chain time,
 * the cycle trackers, the advance, the submission, the secret, recovery, the
 * handover). What it did not own was the wiring BETWEEN them, and that wiring
 * was the same in every game: measured on 2026-10-24, 181 of the 260 code lines
 * of the reference game's composition were unchanged in reveal-or-die's, and
 * bomber-world's differed from reveal-or-die's by seventeen lines. A third game
 * (stratagems) was about to write a fourth copy.
 *
 * THE SKELETON DECIDES WHEN; THE GAME SAYS WHAT. Chain time feeds the cycle
 * trackers; the trackers feed the phases, the advance and the submission; the
 * submission, the secret and recovery share one derivation; the held board
 * feeds the view; and `start()` re-checks the missed reveal on an identity
 * change, on a submission ending in `Missed` and on a cycle turnover, pokes the
 * advance when a submission lands, resumes when gas arrives, refreshes when
 * a pending acquisition settles, and wakes the board where a cycle ends
 * (`onEachCycleEnd`). None of that is a game's choice, so none of it
 * is a parameter.
 *
 * Everything that IS a game's choice is handed in: its readers and advancer
 * (the contract surface is not inherited, so the skeleton never calls a
 * contract function itself), its board store (a poller in the reference game,
 * an indexer in stratagems: the skeleton must not build one), its adapter and
 * commitment hashing, its stake, its missed-reveal reader, its planning, its
 * hold rule and merge, and what a click means. A part that needs something the
 * skeleton builds is handed in as a FACTORY, called in the order the wiring
 * needs, so the game never has to know that order.
 *
 * Generic over identity and action like `createSubmission`, and names no game.
 * Constructed synchronously and off-browser, like the rest of the context:
 * nothing here starts IO, which belongs to `start()`. See ADR-0002 (jolly-roger).
 */
import {derived, get, readable, type Readable} from 'svelte/store';
import {faucetConfigured} from '#lib/core/ui/faucet/index.js';
import {faucet} from '#lib';
import type {CoreServices} from '#lib/context/core.js';
import type {AccountDataLifecycle} from '#lib/account/lifecycle.js';
import {isRegistered, type DelegationValue} from '#lib/onchain/delegation.js';
import {createChainTime, type ChainTimeStore} from './chain-time';
import {
	createCycleTrackers,
	createThreePhase,
	staticCycleConfig,
	type CycleConfig,
	type CycleInfoStore,
	type CycleReading,
	type ThreePhase,
	type TwoPhase,
} from './cycle';
import {
	advanceRank,
	createCycleAdvance,
	type AdvanceOrder,
	type Attendance,
	type AutoAdvance,
	type CycleAdvanceStore,
} from './advance';
import {
	createSubmission,
	type SubmissionState,
	type SubmissionStorage,
	type SubmissionStore,
} from './submission';
import {createDerivedSecret, type SignMessage} from './secret';
import {
	createSubmissionRecovery,
	type LiveCommitment,
	type RecoveryStore,
} from './recovery';
import {
	holdBoardUntilCycleEnds,
	type HeldBoard,
	type HoldResolvingCycle,
} from './handover';
import {boardIsBehindClock, cyclePhaseOf, type CyclePhase} from './cycle-phase';
import {
	actionsOpenableInRevealPhase,
	receiptPollingInterval,
} from './reveal-window';
import type {
	CommitRevealAdapter,
	GameRenderer,
	OnchainStateStore,
	PlayerIdentity,
	RevealScheduler,
	ViewStateStore,
} from './seams';
import {
	createAcquisition,
	signerFaucet,
	refreshWhenPendingAcquisitionSettles,
	type AcquisitionStore,
} from '#lib/game/acquire/index.js';
import {
	createCanvasEventEmitter,
	type CanvasEventEmitter,
} from '#lib/game/render/events.js';
import {
	createCamera,
	type CameraConfig,
	type CameraControl,
	type CameraWatcher,
} from '#lib/game/render/camera.js';
import {createViewState, type ViewMerge} from '#lib/view/index.js';
import {
	createTableStore,
	tableAllowsPlay,
	type TableState,
	type TableStore,
} from '#lib/game/lobby/table.js';
import {createPollingOnchainState} from '#lib/onchain/state.js';

// ---------------------------------------------------------------------------
// The pieces, each its own function so it can be tested without an app context.
// ---------------------------------------------------------------------------

/**
 * What stands between the player and their first move, in the order it has to
 * happen, so the UI only ever asks for one thing.
 *
 * The framework's half is the two ends: somebody signed in, and this browser
 * allowed to act for them. Between them is the game's own question, what it
 * needs at stake (a reserve, an avatar in custody), and it comes BEFORE the
 * authorisation because acquiring a stake carries the authorisation with it:
 * the purchase funds the signer, which registers itself out of the stipend, so
 * asking to authorise first would demand a transaction the next step includes.
 */
export type SetupNeeded<TStake extends {step: string}> =
	{step: 'sign-in'} | TStake | {step: 'authorise'};

/**
 * The gate, as a pure function, because the two ways to get a gate wrong are
 * opposites: too strict and it hides a playable board behind a demand the
 * player has already met, too loose and it invites a turn that reverts.
 */
export function setupNeeded<TStake extends {step: string}>(params: {
	/** THE ACCOUNT: whether anyone is signed in at all. */
	account: `0x${string}` | undefined;
	/**
	 * The delegation read, already SCOPED to this browser's signer: the chain was
	 * asked about the (account, signer) pair, so `allowed` is about this browser.
	 */
	delegation: DelegationValue;
	/**
	 * The game's answer, already computed: what it still needs at stake, or
	 * undefined. An unfinished read must answer undefined, not "nothing at
	 * stake", or the gate covers a playable board on every load until it lands.
	 */
	stake: TStake | undefined;
}): SetupNeeded<TStake> | undefined {
	if (!params.account) return {step: 'sign-in'};
	if (params.stake) return params.stake;
	// Still reachable once a stake exists: a second browser, or a revoked one,
	// has nothing left to buy to fold the authorisation into.
	if (params.delegation.step === 'Loaded' && !isRegistered(params.delegation)) {
		return {step: 'authorise'};
	}
	return undefined;
}

/**
 * Whether a turn can be taken right now: setup done, and, for a game that says
 * so, the cycle in the window where moves mean anything.
 *
 * `onlyInPlayPhase` is the game's choice. A game whose plan is built from its
 * own position (reveal-or-die) must not plan during the reveal or the
 * catch-up, because what the plan is built from is about to change; a game
 * whose plan is a set of cells (the reference game) has nothing to go stale.
 */
export function canTakeTurnNow(params: {
	setup: unknown;
	phase: CyclePhase;
	onlyInPlayPhase: boolean;
}): boolean {
	if (params.setup !== undefined) return false;
	return !params.onlyInPlayPhase || params.phase === 'play';
}

/**
 * Carry on once the gas arrives.
 *
 * A move that failed for want of gas is the one failure the player can fix, and
 * the fix happens elsewhere (the top-up flow, a faucet, a transfer by hand).
 * Watching the SIGNER'S BALANCE rather than the flow keeps the two decoupled:
 * whatever put gas in the account, the submission resumes. It matters most for
 * a reveal, where the window is short and the stake already committed.
 *
 * This is the one piece of wiring that SPENDS the player's gas without being
 * asked, so it resumes only for the failure the money fixes, as the game's own
 * boundary classified it (`isOutOfGas`), and never on the first reading or on a
 * balance that fell.
 */
export function resumeWhenGasArrives<TAction>(params: {
	submission: Pick<
		SubmissionStore<PlayerIdentity, TAction>,
		'subscribe' | 'value' | 'commit' | 'reveal'
	>;
	signerBalance: Readable<{step: string; value?: bigint}>;
	isOutOfGas: (error: unknown) => boolean;
}): () => void {
	const {submission, signerBalance, isOutOfGas} = params;
	let gasSeen: bigint | undefined;

	return signerBalance.subscribe(($balance) => {
		if ($balance.step !== 'Loaded' || $balance.value === undefined) return;
		const previous = gasSeen;
		gasSeen = $balance.value;
		if (previous === undefined || $balance.value <= previous) return;

		const $submission = submission.value;
		if ($submission.step !== 'Error' || !isOutOfGas($submission.error)) return;
		// Which one is not a detail: revealing when a commit failed would send a
		// reveal for a commitment that was never made.
		if ($submission.during === 'reveal') void submission.reveal();
		else void submission.commit();
	});
}

/**
 * WHERE A CYCLE ENDS, for this browser: the one commit-reveal-specific point a
 * wake, a fold or a save per cycle belongs at (spike 11's seams table, last
 * row). `run` is handed the number of the cycle that ended.
 *
 * It is the cycle trackers' turnover to a HIGHER cycle number, and nothing
 * else, because that one signal covers every way a cycle ends:
 *
 * - under `manual` (and an early `hybrid` close), the advance that opens the
 *   next cycle. When THIS browser sent it, `createCycleAdvance` re-reads the
 *   cycle the moment it is mined (its `refreshCycle`), so the turnover follows
 *   the advance's receipt by one read; in the offline world the tab always
 *   sends it (the played seats poke it, `./played.ts`), so that is every cycle.
 *   Somebody else's advance is seen on the trackers' next read.
 * - under `timed` and `hybrid`, the clock.
 *
 * Once per ended cycle: re-emits of the same cycle are ignored, a reading that
 * goes BACK (a lagging node) is not an end and neither is coming forward again
 * to a cycle already ended, and a jump of several cycles (a tab asleep) is one
 * end, of the cycle before the new one. The first reading is a baseline, not an
 * end. A first reading too far on (a Manual tracker's placeholder, cycle 2
 * until the first read; a timed clock on the wall clock before chain time has
 * synced) costs at most one early end, and never hides a later one: an end is
 * a step up from the last reading, not from the highest. Cycles ended by a clock
 * that was then set back (`timesSetBack`) have yet to end, so they are forgotten.
 */
export function onEachCycleEnd(params: {
	cycleInfo: Readable<{currentCycleNumber: number}>;
	run: (ended: {cycleNumber: number}) => void;
	/** The chain time's, where it can be ahead (`ChainTimeStore.timesSetBack`). */
	timesSetBack?: () => number;
}): () => void {
	let last: number | undefined;
	let lastEnded: number | undefined;
	let setBack = params.timesSetBack?.();
	return params.cycleInfo.subscribe(($cycle) => {
		if (setBack !== params.timesSetBack?.()) {
			setBack = params.timesSetBack?.();
			lastEnded = undefined;
		}
		const current = $cycle.currentCycleNumber;
		const previous = last;
		last = current;
		if (previous === undefined || current <= previous) return;
		const ended = current - 1;
		if (lastEnded !== undefined && ended <= lastEnded) return;
		lastEnded = ended;
		params.run({cycleNumber: ended});
	});
}

/**
 * Run something once per cycle, on the turnover.
 *
 * `cycleInfo` re-emits on every tick of the clock, so the trigger is the CHANGE
 * and not the value; and the first emission is not a change either, since
 * `start()` has just done the initial reads. (From reveal-or-die, where it grew
 * first; the reference game had the same loop inline.)
 */
export function onEachNewCycle(params: {
	cycleInfo: Readable<{currentCycleNumber: number}>;
	run: () => void;
}): () => void {
	let lastCycleNumber: number | undefined;
	return params.cycleInfo.subscribe(($cycle) => {
		if (
			lastCycleNumber !== undefined &&
			$cycle.currentCycleNumber !== lastCycleNumber
		) {
			params.run();
		}
		lastCycleNumber = $cycle.currentCycleNumber;
	});
}

/**
 * Sign with the LOCAL SIGNER, silently, for the commit secret.
 *
 * The SIGNER and not the account, and the reason is the whole feature: sign-in
 * derives the signer from an origin-scoped signature, so the same account
 * derives the same signer on any device and the secret comes back with it.
 * Signing with the account would put a wallet prompt on every commit.
 *
 * It THROWS without a signer rather than falling back to a random secret: a
 * silent fallback produces a submission that looks identical and is not
 * recoverable, which is the failure this exists to prevent.
 */
export function signWithLocalSigner(
	signerExecutor: CoreServices['signerExecutor'],
): SignMessage {
	return async (message) => {
		const executor = get(signerExecutor);
		const signerAccount =
			executor.status === 'ready' ? executor.account : undefined;
		if (
			!signerAccount ||
			typeof signerAccount === 'string' ||
			!signerAccount.signMessage
		) {
			throw new Error(
				'Cannot derive the commit secret: no local signer is available.',
			);
		}
		return signerAccount.signMessage({message});
	};
}

/** Storage for nobody: what the submission gets while no identity is playing. */
function noStorage<TAction, TExtensions extends object>(): SubmissionStorage<
	TAction,
	TExtensions
> {
	return {load: () => undefined, save: () => {}, clear: () => {}};
}

/**
 * Where the player's SAVED TURN is: the account data it lives in, loading,
 * loaded or failed (Q8-6). `none` while nobody is signed in, which the setup
 * gate already answers.
 *
 * A load ERROR is its own state and blocks play: shown as an empty turn, it
 * would invite the player to plan and commit over a committed turn this browser
 * could not read, whose secret may be the only way to open it.
 */
export type SavedTurn =
	| {status: 'none'}
	| {status: 'loading'}
	| {status: 'ready'}
	| {status: 'error'; error: Error};

export function savedTurnOf(lifecycle: AccountDataLifecycle): SavedTurn {
	switch (lifecycle.status) {
		case 'no-account':
			return {status: 'none'};
		case 'loading':
			return {status: 'loading'};
		case 'ready':
			return {status: 'ready'};
		case 'error':
			return {status: 'error', error: lifecycle.error};
	}
}

/**
 * A readable of the CURRENT identity's storage, switching with the identity:
 * the submission is handed ONE storage that resolves to the current
 * identity's at each call, so what it subscribes to has to move with it too.
 */
function followIdentity<TIdentity, TValue>(
	identity: Readable<TIdentity | undefined>,
	pick: (identity: TIdentity) => Readable<TValue> | undefined,
	otherwise: TValue,
): Readable<TValue> {
	return readable<TValue>(otherwise, (set) => {
		let inner: (() => void) | undefined;
		const unsubscribe = identity.subscribe(($identity) => {
			inner?.();
			inner = undefined;
			const source = $identity === undefined ? undefined : pick($identity);
			if (source) inner = source.subscribe(set);
			else set(otherwise);
		});
		return () => {
			unsubscribe();
			inner?.();
		};
	});
}

/**
 * THE SUBMISSION'S STORAGE: whichever identity is playing, resolved at each
 * call (the identity can change while the app runs, and a pending submission
 * filed under another one would fail to reveal and read as a contract bug),
 * with every member of the port passed through, its readiness and changes
 * following the identity. Nobody playing stores nothing and is ready: there is
 * nothing to load.
 */
export function currentIdentityStorage<
	TIdentity extends PlayerIdentity,
	TAction,
	TExtensions extends object,
>(
	identity: Readable<TIdentity | undefined>,
	storageFor: (identity: TIdentity) => SubmissionStorage<TAction, TExtensions>,
): SubmissionStorage<TAction, TExtensions> {
	function current(): SubmissionStorage<TAction, TExtensions> {
		const player = get(identity);
		// `=== undefined`, not falsy: an identity that is a token id can be `0n`.
		if (player === undefined) return noStorage();
		return storageFor(player);
	}
	return {
		load: () => current().load(),
		save: (submission) => current().save(submission),
		clear: () => current().clear(),
		ready: followIdentity(identity, (who) => storageFor(who).ready, true),
		saveDurably: async (submission) => {
			const target = current();
			if (target.saveDurably) await target.saveDurably(submission);
			else target.save(submission);
		},
		committedTurns: (cycleNumber) =>
			current().committedTurns?.(cycleNumber) ?? [],
		changes: followIdentity<TIdentity, unknown>(
			identity,
			(who) => storageFor(who).changes,
			undefined,
		),
		settled: (cycleNumber) => current().settled?.(cycleNumber),
	};
}

/**
 * THIS PAGE'S PLACE IN THE ADVANCE OF A CYCLE, among the pages of its table (see
 * `AdvanceOrder` in `./advance.ts`): a member's page gives way to those before
 * it, and a page holding no key, or whose player has no seat, sends nothing.
 *
 * ONLY AT A TABLE OF THE APP'S OWN WORLD is there anybody to give way to and a
 * list to order by. A world beside the app's (the chain in the tab, a hotseat)
 * has one page, which plays every seat of its table: it never waits. The
 * persistent world has no list of members a page could read.
 */
export function advanceOrderAt(params: {
	/** Whether this browser holds a key to send with. */
	canSend: boolean;
	/** `CoreServices.ownWorld`. */
	ownWorld: boolean;
	/** The table this game is at, or undefined when it is at none. */
	table: TableState | undefined;
	/** This browser's identity as the contract keys it. */
	you: bigint | undefined;
	cycleNumber: number;
	/** How long a block takes, asked only for a member's page. */
	blockTimeMs: () => number;
}): AdvanceOrder {
	const {canSend, ownWorld, table, you, cycleNumber, blockTimeMs} = params;
	if (!canSend) return {place: 'bystander'};
	if (!ownWorld || table === undefined) return {place: 'unordered'};
	// Not read yet, so not known to be a member: the next poll asks again.
	if (table.step !== 'Loaded') return {place: 'bystander'};
	const rank = advanceRank({members: table.roster.members, you, cycleNumber});
	return rank === undefined
		? {place: 'bystander'}
		: {place: 'member', rank, blockTimeMs: blockTimeMs()};
}

// ---------------------------------------------------------------------------
// The skeleton.
// ---------------------------------------------------------------------------

/** What the skeleton needs to know about a game's missed-reveal reader. */
export type MissedRevealReader<TValue> = {
	readonly value: TValue;
	/** Re-read the chain. The skeleton decides when. */
	check(): Promise<void>;
	/** The live commitment it read, which recovery is wired from. */
	commitment: Readable<LiveCommitment | undefined>;
};

/** What the skeleton builds before the game's factories are called. */
export type CycleClock = {
	chainTime: ChainTimeStore;
	cycleInfo: CycleInfoStore;
	twoPhase: Readable<TwoPhase>;
	currentCycleNumber: Readable<number>;
};

/**
 * What a board store is built from: the clock, and for a game that POLLS, the
 * template's poller already wired to it.
 *
 * `poll` is an offer, not the board: the skeleton builds nothing until the game
 * asks, so a game whose board comes from an indexer simply ignores it. What it
 * saves a polling game is the wiring every one of them repeated (the client,
 * the clock, the cycle's length for the log range, the fetch gate), leaving
 * only what is the game's: the camera, the zones, the reader, the empty board.
 */
export type BoardSource = CycleClock & {
	/** What the player is looking at, which a camera-scoped board reads. */
	camera: CameraWatcher;
	poll: <TState>(
		params: Pick<
			Parameters<typeof createPollingOnchainState<TState>>[0],
			'zonesForCamera' | 'read' | 'emptyState' | 'config'
		>,
	) => OnchainStateStore<TState & {cycleNumber: number}>;
};

/**
 * THE GAME'S TYPES, named once.
 *
 * One record rather than nine type parameters, because a composition has
 * factories whose arguments the skeleton supplies, and TypeScript cannot infer
 * a type parameter through those: the game declares the record and passes it,
 * `createCommitRevealGame<MyGame>(...)`, and every part is checked against it.
 */
export type GameTypes = {
	/** WHO PLAYS. Use the alias from `#lib/game/identity.js`. */
	identity: PlayerIdentity;
	/** One planned action of a turn. */
	action: unknown;
	/** The board store's loaded value, stamped with its cycle. */
	board: {cycleNumber: number};
	/** What the view draws. */
	view: unknown;
	/** The game's planning store; its `plan` is what the view overlays. */
	planning: {plan: Readable<unknown>};
	/** The game's missed-reveal reader. */
	missedReveal: MissedRevealReader<unknown>;
	/** The game's step of the setup gate. */
	stake: {step: string};
	/** The game's choice of rendering surface, named in its own render module. */
	surface: unknown;
	/**
	 * What the LAYERS this game uses keep with each turn, composed from the type
	 * each layer exports for its own namespace (`{fuzd?: FuzdSchedule}`).
	 * Optional: a game with no layer leaves it out, and gets `{}`. See
	 * `PersistedSubmission['extensions']`.
	 */
	extensions?: object;
};

/** A game's composed extensions, `{}` when it declares none. */
export type ExtensionsOf<T extends GameTypes> = T extends {
	extensions: infer E extends object;
}
	? E
	: {};

type LocalOf<T extends GameTypes> =
	T['planning']['plan'] extends Readable<infer L> ? L : never;
type MissedValueOf<T extends GameTypes> = T['missedReveal']['value'];

export type CommitRevealGameParts<T extends GameTypes> = {
	/** WHO PLAYS: what the submission, the secret and the storage are keyed by. */
	identity: Readable<T['identity'] | undefined>;
	/** The game contract: the secret is domain-separated by it. */
	contract: `0x${string}`;
	cycle: {
		/** The deployment's cycle policy and durations. */
		config: CycleConfig;
		readCycle: () => Promise<CycleReading>;
		readAttendance: () => Promise<Attendance>;
		advance: () => Promise<unknown>;
		/**
		 * Does THIS GAME'S CONTRACT re-check an advance? The game's to answer from
		 * its own contract, never the framework's: see `advance.ts`.
		 */
		contractIsTheJudge: boolean;
		/**
		 * WHEN THIS BROWSER PUSHES THE CYCLE (`advance.ts`'s `AutoAdvance`).
		 * Defaults to pushing only where nothing else will (a Manual cycle); a
		 * game on the hybrid policy that wants a phase to close the moment
		 * everyone has acted says `eagerly`.
		 */
		auto?: AutoAdvance;
	};
	/**
	 * Actions per reveal chunk, when the game chains its reveal. Bounds how much
	 * of a turn this client could still OPEN before the reveal phase shuts;
	 * without it nothing is bounded.
	 */
	actionsPerReveal?: number;
	/**
	 * The board store, built by the game: a poller, an indexer, anything that
	 * satisfies the seam and stamps each loaded value with its cycle.
	 */
	/** What the camera may show, in game units. */
	camera: CameraConfig;
	board: (source: BoardSource) => OnchainStateStore<T['board']>;
	/** The game's missed-reveal reader, and whether its answer blocks a commit. */
	missedReveal: (clock: CycleClock) => T['missedReveal'];
	blocksCommitting: (value: MissedValueOf<T>) => boolean;
	/**
	 * The adapter, given the guard to run before every commit: refuse while an
	 * unrevealed commitment is in the way, in words the player can act on.
	 */
	adapter: (guard: {
		beforeCommit: () => Promise<void>;
	}) => CommitRevealAdapter<T['identity'], T['action']>;
	/** The hash the commitment is, exactly as the adapter commits it. */
	buildCommitment: (params: {
		actions: readonly T['action'][];
		secret: `0x${string}`;
	}) => {hash: `0x${string}`};
	/** Where one identity's submission persists. A wire: see AGENTS.md. */
	storageFor: (
		identity: T['identity'],
	) => SubmissionStorage<T['action'], ExtensionsOf<T>>;
	/**
	 * Who else sends the reveal, when the game has one: handed to the adapter at
	 * every commit (see `RevealScheduler`). A layer supplies it (`with/fuzd`);
	 * without one, nothing is scheduled and nothing changes.
	 */
	scheduler?: RevealScheduler<T['identity'], ExtensionsOf<T>>;
	/**
	 * Passed through to `createSubmission`, each one only when the game chose it,
	 * so a game that says nothing keeps the submission's own defaults
	 * (`autoReveal: 'immediately'`, `fallbackRevealAfter: 0.5`).
	 */
	submission?: Pick<
		Parameters<typeof createSubmission>[0],
		'commitWhenIdle' | 'autoReveal' | 'fallbackRevealAfter'
	>;
	/** Whether a failed move failed for want of the signer's gas. */
	isOutOfGas: (error: unknown) => boolean;
	stake: {
		/** Re-read what the player has at stake. */
		refresh: () => Promise<unknown> | void;
		/** The game's step of the setup gate, or undefined. */
		needed: Readable<T['stake'] | undefined>;
		/** How a stake is acquired, and the grant the signer is shown with. */
		acquisition: Parameters<typeof createAcquisition>[0]['acquisition'];
		grant: Parameters<typeof createAcquisition>[0]['grant'];
	};
	/**
	 * The game's planning store. Handed the clock and the RAW board as well as
	 * the submission, for a game whose legal moves depend on what the chain
	 * holds this cycle (bomber-world's bombs): that is about the chain, not
	 * about what the held board shows.
	 */
	planning: (
		params: CycleClock & {
			submission: SubmissionStore<T['identity'], T['action'], ExtensionsOf<T>>;
			maxOpenableActions: Readable<number | undefined>;
			onchainState: OnchainStateStore<T['board']>;
		},
	) => T['planning'];
	/** What the resolving cycle may not show yet, and the display copy of the plan. */
	hold: HoldResolvingCycle<T['board']>;
	holdPlan: (params: {
		submission: Readable<SubmissionState<T['action']>>;
		plan: Readable<LocalOf<T>>;
		holding: Readable<number | undefined>;
	}) => Readable<LocalOf<T>>;
	merge: ViewMerge<T['board'], LocalOf<T>, T['view']>;
	/** The game's renderer, drawing the view. */
	renderer: (params: {
		viewState: ViewStateStore<T['view']>;
	}) => GameRenderer<T['surface']>;
	/** What a click means, in game units and unsnapped. Ignored until ready. */
	click: (
		position: {x: number; y: number},
		parts: {planning: T['planning']},
	) => void;
	/**
	 * Where a hovering mouse points, like `click`; `undefined` when it points
	 * nowhere, and also whenever the game is not ready (a hover must not
	 * promise a click that would be ignored). Optional: a game with nothing to
	 * highlight leaves it out.
	 */
	hover?: (
		position: {x: number; y: number} | undefined,
		parts: {planning: T['planning']},
	) => void;
	/** See `canTakeTurnNow`. */
	onlyInPlayPhase?: boolean;
	/**
	 * Called where a cycle ends (`onEachCycleEnd`), with the cycle that ended,
	 * for what a game does once per cycle (a save, its own fold). Optional: the
	 * skeleton already wakes the board there (`OnchainStateStore.wake`).
	 */
	onCycleEnd?: (ended: {cycleNumber: number}) => void;
	/** The game's own IO, started with the skeleton's. Returns its teardown. */
	start?: () => () => void;
};

export type CommitRevealGame<T extends GameTypes> = {
	/**
	 * What a game's own `Game` member is built from: spread it, and add the
	 * game's parts beside it.
	 */
	game: CycleClock & {
		/**
		 * WHO IS SIGNED IN: the account, which owns. Not who PLAYS, which is the
		 * game's `activeIdentity`; not the local signer, which sends.
		 */
		identity: CoreServices['account'];
		threePhase: Readable<ThreePhase>;
		/** The four-part model the HUD draws: `threePhase` plus the board's lag. */
		phase: Readable<CyclePhase>;
		cycleAdvance: CycleAdvanceStore;
		submission: SubmissionStore<T['identity'], T['action'], ExtensionsOf<T>>;
		planning: T['planning'];
		missedReveal: T['missedReveal'];
		recovery: RecoveryStore<T['action']>;
		acquisition: AcquisitionStore;
		setup: Readable<SetupNeeded<T['stake']> | undefined>;
		/**
		 * Setup done, the phase right, AND the saved turn loaded: while it loads
		 * (or failed to) the board refuses plans and nothing can be committed.
		 */
		readyToPlay: Readable<boolean>;
		/** Where the saved turn is, for the HUD to say: see {@link SavedTurn}. */
		savedTurn: Readable<SavedTurn>;
		/**
		 * The table this game is at (`?game=<address>`), if it is at one: its
		 * roster, its lobby screen and the creator's powers. See
		 * `#lib/game/lobby/table.js`.
		 */
		table: TableStore | undefined;
	};
	/** The board as the chain says it. What FETCHES reads this. */
	onchainState: OnchainStateStore<T['board']>;
	/** The board as the player is shown it: the resolving cycle held back. */
	heldBoard: HeldBoard<T['board']>;
	viewState: ViewStateStore<T['view']>;
	/** The one secret derivation, for a game that searches for a lost turn. */
	makeSecret: (params: {
		cycleNumber: number;
		identity: T['identity'];
	}) => Promise<`0x${string}`>;
	maxOpenableActions: Readable<number | undefined>;
	/**
	 * The render seam: the camera, the game's renderer, and the canvas's events.
	 * Nothing here names a rendering library; `T['surface']` is the game's.
	 */
	render: {
		camera: CameraWatcher;
		cameraControl: CameraControl;
		gameRenderer: GameRenderer<T['surface']>;
		eventEmitter: CanvasEventEmitter;
	};
	/** Begin the IO, the game's `start` included. Returns the teardown. */
	start(): () => void;
};

export function createCommitRevealGame<T extends GameTypes>(
	core: CoreServices,
	parts: CommitRevealGameParts<T>,
): CommitRevealGame<T> {
	type TIdentity = T['identity'];
	type TAction = T['action'];
	type TBoard = T['board'];
	type TLocal = LocalOf<T>;
	type TView = T['view'];
	type TStake = T['stake'];
	type TExtensions = ExtensionsOf<T>;
	const {identity} = parts;
	const chainId = core.deployments.get().chain.id;

	// WHO ELSE REVEALS: the WORLD'S revealer when it has one (a hotseat world,
	// `CoreServices.scheduler`), in place of the game's own; and then this
	// browser reveals only as a fallback, or the person who committed last
	// would race the revealer for the same reveal. The game's scheduler
	// otherwise (a layer's, `with/fuzd`), and the game's choice of when.
	const scheduler: RevealScheduler<T['identity'], ExtensionsOf<T>> | undefined =
		core.scheduler ?? parts.scheduler;
	const autoReveal = core.scheduler
		? ('fallback' as const)
		: parts.submission?.autoReveal;

	// Chain-synced, unlike the UI clock: the phases are defined against block
	// timestamps, and a drifting browser clock would show the wrong phase.
	const chainTime = createChainTime({
		publicClient: core.publicClient,
		minPollingInterval: 100,
	});
	// WHICH CLOCK THE DEPLOYMENT RUNS: timed is arithmetic and asks the chain
	// nothing; manual and hybrid can be moved by a transaction, so the chain is
	// the authority and `chainTime` only predicts between reads.
	const {
		cycleInfo,
		twoPhase,
		refresh: refreshCycle,
	} = createCycleTrackers({
		chainTime,
		config: staticCycleConfig(parts.cycle.config),
		readCycle: parts.cycle.readCycle,
	});
	const threePhase = createThreePhase(cycleInfo);
	const currentCycleNumber = derived(
		cycleInfo,
		($cycle) => $cycle.currentCycleNumber,
	);
	const clock: CycleClock = {
		chainTime,
		cycleInfo,
		twoPhase,
		currentCycleNumber,
	};

	// This browser's identity as the contract keys it: a table's member.
	const you = derived(parts.identity, ($identity) =>
		$identity === undefined ? undefined : BigInt($identity),
	);
	// How long a block takes here: measured, or what the chain declares until it
	// has been.
	const blockTimeMs = () => {
		const seconds = get(chainTime).lastSync?.averageBlockTime;
		return seconds === undefined ? core.appConfig.blockTimeMs : seconds * 1000;
	};

	// Built for every policy and INERT under the timed one; under `manual` it is
	// what makes a round completable at all.
	const cycleAdvance = createCycleAdvance({
		cycleInfo,
		readAttendance: parts.cycle.readAttendance,
		advance: parts.cycle.advance,
		refreshCycle,
		contractIsTheJudge: parts.cycle.contractIsTheJudge,
		auto: parts.cycle.auto,
		order: (cycleNumber) =>
			advanceOrderAt({
				canSend: get(core.signerExecutor).status === 'ready',
				ownWorld: core.ownWorld,
				table: get(tableState),
				you: get(you),
				cycleNumber,
				blockTimeMs,
			}),
	});

	const {camera, cameraControl} = createCamera(parts.camera);
	const {commitPhaseDuration, revealPhaseDuration} = parts.cycle.config;
	const onchainState = parts.board({
		...clock,
		camera,
		poll: (params) =>
			createPollingOnchainState({
				...params,
				camera,
				publicClient: core.publicClient,
				cycleInfo,
				chainTime,
				cycleDuration: commitPhaseDuration + revealPhaseDuration,
				fetchGate: core.chainFetchGate,
			}),
	});

	// A comparison, not a state machine, so it cannot go stale: see
	// `cycle-phase.ts` for the rule and the trap it avoids.
	const boardBehindClock = derived(
		[currentCycleNumber, onchainState],
		([$cycle, $state]) =>
			boardIsBehindClock({
				board: $state as {step: string; cycleNumber?: number},
				currentCycleNumber: $cycle,
			}),
	);
	const phase = derived([threePhase, boardBehindClock], ([$three, $behind]) =>
		cyclePhaseOf($three, $behind),
	);

	const acquisition = createAcquisition({
		deps: core,
		acquisition: parts.stake.acquisition,
		// THE ACCOUNT, not the identity: a purchase is credited to whoever owns
		// the result, even when what it buys is a token.
		owner: core.account,
		grant: parts.stake.grant,
		// The stake exists the moment the transaction lands, so re-reading is what
		// takes the player past the setup gate and onto the board.
		onAcquired: () => void parts.stake.refresh(),
		faucetCanFund: faucetConfigured(faucet),
		// An account that cannot send pays through this browser's key, which the
		// faucet funds: `paymentMethods`' `faucet` method (demo-fixes DF3, here
		// for the purchase). Whether there is a faucet is the build's; its API and
		// link are read at the claim.
		fundSigner: signerFaucet(core, faucet),
	});

	const storage = currentIdentityStorage<TIdentity, TAction, TExtensions>(
		identity,
		parts.storageFor,
	);

	const missedReveal = parts.missedReveal(clock);

	// ONE derivation, shared by the submission and by recovery (and by any search
	// a game runs): they must reproduce EXACTLY what was committed with, and two
	// constructions would agree today and diverge the day one is edited.
	const makeSecret = createDerivedSecret<TIdentity>({
		sign: signWithLocalSigner(core.signerExecutor),
		chainId,
		contract: parts.contract,
	});

	const submission = createSubmission<TIdentity, TAction, TExtensions>({
		cycleInfo,
		// DERIVED, not random, so a cleared browser does not cost the stake. What
		// it does not recover is the ACTIONS: see `recovery.ts`.
		makeSecret,
		adapter: parts.adapter({
			// Acknowledging a missed reveal forfeits, so it is never done on the
			// player's behalf; refusing here is what makes the reason visible
			// instead of a bare revert.
			beforeCommit: async () => {
				await missedReveal.check();
				if (parts.blocksCommitting(missedReveal.value)) {
					throw new Error(
						'An earlier commitment was never revealed. Acknowledge the missed reveal to play again.',
					);
				}
			},
		}),
		storage,
		identity,
		// The chain's commitment for the cycle in progress, which the
		// missed-reveal reader already reads: it decides between two stored
		// turns for one cycle, and takes up a commit that was never recorded.
		liveCommitment: missedReveal.commitment,
		...(scheduler ? {scheduler} : {}),
		...(parts.submission?.commitWhenIdle
			? {commitWhenIdle: parts.submission.commitWhenIdle}
			: {}),
		// WHEN THIS BROWSER REVEALS is the game's choice (P7): `fallback` where a
		// scheduler is expected to reveal, `immediately` otherwise. Before this the
		// skeleton passed only `commitWhenIdle`, so no game could choose.
		...(autoReveal ? {autoReveal} : {}),
		...(parts.submission?.fallbackRevealAfter !== undefined
			? {fallbackRevealAfter: parts.submission.fallbackRevealAfter}
			: {}),
		// Awaited before the submission reports itself revealed, so the confirmed
		// moves are on the board by the time the planned ones stop being drawn. An
		// indexed board only STARTS its fold here (its `update()` wakes the host
		// and reads at once, so the reveal usually lands on the next read, a
		// moment later): on `wake: 'on-demand'` that is what keeps the player's
		// own reveal from waiting for the cycle's end.
		onSettled: async () => {
			await Promise.all([onchainState.update(), parts.stake.refresh()]);
		},
	});

	// How much of a turn could still be OPENED before the reveal phase shuts,
	// from the measured block time. Undefined bounds nothing: before the first
	// sync, under a manual cycle (no deadline), or for a game with no chunks.
	const {actionsPerReveal} = parts;
	const maxOpenableActions: Readable<number | undefined> =
		actionsPerReveal === undefined
			? readable(undefined)
			: derived(chainTime, ($chainTime) => {
					const averageBlockTime = $chainTime.lastSync?.averageBlockTime;
					if (averageBlockTime === undefined) return undefined;
					return actionsOpenableInRevealPhase({
						revealPhaseDuration,
						averageBlockTime,
						pollingInterval: receiptPollingInterval(revealPhaseDuration),
						actionsPerReveal,
					});
				});

	const planning = parts.planning({
		...clock,
		submission,
		maxOpenableActions,
		onchainState,
	});

	// The chain says a commitment exists; this browser may not know it.
	const recovery = createSubmissionRecovery<TIdentity, TAction>({
		submission,
		commitment: missedReveal.commitment,
		identity,
		makeSecret,
		buildCommitment: parts.buildCommitment,
	});

	// THE HELD BOARD: reveals land in mempool order, so a board that drew each as
	// it landed would play a simultaneous cycle out in payment order. Fetching
	// keeps reading the raw store; this is only what the player is shown.
	const heldBoard = holdBoardUntilCycleEnds<TBoard>({
		state: onchainState,
		phase: twoPhase,
		cycleNumber: currentCycleNumber,
		hold: parts.hold,
	});

	const viewState = createViewState<TBoard, TLocal, TView>({
		onchainState: heldBoard.board as OnchainStateStore<
			TBoard & {cycleNumber: number}
		>,
		// THE DISPLAY COPY of the plan, released by the board's own signal, so the
		// overlay and the board's account of the turn hand over with nothing in
		// between. Everything that ACTS on a turn keeps reading `planning.plan`.
		localState: parts.holdPlan({
			submission,
			// The record's constraint is `Readable<unknown>`; `LocalOf` is what it
			// actually holds, which TypeScript cannot see inside the generic.
			plan: planning.plan as Readable<TLocal>,
			holding: heldBoard.holding,
		}),
		merge: parts.merge,
	});

	const setup = derived(
		[core.account, core.delegation, parts.stake.needed],
		([$account, $delegation, $stake]) =>
			setupNeeded<TStake>({
				account: $account,
				delegation: $delegation,
				stake: $stake,
			}),
	);
	const onlyInPlayPhase = parts.onlyInPlayPhase ?? false;
	const savedTurn = derived(core.accountData.lifecycle$, savedTurnOf);
	// AT A TABLE (`#lib/game/lobby/table.js`): its roster, polled beside the game,
	// with the creator's two transactions, which move the cycle, so it is read
	// again after either lands. Every game at a table has this and none writes
	// it: a member is the game's identity as the contract keys it.
	const table = core.table
		? createTableStore({
				deps: core,
				table: core.table,
				you,
				onChanged: () => void cycleAdvance.check(),
				...(core.tableSeatLabels ? {labels: core.tableSeatLabels} : {}),
			})
		: undefined;
	// No turn there until it has started, and then only from a member: before
	// that the contract refuses every commitment, so a plan could only revert.
	const tableState: Readable<TableState | undefined> =
		table ?? readable(undefined);
	const readyToPlay = derived(
		[setup, phase, savedTurn, tableState],
		([$setup, $phase, $savedTurn, $table]) =>
			$savedTurn.status === 'ready' &&
			tableAllowsPlay($table) &&
			canTakeTurnNow({setup: $setup, phase: $phase, onlyInPlayPhase}),
	);

	const gameRenderer = parts.renderer({viewState});
	const eventEmitter = createCanvasEventEmitter();

	function start() {
		const stopSubmission = submission.start();
		const stopCycleAdvance = cycleAdvance.start();
		const stopTable = table?.startPolling();
		// The advance's order waits by the block time, which `chainTime` measures
		// only while something listens: a Manual cycle does not.
		const stopChainTime =
			table && core.ownWorld ? chainTime.subscribe(() => {}) : undefined;

		// A click is only a click to the canvas; what it MEANS is the game's, and
		// it means nothing until the player could commit it.
		const onClicked = (position: {x: number; y: number}) => {
			if (!get(readyToPlay)) return;
			parts.click(position, {planning});
		};
		eventEmitter.on('clicked', onClicked);
		const onHovered = (position: {x: number; y: number} | undefined) => {
			parts.hover?.(get(readyToPlay) ? position : undefined, {planning});
		};
		eventEmitter.on('hovered', onHovered);
		// and a hover lit while ready goes out when the game stops being ready,
		// not on the next mouse move
		const unsubscribeReadyHover = parts.hover
			? readyToPlay.subscribe(($ready) => {
					if (!$ready) parts.hover?.(undefined, {planning});
				})
			: undefined;

		// Whether a commitment is outstanding is a fact about the IDENTITY, not
		// about this browser: re-read whenever it changes, which is also how a
		// player who lost their local state finds out.
		void missedReveal.check();
		const unsubscribeIdentity = identity.subscribe(() => {
			void missedReveal.check();
		});

		// Ending in Missed locally means very likely blocked on chain too. And a
		// submission that just LANDED may have completed unanimity: asking then
		// rather than on the next poll is what makes a manual round feel instant.
		const unsubscribeSubmission = submission.subscribe(($submission) => {
			if ($submission.step === 'Missed') void missedReveal.check();
			if ($submission.step === 'Committed' || $submission.step === 'Revealed') {
				void cycleAdvance.check();
			}
		});

		const unsubscribeGas = resumeWhenGasArrives({
			submission,
			signerBalance: core.signerBalance,
			isOutOfGas: parts.isOutOfGas,
		});

		// A purchase in flight when the tab was last closed finishes with nobody
		// watching; without this the player waits until they reload again.
		const unsubscribeAcquisition = refreshWhenPendingAcquisitionSettles({
			acquisition,
			onSettled: () => void parts.stake.refresh(),
		});

		// Whether a commitment counts as MISSED is a question about the current
		// cycle: the same commitment is live in its cycle and forfeit in the next,
		// so a tab open across the boundary must ask again.
		const unsubscribeCycle = onEachNewCycle({
			cycleInfo,
			run: () => void missedReveal.check(),
		});

		// WHERE THE CYCLE ENDS: the board folds the whole cycle's blocks in one go
		// (an indexed board on `wake: 'on-demand'`, its default), at the moment the
		// clock moves on and the board would otherwise be a cycle behind it; then
		// whatever the game does once per cycle.
		const unsubscribeCycleEnd = onEachCycleEnd({
			cycleInfo,
			timesSetBack: chainTime.timesSetBack,
			run: (ended) => {
				onchainState.wake?.();
				parts.onCycleEnd?.(ended);
			},
		});

		const stopGame = parts.start?.();

		return () => {
			stopSubmission();
			stopCycleAdvance();
			stopTable?.();
			stopChainTime?.();
			eventEmitter.off('clicked', onClicked);
			eventEmitter.off('hovered', onHovered);
			unsubscribeReadyHover?.();
			unsubscribeIdentity();
			unsubscribeSubmission();
			unsubscribeCycle();
			unsubscribeCycleEnd();
			unsubscribeGas();
			unsubscribeAcquisition();
			stopGame?.();
		};
	}

	return {
		game: {
			identity: core.account,
			chainTime,
			cycleInfo,
			twoPhase,
			currentCycleNumber,
			threePhase,
			phase,
			cycleAdvance,
			submission,
			planning,
			missedReveal,
			recovery,
			acquisition,
			setup,
			readyToPlay,
			table,
			savedTurn,
		},
		onchainState,
		heldBoard,
		viewState,
		makeSecret,
		maxOpenableActions,
		render: {camera, cameraControl, gameRenderer, eventEmitter},
		start,
	};
}
