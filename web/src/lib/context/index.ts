/**
 * The app context, composed.
 *
 * Two halves, deliberately in two files, and the shape is INHERITED from
 * jolly-roger rather than invented here:
 *
 * - `./core.ts` is the template's. Connection, executors, balances, transaction
 *   observation, the RPC-health picture. It is merged down from upstream, so
 *   the less it differs the better.
 * - The game's half is the commit-reveal framework wired to one game. It is
 *   what a descendant of this template rewrites, and it is reached through the
 *   `#app-specific` import (see web/package.json), so a game keeps it beside its own
 *   code and points the import there.
 *
 * The core builds the game rather than the other way round, because the order
 * matters: the game needs the connection, and the health/refresh wiring needs
 * the game's chain reads. See the injection point in `core.ts`.
 */
import {derived, readable, type Readable} from 'svelte/store';
import type {EIP1193Provider} from 'viem';
import {createCoreContext, type ConnectionFactory} from './core.js';
import * as app from '#app-specific';
import {createAppContext, SIGNER_GRANT} from '#app-specific';
import type {Context} from './types.js';
import type {PlayerIdentity, RevealScheduler} from '#lib/game/core/seams.js';
import {params} from '#lib';
import {deployments} from '#lib/deployments-store.js';
import {establishRemoteConnection} from '#lib/core/connection/remote.js';
import type {DeploymentsStore} from '#lib/core/connection/types.js';
import {
	tableFromParam,
	type ResolvedTable,
	type TableLobby,
} from '#lib/game/lobby/table.js';
import {
	createContextOpening,
	tableReaderFor,
	type ContextOpeningStore,
} from './table-gate.js';
import {resolveURLForThisPage} from '#lib/core/env/same-host.js';
import {PUBLIC_NODE_URL} from '#lib/kit/env.js';
import {accountDataSync} from '#lib/sync/index.js';

/**
 * THE GAME'S TABLES, if it has any: the `lobby` its `#app-specific` module
 * exports. Optional, read off the module rather than imported by name, so a
 * game with no tables declares nothing and compiles unedited. Asked with `in`
 * first, as `./toasts.ts` does and for the reason it gives.
 */
export const lobby: TableLobby | undefined =
	'lobby' in app ? (app as unknown as {lobby?: TableLobby}).lobby : undefined;

/**
 * The table this page is at: `?game=<address>`, when the game has tables.
 * Read once, as the context is, so moving between tables is a page load. An
 * address, and no more: what is there is {@link openContext}'s to find out.
 */
export function tableOfThisPage(): `0x${string}` | undefined {
	return lobby ? tableFromParam(params.game) : undefined;
}

/** The remote chain, with the game at `table`: the world's records, made the table's by the game. */
function establishTableConnection(
	lobbyOfTheGame: TableLobby,
	table: ResolvedTable,
): ConnectionFactory {
	const records = lobbyOfTheGame.deploymentsAt(deployments.get(), table);
	const store: DeploymentsStore = {
		...readable(records),
		get: () => records,
	};
	return (request) =>
		establishRemoteConnection({...request, deployments: store});
}

export type {
	CoreServices,
	ConnectionFactory,
	ConnectionRequest,
} from './core.js';

/**
 * @param options.establishConnection WHICH WORLD this context describes. Omit
 * it for the app's own remote chain, which is what a single-world app wants and
 * what every route here passes today. An app offering a second world - another
 * network, or an execution-only node in the tab - builds a context per world and
 * hands each one its own factory. See `ConnectionFactory` in `./core.ts`.
 */
export function createContext(options?: {
	establishConnection?: ConnectionFactory;
	/**
	 * Who reveals for this world's players, when the world has someone (a
	 * hotseat world's local revealer): see `CoreServices.scheduler`.
	 */
	scheduler?: RevealScheduler<PlayerIdentity>;
	/**
	 * THE TABLE this page is at, RESOLVED ({@link openContext}): the record is
	 * composed with the game at its address and its history starting at the
	 * block it was created in. Omitted, the page is at the game's world.
	 *
	 * WITH A CONNECTION OF ITS OWN, the connection is the table's already (an
	 * offline world composes it over the table's record) and this only says
	 * the game is at a table, so the table's roster and its creator's powers
	 * come with it.
	 */
	table?: ResolvedTable;
	/**
	 * How the table's members are named, where the world knows better than
	 * their identity: see `CoreServices.tableSeatLabels`.
	 */
	seatLabels?: (player: bigint) => string | undefined;
}): {
	context: Context;
	start: () => () => void;
} {
	// Both of the game's contributions travel the same way, and for the same
	// reason: `core.ts` must not import `game.ts`. The grant is this app's answer
	// to "what is this browser's key for", which two pieces of shared UI need
	// (the payment dialog's consent step and the account panel's delegation row)
	// and neither can work out. See ui/delegation/grant.
	// AT A TABLE, the whole page is: one connection and one account's data,
	// with the game at the table's address. A second context beside the app's
	// would be a second connection to the same wallet and a second writer of
	// the same account data. A connection handed in is the table's own (an
	// offline table's, composed over its record by the world); otherwise the
	// remote chain's, with the world's records made the table's.
	const table = options?.table;
	return createCoreContext({
		createApp: createAppContext,
		signerGrant: SIGNER_GRANT,
		establishConnection:
			options?.establishConnection ??
			(table && lobby ? establishTableConnection(lobby, table) : undefined),
		// `with/sync`: the account data syncs through waxdb (#lib/sync), for the
		// app's own chain (a table is on it) only; a world beside it keeps its
		// data to itself.
		accountDataSync: options?.establishConnection
			? undefined
			: accountDataSync(),
		// the same line for `ownWorld` (DF19a): a table is on the app's own
		// chain, only a world given here is beside it
		ownWorld: !options?.establishConnection,
		table: table?.address,
		...(options?.seatLabels ? {tableSeatLabels: options.seatLabels} : {}),
		...(options?.scheduler ? {scheduler: options.scheduler} : {}),
	});
}

export type PageContext = ReturnType<typeof createContext>;

/**
 * THIS PAGE'S CONTEXT, through the table gate (`./table-gate.ts`): `Ready` at
 * once, built synchronously, on a page at no table (and on the server, which
 * never sees a query); at a table, `Opening` until the table is resolved, then
 * `Ready` with the context composed at it, or `NotATable`, or `Unreachable`.
 * What the layout builds; a route that composes another world calls
 * {@link createContext} with its own connection instead.
 */
export function openContext(): ContextOpeningStore<PageContext> {
	const table = tableOfThisPage();
	return createContextOpening<PageContext>({
		table,
		implementation: () => lobby!.implementation(deployments.get()).address,
		chain: () => deployments.get().chain,
		reader: () =>
			tableReaderFor({
				nodeURL: resolveURLForThisPage(PUBLIC_NODE_URL),
				chain: deployments.get().chain,
				injected:
					typeof window === 'undefined'
						? undefined
						: (window as unknown as {ethereum?: EIP1193Provider}).ethereum,
			}),
		compose: (resolved) =>
			createContext(resolved ? {table: resolved} : undefined),
	});
}

/**
 * The context's `fatal`, once there is a context: nothing is fatal while a
 * table is being opened (the gate says what is happening instead).
 */
export function fatalOf(
	opening: Readable<{step: string; context?: PageContext}>,
): Readable<string | undefined> {
	return derived(opening, ($opening, set) => {
		if ($opening.step !== 'Ready' || !$opening.context) {
			set(undefined);
			return;
		}
		return $opening.context.context.fatal.subscribe(set);
	});
}
