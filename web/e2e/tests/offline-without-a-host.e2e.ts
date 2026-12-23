import {serveBuild} from '../build-host';
import {
	test,
	expect,
	describe,
	expectTheOfflineWorldUp,
} from '../fixtures/test';

/**
 * THE OFFLINE WORLD WITH THE HOST GONE, after one visit to the home page: the
 * service worker, once installed, holds everything the world is made of,
 * though nothing has opened it before. The world is a chain in a web worker,
 * which is in no list of SvelteKit's and was missing from the worker's: the
 * page opened, and the table never started.
 *
 * THE HOST IS STOPPED (`../build-host.ts` says why, rather than `setOffline`).
 *
 * ANY GAME'S, as `offline-continue.e2e.ts` is: the lobby as it opens, whatever
 * it offers, and the world up. It plays no turn, which is each game's own.
 */
describe('The offline world with the host gone', () => {
	test('one visit to the home page is enough to start it', async ({page}) => {
		test.setTimeout(3 * 60_000);
		const host = await serveBuild();
		try {
			await page.goto(host.url);
			await expect
				.poll(
					() =>
						page.evaluate(async () => {
							const registration =
								await navigator.serviceWorker.getRegistration();
							return registration?.active?.state;
						}),
					{message: 'the worker should install', timeout: 60_000},
				)
				.toBe('activated');
			await host.stop();

			await page.goto(`${host.url}offline/`);
			await expect(page.getByTestId('sit-down')).toBeVisible({timeout: 60_000});
			await page.getByTestId('sit-down').click();
			await expectTheOfflineWorldUp(page);
		} finally {
			await host.stop();
		}
	});
});
