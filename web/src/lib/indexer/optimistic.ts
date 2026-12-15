/**
 * THE BOARD FROM THE TAB'S OWN BLOCKS, BEFORE THE INDEXER HAS FOLDED THEM: an
 * overlay of the game's indexed state (`./indexed-state.ts`, the `optimistic`
 * option), for a chain this tab runs.
 *
 * The indexer folds a block some time after it is mined: at once, then its
 * GraphQL read, under `wake: 'each-head'`; at the end of the cycle under
 * `'on-demand'`; and on a phone the fold itself costs a few hundred
 * milliseconds (conquest-bootstrap-spikes spike 11, Q6). A chain in this tab
 * announces each head it mines (`./heads.ts`), so this module fetches that
 * head's logs of the indexed contracts (`eth_getLogs`, the tab's own chain, in
 * the tab), decodes them as the indexer will (`createLogDecoder`,
 * `@etherfold/core`, over the same source) and runs the SAME processor over
 * them (`createOptimisticFold`, `@etherfold/processor-entities`), which writes
 * nothing and answers the rows the fold will write. The game maps those rows
 * onto its data (`apply`), and the store publishes that, the indexed read
 * replacing it as it catches up.
 *
 * WHAT IT READS UNDER ITSELF is the indexed state AS OF THE LAST READ the store
 * published (pinned by its block hash, through the same GraphQL executor the
 * follower reads with), not the indexer's tip: each read that lands is a
 * rebase (`reconcile` with the read's block, which drops what the read holds
 * and refolds the rest over it). So the overlay is always "the read shown, plus
 * the blocks above it", and a block is never counted twice: the rows it answers
 * are whole rows (the indexed row plus the blocks above it), laid over the read
 * in place of the read's own. The follower re-reads on each `applied`
 * state-moved notification, so this is the reconciliation the guide asks for
 * (etherfold `docs/guide/indexing-in-a-browser-app`, "Folding your own
 * receipts before the indexer does"), on the block the board is as of.
 *
 * Every head's logs, not only the receipts of the transactions this tab sent:
 * the world's seats, the revealer and the wallet all send through the world's
 * node, and a node outside the tab announces the blocks others mined too
 * (`with/embedded-chain`'s WebSocket node). A chain nobody announces (any
 * remote one) gets no overlay, which is right: there a reorg can move a
 * transaction to another block, which an overlay keyed on block numbers cannot
 * follow (the guide says so).
 *
 * Bounded: a head more than `maxAhead` blocks above the last read (an indexer
 * catching up a long world at boot) is not folded here; the indexer's read is
 * waited for instead. A pinned read the store refuses, or a handler that
 * throws, drops the overlay and the next head folds again from the read; the
 * store keeps the board it last published until a read reaches that block
 * (a board never steps back to an older block).
 *
 * A processor that lists (`state.list`) is answered by GraphQL in the
 * executor's order, with no `orderBy`: the reference game never lists, and a
 * game whose handlers depend on a listing's order or truncation should check
 * that it folds the same here (`onMismatch`).
 */
import {createLogDecoder} from '@etherfold/core';
import {
	createOptimisticFold,
	type EntityProcessor,
	type OptimisticMismatch,
	type OptimisticReads,
	type OptimisticRow,
} from '@etherfold/processor-entities';
import {
	fieldStorage,
	normalizeEntities,
	semanticTypeOf,
	type EntityId,
	type EntityIdPrefix,
	type NormalizedEntity,
} from '@etherfold/state-store';
import type {EIP1193Provider} from 'viem';
import {logs} from 'named-logs';
import {StateQueryError, type Execute, type StateRead} from './follower';

const logger = logs('indexer:optimistic');

/** How far above the last read a head may be and still be folded here, by default. */
export const DEFAULT_MAX_AHEAD = 256;

export type OptimisticOptions<Data> = {
	/** The processor the indexer runs (the game's worker entries' own). */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	processor: EntityProcessor<any, any>;
	/**
	 * The overlay's rows laid over the game's data: return a COPY of `data` in
	 * which each row (`row` undefined for a deleted one) replaces what the read
	 * had for it. Rows are whole rows as the fold will write them.
	 */
	apply: (data: Data, rows: readonly OptimisticRow[]) => Data;
	/** Rows the overlay predicted differently from the fold; logged when left out. */
	onMismatch?: (mismatches: readonly OptimisticMismatch[]) => void;
	/** How far above the last read a head is still folded here (`DEFAULT_MAX_AHEAD`). */
	maxAhead?: number;
};

