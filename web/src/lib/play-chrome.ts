import type {SurfaceChrome} from '#lib/ui/chrome.js';
import * as app from '#app-specific';

/**
 * THE CHROME OF THE GAME'S PAGE, `/play/`, as the game declares it.
 *
 * The route is the framework's and byte-identical in every game, so a game
 * that wants its page framed otherwise than by the app's chrome cannot say so
 * in a `+page.ts` of its own. It says so by exporting `PLAY_CHROME` (a
 * `SurfaceChrome` of `#lib/ui/chrome.js`, for instance `NO_CHROME` for a game
 * whose screen is its own frame) from its `#app-specific` module, which this
 * reads off the module as `#lib/offline-lobby.js` reads a game's `lobby`: a
 * game that declares nothing keeps the app's chrome, and this file stays one
 * git object in every game. Asked with `in` first because a module mock
 * (vitest's) throws on reading an export it was not given.
 *
 * WHETHER THE CHROME'S CLAIMS STAY TRUE is still the test that decides
 * (`#lib/ui/chrome.js`): a game that drops them takes on what they gave the
 * player, the way back home and the account first.
 *
 * AND WHAT THEY GAVE THE SUITES. The connected suites find the account on
 * the app's navbar (`e2e/fixtures/test.ts`: the `wallet-status` element with
 * its `data-connected`, and the "Connect" button `connectPageAs` presses on
 * `/play`), so a game whose page draws no app navbar carries those handles in
 * its own furniture, or those suites cannot connect on its page.
 */
export const PLAY_CHROME: SurfaceChrome | undefined =
	'PLAY_CHROME' in app
		? (app as unknown as {PLAY_CHROME?: SurfaceChrome}).PLAY_CHROME
		: undefined;

/** The page data `/play/` loads: the game's chrome, or nothing (the app's). */
export function playSurface(): {surfaceChrome?: SurfaceChrome} {
	return PLAY_CHROME ? {surfaceChrome: PLAY_CHROME} : {};
}
