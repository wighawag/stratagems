import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {get} from 'svelte/store';
import {createPublicClient, custom} from 'viem';
import {
	createChainClock,
	keepChainClock,
} from '#lib/core/connection/chain-clock.js';
import {atPresentTime} from '#lib/core/connection/present-time.js';
import {createChainTime} from '#lib/game/core/chain-time.js';

const NOW = 1_900_000_000;
const hex = (value: number) => `0x${value.toString(16)}`;

/** A chain of blocks, by when each was made, and a client of it. */
function chain(options: {onDemand: boolean; blocks: number[]}) {
	const {blocks} = options;
	const asked: unknown[] = [];
	const provider = {
		request: async ({method, params}: {method: string; params?: unknown}) => {
			if (method !== 'eth_getBlockByNumber') throw new Error(method);
			const [tag] = params as [string];
			asked.push(tag);
			const number = tag === 'latest' ? blocks.length - 1 : Number(tag);
			return {
				number: hex(number),
				timestamp: hex(blocks[number]),
				transactions: [],
			};
		},
	};
	const clock = createChainClock({
		properties: {blocksOnDemand: options.onDemand, averageBlockTimeMs: 1000},
	});
	const publicClient = createPublicClient({
		transport: custom(atPresentTime(provider, clock)),
	});
	keepChainClock(publicClient, clock);
	return {blocks, asked, publicClient};
}

describe('chain time', () => {
	beforeEach(() => {
		vi.stubGlobal('window', globalThis);
		vi.useFakeTimers();
		vi.setSystemTime(NOW * 1000);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("starts from the last block's time, and measures the block time, on an ordinary chain", async () => {
		const {publicClient} = chain({
			onDemand: false,
			blocks: [NOW - 34, NOW - 22, NOW - 10],
		});
		const time = createChainTime({publicClient});
		const stop = time.subscribe(() => {});
		await vi.advanceTimersByTimeAsync(0);
		expect(time.now()).toBeCloseTo(NOW - 10, 1);
		expect(get(time).lastSync).toMatchObject({
			blockNumber: 2,
			averageBlockTime: 12,
		});
		expect(time.timesSetBack).toBeUndefined();
		stop();
	});

	describe('where blocks are made only on demand', () => {
		it('is the time it is, however old the last block, with the declared block time', async () => {
			const {publicClient, asked} = chain({
				onDemand: true,
				blocks: [NOW - 890, NOW - 590, NOW - 290],
			});
			const time = createChainTime({publicClient});
			expect(time.now()).toBe(NOW);
			const stop = time.subscribe(() => {});
			await vi.advanceTimersByTimeAsync(3000);
			expect(time.now()).toBe(NOW + 3);
			expect(get(time)).toMatchObject({
				value: NOW + 3,
				lastSync: {blockNumber: 2, averageBlockTime: 1},
			});
			expect(new Set(asked)).toEqual(new Set(['latest']));
			stop();
		});

		it('looks once per block time until a block arrives, and no longer', async () => {
			const {publicClient, asked, blocks} = chain({
				onDemand: true,
				blocks: [NOW - 290],
			});
			const time = createChainTime({publicClient});
			const stop = time.subscribe(() => {});
			await vi.advanceTimersByTimeAsync(5500);
			expect(asked).toHaveLength(6);
			blocks.push(NOW + 5);
			await vi.advanceTimersByTimeAsync(20_000);
			expect(asked).toHaveLength(7);
			expect(get(time).lastSync?.blockNumber).toBe(1);
			stop();
		});

		it('sets a fast device back when a block arrives', async () => {
			vi.setSystemTime((NOW + 600) * 1000);
			const {publicClient, blocks} = chain({
				onDemand: true,
				blocks: [NOW - 290],
			});
			const time = createChainTime({publicClient});
			const stop = time.subscribe(() => {});
			await vi.advanceTimersByTimeAsync(500);
			expect(time.now()).toBe(NOW + 600.5);
			blocks.push(NOW);
			await vi.advanceTimersByTimeAsync(500);
			expect(time.now()).toBeGreaterThanOrEqual(NOW);
			expect(time.now()).toBeLessThanOrEqual(NOW + 2);
			expect(time.timesSetBack?.()).toBe(1);
			stop();
		});

		it('stops looking when nobody listens', async () => {
			const {publicClient, asked} = chain({
				onDemand: true,
				blocks: [NOW - 290],
			});
			const stop = createChainTime({publicClient}).subscribe(() => {});
			await vi.advanceTimersByTimeAsync(0);
			stop();
			await vi.advanceTimersByTimeAsync(10_000);
			expect(asked).toHaveLength(1);
		});
	});
});
