/**
 * THE GAS BUDGET ON A CHAIN THAT HAS TAKEN THE GLAMSTERDAM UPGRADE: the cases of
 * `Stratagems.gas.test.ts`, run again on a chain with its rules and held to the
 * second pair of figures (`deploy/.config/gas.ts`).
 */
import {afterAll, vi} from 'vitest';

// before the import below, whose connection reads it as it is made
vi.hoisted(() => {
	process.env['TEST_HARDFORK'] = 'amsterdam';
});
afterAll(() => {
	delete process.env['TEST_HARDFORK'];
});

import './Stratagems.gas.test.js';
