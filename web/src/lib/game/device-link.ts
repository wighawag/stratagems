import {readable, type Readable} from 'svelte/store';
import type {SubmissionState} from './core/submission.js';

/**
 * WHAT CHANGING PLAYER, OR DEVICE, MEANS IN A COMMIT-REVEAL GAME: what "continue
 * on another device" (`#lib/context/device-link.js`) does here where the game's
 * own `DEVICE_LINK` says nothing.
 */

/** The private link opens the table it was copied at, and not the world. */
export function tableQuery(
	table: `0x${string}` | undefined,
): (() => string) | undefined {
	return table && (() => `?game=${table}`);
}

/** What is read of a `SubmissionState`. */
type Turn = {
	step: SubmissionState<unknown>['step'];
	revealScheduled?: boolean;
	during?: 'commit' | 'reveal';
};

/** Where a game's half of the context has it. */
export type WithTurn = {game?: {submission?: Readable<Turn>}};

/**
 * Whether this page has a turn it must still reveal: one sent, or being sent,
 * that no scheduler holds. Another player's page would not reveal it.
 */
export function owesReveal(turn: Turn): boolean {
	switch (turn.step) {
		case 'Committing':
		case 'Revealing':
			return true;
		case 'Committed':
			return !turn.revealScheduled;
		case 'Error':
			return turn.during === 'reveal';
		default:
			return false;
	}
}

/**
 * The same, of the turn an app has in its context as `game.submission`, as the
 * reference game does; never, for one that has none there. Read when it is
 * asked, since the app's half is built after what asks.
 */
export function revealOwedIn(app: () => WithTurn): Readable<boolean> {
	return readable(false, (set) =>
		app().game?.submission?.subscribe((turn) => set(owesReveal(turn))),
	);
}
