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
 * A game whose world offers no table skips it, as it does `offline-table.e2e.ts`.
 */
describe('The offline world with the host gone', () => {
	test('one visit to the home page is enough to start a table and play', async ({
		page,
	}) => {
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
			await expect(page.getByText('How many at the table?')).toBeVisible({
				timeout: 60_000,
			});
			test.skip(
				(await page.getByTestId('mode-table').count()) === 0,
				"this game's offline world offers no table",
			);
			await page.getByTestId('mode-table').click();
			await page.getByTestId('seats-3').click();
			await page.getByTestId('sit-down').click();
			await expectTheOfflineWorldUp(page);

			// and it plays: a cell planned, committed, and revealed by the world
			const canvas = page.locator('canvas');
			await expect(canvas).toBeVisible({timeout: 30_000});
			const box = (await canvas.boundingBox())!;
			await page.mouse.click(
				box.x + box.width / 2 + 40,
				box.y + box.height / 2 + 30,
			);
			await page.getByRole('button', {name: /commit now/i}).click();
			await expect(
				page.getByText('Revealed. Your placements are on the board.'),
			).toBeVisible({timeout: 60_000});
		} finally {
			await host.stop();
		}
	});
});
