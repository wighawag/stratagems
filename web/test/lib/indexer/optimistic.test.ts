// No `.svelte.` infix, so this runs in the `server` project: node, no DOM.
import {describe, expect, it} from 'vitest';
import {
	encodeAbiParameters,
	encodeEventTopics,
	parseAbi,
	type EIP1193Provider,
} from 'viem';
import {
	declareEntities,
	type EntityProcessor,
	type OptimisticRow,
} from '@etherfold/processor-entities';
import {createOptimisticOverlay} from '#lib/indexer/optimistic.js';
import type {Execute, StateRead} from '#lib/indexer/follower.js';

/**
 * THE OPTIMISTIC OVERLAY (`#lib/indexer/optimistic.js`) with its chain and its
 * indexed state faked: a provider answering `eth_blockNumber` and `eth_getLogs`
 * from blocks the test mines, and a GraphQL executor answering each row from a
 * table the test sets as of a block, recording the block each read is pinned
 * to. The whole of it over a real world and a real fold is
 * `test/lib/placement/indexer.test.ts`.
 */

const ADDRESS = '0x00000000000000000000000000000000000000aa';
const abi = parseAbi(['event Counted(uint256 id, uint256 by)']);
const entities = declareEntities([
	{
		name: 'counter',
		id: 'id',
		fields: {total: {storage: 'blob', type: 'u256'}},
	},
]);
const processor: EntityProcessor<typeof abi> = {
	entities,
	async onCounted(state, event) {
		const id = event.args.id.toString();
		const row = (await state.get('counter', {id})) as
			{total: bigint} | undefined;
		state.set('counter', {id}, {total: (row?.total ?? 0n) + event.args.by});
	},
};
const source = {chainId: '1', contracts: [{abi, address: ADDRESS}]};

type Data = {counters: Map<string, bigint>};
const apply = (data: Data, rows: readonly OptimisticRow[]): Data => {
	const counters = new Map(data.counters);
	for (const {id, row} of rows) {
		if (row) counters.set(id.id, row.total as bigint);
		else counters.delete(id.id);
	}
	return {counters};
};

const hex = (n: number) => `0x${n.toString(16)}`;
const hashOf = (block: number) => `0x${block.toString(16).padStart(64, '0')}`;

function fakeChain() {
	let head = 0;
	const logs: {block: number; id: bigint; by: bigint}[] = [];
	const requests: string[] = [];
	let held: Promise<void> | undefined;
	const provider = {
		request: async ({method, params}: {method: string; params?: unknown[]}) => {
			requests.push(method);
			if (method === 'eth_blockNumber') return hex(head);
			if (method === 'eth_getLogs') {
				if (held) await held;
				const filter = params![0] as {fromBlock: string; toBlock: string};
				const from = Number(filter.fromBlock);
				const to = Number(filter.toBlock);
				return logs
					.filter((log) => log.block >= from && log.block <= to)
					.map((log, index) => ({
						address: ADDRESS,
						topics: encodeEventTopics({abi, eventName: 'Counted'}),
						data: encodeAbiParameters(
							[{type: 'uint256'}, {type: 'uint256'}],
							[log.id, log.by],
						),
						blockNumber: hex(log.block),
						blockHash: hashOf(log.block),
						blockTimestamp: hex(1000 + log.block),
						transactionHash: `0x${(log.block * 1000 + index).toString(16).padStart(64, '0')}`,
						transactionIndex: '0x0',
						logIndex: hex(index),
						removed: false,
					}));
			}
			throw new Error(`unexpected ${method}`);
		},
	} as unknown as EIP1193Provider;
	return {
		provider,
		requests,
		/** A block with these counts. */
		mine(...counts: [id: bigint, by: bigint][]) {
			head++;
			for (const [id, by] of counts) logs.push({block: head, id, by});
			return head;
		},
		get head() {
			return head;
		},
		/** Hold every `eth_getLogs` until the returned release is called. */
		hold(): () => void {
			let release!: () => void;
			held = new Promise((resolve) => (release = resolve));
			return () => {
				held = undefined;
				release();
			};
		},
	};
}

