import {describe, it, expect, vi, beforeEach} from 'vitest';
import {NO_CHROME} from '#lib/ui/chrome.js';

/**
 * A GAME DECLARES THE CHROME OF ITS GAME SURFACES, `/play/` and `/offline/`,
 * whose routes are the framework's: `PLAY_CHROME` of its `#app-specific`
 * (`#lib/play-chrome.js`) and `OFFLINE_CHROME` of its `#app-specific/offline`
 * (`#lib/offline-chrome.js`). Declaring nothing is today's chrome, the case
 * that protects every game not adopting it. The choosing and the rendering
 * of a declaration are jolly-roger's (`test/lib/ui/surface-chrome.test.ts`).
 */
vi.mock('#app-specific', () => ({}));
vi.mock('#app-specific/offline', () => ({}));

// Each case imports the chrome afresh, the offline world's bars and all they import
// with it: a second alone, and more than vitest's five on a machine running other suites.
vi.setConfig({testTimeout: 30_000});

beforeEach(() => {
	vi.resetModules();
});

describe('the chrome of the game\u2019s page', () => {
	it('is the app\u2019s when the game declares none: no page data', async () => {
		const {playSurface} = await import('#lib/play-chrome.js');
		expect(playSurface()).toEqual({});
	});

	it('is what the game declares', async () => {
		vi.doMock('#app-specific', () => ({PLAY_CHROME: NO_CHROME}));
		const {playSurface} = await import('#lib/play-chrome.js');
		expect(playSurface()).toEqual({surfaceChrome: NO_CHROME});
		vi.doMock('#app-specific', () => ({}));
	});
});

describe('the chrome of the offline world\u2019s page', () => {
	it('is the world\u2019s when the game declares none', async () => {
		const {OFFLINE_SURFACE_CHROME, OFFLINE_WORLD_CHROME} =
			await import('#lib/offline-chrome.js');
		expect(OFFLINE_SURFACE_CHROME).toBe(OFFLINE_WORLD_CHROME);
	});

	it('is what the game\u2019s world declares', async () => {
		vi.doMock('#app-specific/offline', () => ({OFFLINE_CHROME: NO_CHROME}));
		const {OFFLINE_SURFACE_CHROME} = await import('#lib/offline-chrome.js');
		expect(OFFLINE_SURFACE_CHROME).toBe(NO_CHROME);
		vi.doMock('#app-specific/offline', () => ({}));
	});
});
