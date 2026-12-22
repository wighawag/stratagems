import {playSurface} from '#lib/play-chrome.js';

/**
 * THE GAME'S PAGE DECLARES THE CHROME ITS GAME DECLARES, and nothing when the
 * game declares none (`PLAY_CHROME` of `#app-specific`, read in
 * `#lib/play-chrome.js`), so the app's chrome stays. A load, for the reason
 * `routes/offline/+page.ts` gives: page data prerenders, so the chrome is
 * right in the first paint.
 */
export const load = () => playSurface();