/** The indexed state: the totals as of each block the test indexed, read by GraphQL. */
function fakeIndex() {
	const asOf = new Map<string, Map<string, bigint>>();
	const pinned: unknown[] = [];
	let refuse = false;
	const execute: Execute = async ({query, variables}) => {
		const block = variables?.block as {hash?: string; number?: number};
		pinned.push(block);
		if (refuse) {
			return {
				errors: [{message: 'gone', extensions: {code: 'block-not-retained'}}],
			};
		}
		const id = /id: \{eq: "([^"]*)"\}/.exec(query)![1];
		const total = asOf.get(block.hash ?? String(block.number))?.get(id);
		return {
			data: {rows: total === undefined ? [] : [{id, total: total.toString()}]},
		};
	};
	return {
		execute,
		pinned,
		refuse(on: boolean) {
			refuse = on;
		},
		/** The indexer folded through `block`, with these totals: the read the store then publishes. */
		at(block: number, totals: Record<string, bigint>): StateRead<Data> {
			const map = new Map(Object.entries(totals));
			asOf.set(hashOf(block), map);
			return {data: {counters: new Map(map)}, block, blockHash: hashOf(block)};
		},
	};
}

function setup(options: {maxAhead?: number} = {}) {
	const chain = fakeChain();
	const index = fakeIndex();
	const mismatches: unknown[] = [];
	let changes = 0;
	const overlay = createOptimisticOverlay<Data>({
		options: {
			processor,
			apply,
			onMismatch: (found) => mismatches.push(...found),
			...options,
		},
		provider: chain.provider,
		source,
	});
	overlay.onChange(() => changes++);
	return {
		chain,
		index,
		overlay,
		mismatches,
		get changes() {
			return changes;
		},
	};
}

