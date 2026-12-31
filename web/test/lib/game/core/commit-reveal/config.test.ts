import {describe, expect, it} from 'vitest';
import {
	bondForWholeChunks,
	gasLimit,
	resolveCommitRevealConfig,
	signerStipend,
} from '#lib/game/core/commit-reveal/config.js';

/**
 * The base's half of a game's config, read off `linkedData` with no game in
 * it: no placement cost, no sale. A second game declares these keys and
 * nothing of the reference game's.
 */
const declared = {
	startTime: '0',
	commitPhaseDuration: '30',
	revealPhaseDuration: '10',
	cyclePolicy: '0',
	actionsPerReveal: '32',
	expectedActionsPerTurn: '8',
	commitGas: '150000',
	revealGas: '600000',
	tokens: '0x0000000000000000000000000000000000000002',
};

describe("the base's config", () => {
	it('reads what every game on the base declares, and nothing of a game', () => {
		const config = resolveCommitRevealConfig(declared);
		expect(config.actionsPerReveal).toBe(32);
		expect(config.expectedActionsPerTurn).toBe(8);
		expect(config.gas).toMatchObject({commit: 150000n, reveal: 600000n});
		expect(config.tokenAddress).toBe(declared.tokens);
		expect(config.cycle.revealPhaseDuration).toBe(10);
	});

	it('refuses a deployment that does not declare its gas', () => {
		const {revealGas: _omitted, ...withoutRevealGas} = declared;
		void _omitted;
		expect(() =>
			resolveCommitRevealConfig(withoutRevealGas as never),
		).toThrow();
	});

	it('sizes the stipend in expected turns, and gives none without a price', () => {
		const config = resolveCommitRevealConfig(declared);
		// One commit and one reveal per expected turn (8 actions fit one chunk
		// of 32), a hundred turns, at a price of 1 wei.
		expect(signerStipend(config, 1n)).toBe((150000n + 600000n) * 100n);
		expect(signerStipend(config, 0n)).toBe(0n);
	});
});

describe('the limit a transaction is sent with', () => {
	const after = {
		...declared,
		commitGasAfterGlamsterdam: '690000',
		revealGasAfterGlamsterdam: '2700000',
	};
	const UPGRADE = 1_000;
	const rules = {repriced: (at = 0) => at >= UPGRADE};

	it('is the one that holds when it lands', () => {
		const {gas} = resolveCommitRevealConfig(after);
		expect(gasLimit(gas, 'commit', rules, 900)).toBe(150000n);
		expect(gasLimit(gas, 'commit', rules, 1_000)).toBe(690000n);
		expect(gasLimit(gas, 'reveal', rules, 900, 999)).toBe(600000n);
		expect(gasLimit(gas, 'reveal', rules, 1_001, 1_011)).toBe(2700000n);
	});

	it('is the dearer one when the prices change on the way', () => {
		const {gas} = resolveCommitRevealConfig(after);
		expect(gasLimit(gas, 'reveal', rules, 995, 1_005)).toBe(2700000n);
	});

	it('asks for no more, on the way, than the old rules admit', () => {
		const {gas} = resolveCommitRevealConfig({
			...after,
			revealGasAfterGlamsterdam: '18600000',
		});
		expect(gasLimit(gas, 'reveal', rules, 995, 1_005)).toBe(16_777_216n);
		expect(gasLimit(gas, 'reveal', rules, 1_000)).toBe(18_600_000n);
	});

	it('is the only one of a deployment that declares one', () => {
		const {gas} = resolveCommitRevealConfig(declared);
		expect(gasLimit(gas, 'reveal', rules, 995, 1_005)).toBe(600000n);
		expect(gasLimit(gas, 'reveal', rules, 2_000)).toBe(600000n);
		expect(gasLimit({commit: 1n, reveal: 2n}, 'commit', rules, 2_000)).toBe(1n);
	});

	it('sizes the stipend at the prices of now', () => {
		const config = resolveCommitRevealConfig(after);
		const then = (repriced: boolean) =>
			signerStipend(config, 1n, {repriced: () => repriced});
		expect(then(false)).toBe((150000n + 600000n) * 100n);
		expect(then(true)).toBe((690000n + 2700000n) * 100n);
	});
});

describe('a whole-chunk bond, for a game with its own cost per action', () => {
	// A cost that is not a multiple of anything the reference game uses.
	const costOf = (count: number) => 7n * BigInt(count);

	it('rounds the cost up to whole chunks', () => {
		expect(bondForWholeChunks({costOf, actionsPerReveal: 4, count: 5})).toBe(
			costOf(8),
		);
	});

	it('caps at the reserve, and never below the cost', () => {
		expect(
			bondForWholeChunks({costOf, actionsPerReveal: 4, count: 5, reserve: 50n}),
		).toBe(50n);
		expect(
			bondForWholeChunks({costOf, actionsPerReveal: 4, count: 5, reserve: 20n}),
		).toBe(costOf(5));
	});

	it('bonds nothing for an empty turn', () => {
		expect(bondForWholeChunks({costOf, actionsPerReveal: 4, count: 0})).toBe(
			0n,
		);
	});
});
