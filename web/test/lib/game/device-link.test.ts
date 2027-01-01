import {describe, expect, it} from 'vitest';
import {get, writable} from 'svelte/store';
import type {Context} from '#lib/context/types.js';
import {
	owesReveal,
	revealOwedIn,
	tableQuery,
	type WithTurn,
} from '#lib/game/device-link.js';

const TABLE = '0x00000000000000000000000000000000000000AA';

describe('a private link', () => {
	it('opens the table it was copied at, and nothing more in the world', () => {
		expect(tableQuery(TABLE)?.()).toBe(`?game=${TABLE}`);
		expect(tableQuery(undefined)).toBe(undefined);
	});
});

describe('changing player', () => {
	it.each([
		[{step: 'Idle'}, false],
		[{step: 'Planning'}, false],
		[{step: 'Committing'}, true],
		[{step: 'Committed'}, true],
		[{step: 'Committed', revealScheduled: false}, true],
		[{step: 'Committed', revealScheduled: true}, false],
		[{step: 'Revealing'}, true],
		[{step: 'Error', during: 'reveal'}, true],
		[{step: 'Error', during: 'commit'}, false],
		[{step: 'Revealed'}, false],
		[{step: 'Missed'}, false],
	] as const)('waits for the reveal this page owes: %j, %s', (turn, owed) => {
		expect(owesReveal(turn)).toBe(owed);
	});

	it('reads the turn of an app built later, and of one that has none', () => {
		let app: WithTurn = {};
		const owed = revealOwedIn(() => app);
		const submission = writable<{step: 'Idle' | 'Committed'}>({step: 'Idle'});
		app = {game: {submission}};
		const seen: boolean[] = [];
		const stop = owed.subscribe((now) => seen.push(now));
		submission.set({step: 'Committed'});
		submission.set({step: 'Idle'});
		stop();
		expect(seen).toEqual([false, true, false]);
		expect(get(revealOwedIn(() => ({})))).toBe(false);
	});

	it('has the turn where this app’s context does', () => {
		// by its type: a context that keeps it elsewhere does not compile here
		const turnOf = (
			context: Context,
		): WithTurn & {game: {submission: unknown}} => context;
		expect(turnOf).toBeTypeOf('function');
	});
});