describe('the optimistic overlay', () => {
	it('folds each new head over the last read, and settles on the read that holds it', async () => {
		const {chain, index, overlay, mismatches} = setup();
		const genesis = index.at(0, {});
		overlay.rebase(genesis, index.execute);
		await overlay.settled();

		chain.mine([1n, 5n]);
		overlay.head();
		await overlay.settled();
		expect(overlay.over(genesis)).toEqual({
			data: {counters: new Map([['1', 5n]])},
			block: 1,
		});
		expect(overlay.timestampOf(1)).toBe(1001);

		chain.mine([1n, 2n], [2n, 7n]);
		overlay.head();
		await overlay.settled();
		expect(overlay.over(genesis).data.counters).toEqual(
			new Map([
				['1', 7n],
				['2', 7n],
			]),
		);
		expect(overlay.over(genesis).block).toBe(2);
		// every read it made was of the read's own block, never the indexer's tip
		expect(
			index.pinned.every((at) => (at as {hash: string}).hash === hashOf(0)),
		).toBe(true);

		// the indexer folds block 1: the overlay keeps block 2's counts over it, not block 1's twice
		const one = index.at(1, {'1': 5n});
		overlay.rebase(one, index.execute);
		await overlay.settled();
		expect(overlay.over(one)).toEqual({
			data: {
				counters: new Map([
					['1', 7n],
					['2', 7n],
				]),
			},
			block: 2,
		});

		// and block 2: nothing is left above the read, and it predicted the fold exactly
		const two = index.at(2, {'1': 7n, '2': 7n});
		overlay.rebase(two, index.execute);
		await overlay.settled();
		expect(overlay.over(two)).toEqual({data: two.data, block: 2});
		expect(mismatches).toEqual([]);
	});

	it('folds from the first block over a read before any (an indexer that has applied nothing)', async () => {
		const {chain, index, overlay} = setup();
		chain.mine([1n, 5n]);
		const empty: StateRead<Data> = {data: {counters: new Map()}};
		overlay.rebase(empty, index.execute);
		overlay.head();
		await overlay.settled();
		expect(overlay.over(empty)).toEqual({
			data: {counters: new Map([['1', 5n]])},
			block: 1,
		});
		// nothing was asked of the index: there is nothing in it yet
		expect(index.pinned).toEqual([]);
	});

	it('shows a read that holds every block it folded alone, before its rebase has run', async () => {
		const {chain, index, overlay} = setup();
		overlay.rebase(index.at(0, {}), index.execute);
		chain.mine([1n, 5n]);
		overlay.head();
		await overlay.settled();
		// the indexer folded block 1 and something else moved the counter at block 2
		const later = index.at(2, {'1': 9n});
		expect(overlay.over(later)).toEqual({data: later.data, block: 2});
	});

	it('fetches again from the read when it was dropped while a head was fetched', async () => {
		const {chain, index, overlay} = setup();
		const genesis = index.at(0, {});
		overlay.rebase(genesis, index.execute);
		chain.mine([1n, 5n]);
		overlay.head();
		await overlay.settled();

		chain.mine([1n, 1n]);
		const release = chain.hold();
		overlay.head(); // fetching from block 2, held
		await new Promise((resolve) => setTimeout(resolve, 5));
		// a read lands whose base is refused: the overlay is dropped meanwhile
		index.refuse(true);
		overlay.rebase(index.at(0, {}), index.execute);
		await new Promise((resolve) => setTimeout(resolve, 5));
		index.refuse(false);
		release();
		await overlay.settled();
		// block 1 is not lost with the drop: the head is fetched again from the read
		expect(overlay.over(genesis).data.counters).toEqual(new Map([['1', 6n]]));
	});

	it('says so when the fold differs from what it predicted', async () => {
		const {chain, index, overlay, mismatches} = setup();
		overlay.rebase(index.at(0, {}), index.execute);
		chain.mine([1n, 5n]);
		overlay.head();
		await overlay.settled();
		// something else moved the counter too
		const read = index.at(1, {'1': 6n});
		overlay.rebase(read, index.execute);
		await overlay.settled();
		expect(mismatches).toHaveLength(1);
		// the indexed answer is what is shown
		expect(overlay.over(read)).toEqual({data: read.data, block: 1});
	});

	it('folds nothing before the first read, nor a head too far above the last one', async () => {
		const {chain, index, overlay} = setup({maxAhead: 3});
		chain.mine([1n, 1n]);
		overlay.head();
		await overlay.settled();
		expect(chain.requests).toEqual([]);

		const genesis = index.at(0, {});
		overlay.rebase(genesis, index.execute);
		for (let i = 0; i < 4; i++) chain.mine([1n, 1n]);
		overlay.head();
		await overlay.settled();
		// 5 blocks above the read: the indexer is catching up, and is waited for
		expect(overlay.over(genesis)).toEqual({data: genesis.data, block: 0});
		expect(chain.requests).toEqual(['eth_blockNumber']);

		// once it is close again, everything above it is folded, not only the newest
		const three = index.at(3, {'1': 3n});
		overlay.rebase(three, index.execute);
		await overlay.settled();
		overlay.head();
		await overlay.settled();
		expect(overlay.over(three)).toEqual({
			data: {counters: new Map([['1', 5n]])},
			block: 5,
		});
	});

	it('drops itself when the read under it is refused, and starts again on the next read', async () => {
		const {chain, index, overlay} = setup();
		const genesis = index.at(0, {});
		overlay.rebase(genesis, index.execute);
		index.refuse(true);
		chain.mine([1n, 5n]);
		overlay.head();
		await overlay.settled();
		expect(overlay.over(genesis)).toEqual({data: genesis.data, block: 0});

		index.refuse(false);
		const again = index.at(0, {});
		overlay.rebase(again, index.execute);
		await overlay.settled();
		chain.mine([1n, 1n]);
		overlay.head();
		await overlay.settled();
		// block 1 is folded again with block 2, not lost with the dropped overlay
		expect(overlay.over(again).data.counters).toEqual(new Map([['1', 6n]]));
	});

	it('forgets everything on clear, and folds nothing until the next read', async () => {
		const {chain, index, overlay} = setup();
		const genesis = index.at(0, {});
		overlay.rebase(genesis, index.execute);
		chain.mine([1n, 5n]);
		overlay.head();
		await overlay.settled();
		overlay.clear();
		expect(overlay.over(genesis)).toEqual({data: genesis.data, block: 0});
		const before = chain.requests.length;
		chain.mine([1n, 1n]);
		overlay.head();
		await overlay.settled();
		expect(chain.requests.length).toBe(before);
	});
});