export type OptimisticOverlay<Data> = {
	/** A read landed (through `execute`): the overlay rebases on its block. */
	rebase(read: StateRead<Data>, execute: Execute): void;
	/** `read` with the overlay laid over it, and the block that is then as of. */
	over(read: StateRead<Data>): {data: Data; block: number | undefined};
	/** A block's timestamp, when the overlay folded a log of it (seconds). */
	timestampOf(block: number): number | undefined;
	/** A new head on the chain: fetch its logs and fold them. */
	head(): void;
	/** Called each time what `over` answers changed. */
	onChange(listener: () => void): () => void;
	/** Forget everything (the store's last subscriber left); `head` and `rebase` start again. */
	clear(): void;
	/** Everything queued so far is done (a test's). */
	settled(): Promise<void>;
};

type Source = {
	readonly contracts: readonly {
		readonly abi: readonly unknown[];
		readonly address: `0x${string}`;
	}[];
};

type Log = Parameters<ReturnType<typeof createLogDecoder>>[0][number];

export function createOptimisticOverlay<Data>(params: {
	options: OptimisticOptions<Data>;
	/** The chain the indexer folds (the store's `provider`). */
	provider: EIP1193Provider;
	/** The indexer's source: same contracts, same ABI. */
	source: unknown;
}): OptimisticOverlay<Data> {
	const {options, provider} = params;
	const source = params.source as Source;
	const decode = createLogDecoder(source as never);
	const addresses = source.contracts.map((c) => c.address);
	const declarations = normalizeEntities(options.processor.entities);
	const maxAhead = options.maxAhead ?? DEFAULT_MAX_AHEAD;

	/**
	 * The indexed state the overlay reads under itself: the last read's block,
	 * through its executor; block -1 for a read before the first block (an
	 * indexer that has applied nothing yet: an empty state, read as such).
	 */
	let base: {execute: Execute; block: number; hash?: string} | undefined;
	/** The first block whose logs are not folded yet (0: from the base). */
	let nextFrom = 0;
	let rows: readonly OptimisticRow[] = [];
	let through: number | undefined;
	const timestamps = new Map<number, number>();
	const listeners = new Set<() => void>();
	// bumped by clear(): work queued before it lands nowhere
	let epoch = 0;
	// bumped by drop(): a fetch planned before it would leave a gap, and is redone
	let drops = 0;

	// the base is one block, so a row read under it does not change: each is
	// asked once per base (a handler reads a row the overlay already holds from
	// the overlay, but a refold after a rebase asks again)
	let cached = new Map<string, Promise<Record<string, unknown> | undefined>>();
	const reads: OptimisticReads = {
		getCurrent: (entity, id) => {
			const key = `${entity}:${JSON.stringify(Object.entries(id).sort())}`;
			let row = cached.get(key);
			if (!row) {
				row = select(entity, id, 1).then(([first]) => first);
				row.catch(() => cached.delete(key));
				cached.set(key, row);
			}
			return row;
		},
		listCurrent: async (entity, prefix, limit) => {
			const found = await select(entity, prefix, limit + 1);
			return {rows: found.slice(0, limit), truncated: found.length > limit};
		},
	};
	const fold = createOptimisticFold(options.processor, reads);

	/** Rows of one entity whose id columns equal `id` (a whole id or a prefix), as of the base. */
	async function select(
		entity: string,
		id: EntityId | EntityIdPrefix,
		first: number,
	): Promise<Record<string, unknown>[]> {
		const at = base;
		if (!at) throw new Error(`the optimistic overlay has no read to fold over`);
		const declaration = declarations.get(entity);
		if (!declaration) throw new Error(`no entity ${entity} is declared`);
		if (at.block < 0) return [];
		const where = Object.entries(id)
			.map(
				([column, value]) =>
					`${column}: {eq: ${JSON.stringify(String(value))}}`,
			)
			.join(', ');
		const columns = [...declaration.id, ...Object.keys(declaration.fields)];
		const answer = await at.execute({
			query: `query Optimistic($block: BlockAddress!) { rows: ${entity}(where: {${where}}, first: ${first}, block: $block) { ${columns.join(' ')} } }`,
			variables: {
				block: at.hash !== undefined ? {hash: at.hash} : {number: at.block},
			},
		});
		if (answer.errors && answer.errors.length > 0) {
			const error = answer.errors[0];
			const code =
				typeof error.extensions?.code === 'string'
					? error.extensions.code
					: undefined;
			throw new StateQueryError(
				`${code ? `${code}: ` : ''}${error.message}`,
				code,
			);
		}
		const found = (answer.data as {rows: Record<string, unknown>[]}).rows;
		return found.map((row) => fromGraphQL(declaration, row));
	}

	// fetches and rebases one after the other, each over the state the last left
	let queue: Promise<void> = Promise.resolve();
	function serially(work: () => Promise<void>): Promise<void> {
		const run = queue.then(work);
		queue = run.catch((error) => {
			logger.error(`the optimistic overlay was dropped`, error);
			drop();
		});
		return queue;
	}

	function publish() {
		const next = fold.touched();
		const nextThrough = fold.through;
		if (next.length === 0 && rows.length === 0 && nextThrough === through) {
			return;
		}
		rows = next;
		through = nextThrough;
		for (const listener of [...listeners]) listener();
	}

	/** Forget what is folded; the next head refetches from the base. */
	function drop() {
		drops++;
		fold.clear();
		nextFrom = 0;
		timestamps.clear();
		publish();
	}

	let fetching = false;
	let again = false;
	async function fetchAndFold(): Promise<void> {
		const started = epoch;
		// a rebase queued before this head lands first: fold over the read it brings
		await queue;
		const at = base;
		const dropped = drops;
		if (!at || started !== epoch) return;
		const tip = Number(
			await provider.request({method: 'eth_blockNumber'} as never),
		);
		const from = Math.max(nextFrom, at.block + 1, 0);
		if (tip < from || started !== epoch) return;
		if (tip - at.block > maxAhead) return; // the indexer is catching up: wait for it
		const found = (await provider.request({
			method: 'eth_getLogs',
			params: [
				{
					address: addresses,
					fromBlock: `0x${from.toString(16)}`,
					toBlock: `0x${tip.toString(16)}`,
				},
			],
		} as never)) as Log[];
		if (started !== epoch) return;
		const events = decode(found);
		await serially(async () => {
			if (started !== epoch) return;
			if (dropped !== drops) {
				// the overlay was dropped while the logs were fetched: they start at
				// the old `nextFrom`, so fetch again from the base instead
				again = true;
				return;
			}
			for (const event of events) {
				if (event.blockTimestamp !== undefined) {
					timestamps.set(event.blockNumber, event.blockTimestamp);
				}
			}
			await fold.fold(events as never);
			if (started !== epoch) {
				// cleared while the handlers ran: what they folded goes too
				fold.clear();
				return;
			}
			nextFrom = Math.max(nextFrom, tip + 1);
			publish();
		});
	}

	return {
		rebase(read, execute) {
			// before the first block the state is empty: a world just opened, its
			// indexer not woken yet, is shown from its own blocks too
			const block = read.block ?? -1;
			const hash = read.block === undefined ? undefined : read.blockHash;
			const started = epoch;
			void serially(async () => {
				if (started !== epoch) return;
				base = {execute, block, ...(hash !== undefined ? {hash} : {})};
				cached = new Map();
				const outcome = await fold.reconcile(block);
				for (const known of [...timestamps.keys()]) {
					if (known <= block) timestamps.delete(known);
				}
				if (outcome.settled && outcome.mismatches.length > 0) {
					if (options.onMismatch) options.onMismatch(outcome.mismatches);
					else
						logger.warn(
							`the optimistic board differed from the fold at block ${block}`,
							outcome.mismatches,
						);
				}
				publish();
			});
		},
		over(read) {
			// a read that holds every block folded here (it landed, its rebase has
			// not yet run) is shown alone: the rows are as of an older block
			if (
				rows.length === 0 ||
				through === undefined ||
				(read.block !== undefined && through <= read.block)
			) {
				return {data: read.data, block: read.block};
			}
			return {data: options.apply(read.data, rows), block: through};
		},
		timestampOf(block) {
			return timestamps.get(block);
		},
		head() {
			if (fetching) {
				again = true;
				return;
			}
			fetching = true;
			void (async () => {
				try {
					do {
						again = false;
						await fetchAndFold().catch((error) => {
							logger.error(`could not fold the new head's logs`, error);
						});
					} while (again);
				} finally {
					fetching = false;
				}
			})();
		},
		onChange(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		clear() {
			epoch++;
			base = undefined;
			cached = new Map();
			drop();
		},
		async settled() {
			while (fetching) await new Promise((resolve) => setTimeout(resolve, 1));
			await queue;
		},
	};
}

/** A row as GraphQL answers it, as the store's seam answers it (a `u256` a bigint, bytes bytes). */
function fromGraphQL(
	declaration: NormalizedEntity,
	row: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const column of declaration.id) out[column] = row[column];
	for (const [field, declared] of Object.entries(declaration.fields)) {
		const value = row[field];
		if (value === null || value === undefined) {
			out[field] = null;
		} else if (semanticTypeOf(declared)?.name === 'u256') {
			out[field] = BigInt(value as string);
		} else if (fieldStorage(declared) === 'blob') {
			out[field] = hexToBytes(value as string);
		} else {
			out[field] = value;
		}
	}
	return out;
}

function hexToBytes(hex: string): Uint8Array {
	const digits = hex.startsWith('0x') ? hex.slice(2) : hex;
	const bytes = new Uint8Array(digits.length / 2);
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
	}
	return bytes;
}

export type {OptimisticMismatch, OptimisticRow};
