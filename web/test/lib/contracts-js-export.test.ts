// The contracts package exports everything a game builds under contracts/js/ by
// sub-path ("./js/*" in contracts/package.json), so a game keeps its own
// TypeScript beside its contracts (rules, an indexer's processor, helpers) and
// imports it from here and from Node with no edit to the package's manifest,
// nested folders included (`.../js/rules/index.js`). This pins that entry,
// through files the template itself has: `pnpm check` type-checks the imports
// (their types come from the .d.ts beside each built file), and this test runs
// them through the bundler's resolution.
import {describe, expect, it} from 'vitest';
import {calculateVisibleZones} from 'template-commit-reveal-contracts/js/index.js';
import {
	bigIntIDToXY,
	xyToBigIntID,
	type Position,
} from 'template-commit-reveal-contracts/js/positions.js';

describe('the contracts package exports contracts/js/* by sub-path', () => {
	it('resolves a module and its types', () => {
		const id: bigint = xyToBigIntID(3, -4);
		const position: Position = bigIntIDToXY(id);
		expect(position).toEqual({x: 3, y: -4});
	});

	it('resolves js/index.js, the file "." also names', () => {
		const zones: bigint[] = calculateVisibleZones({
			x: 0,
			y: 0,
			width: 1,
			height: 1,
		});
		expect(zones.length).toBeGreaterThan(0);
	});
});
