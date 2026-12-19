import {describe, it, expect} from 'vitest';
import {stakeNeeded} from '#lib/placement/context.js';

/**
 * The reference game's stake step, which its context puts between the
 * framework's two ends of the setup gate (`test/lib/context/setup-gate.test.ts`
 * pins the gate itself).
 */
describe("the reference game's stake step", () => {
	it('asks for a stake once the reserve is read and empty', () => {
		expect(stakeNeeded({step: 'Loaded', amount: 0n})).toEqual({step: 'stake'});
	});

	it('asks nothing while the reserve is still being read', () => {
		// Treating Unloaded as empty would put the gate over a staked player's
		// board on every load until the read lands.
		expect(stakeNeeded({step: 'Unloaded'})).toBeUndefined();
	});

	it('asks nothing of a funded reserve', () => {
		expect(stakeNeeded({step: 'Loaded', amount: 100n})).toBeUndefined();
	});
});
