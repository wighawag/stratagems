import type {Page} from '@playwright/test';
import {test, expect, describe, connectPageAs} from '../fixtures/test';
import {
	authoriseToPlay,
	planOnCanvas,
	stake,
	submissionStep,
} from '../fixtures/game';
import {lagTheNodeOf} from '../fixtures/lagging-node';

/**
 * A TABLE, end to end, in two browsers: a game for a fixed set of players at
 * an address of its own, created from the lobby to play three cycles, joined by
 * its link, started by its creator, played, a vanished member forfeited, and
 * played to its end.
 *
 * TWO BROWSERS BECAUSE THAT IS WHAT A TABLE IS. Every rule here is about the
 * OTHER player: the early advance waits for everyone, the clock is what moves a
 * table on when somebody stops, and the forfeit is the creator's answer to a
 * member who went quiet. One browser cannot be absent.
 *
 * The contracts suite (`contracts/test/js/Lobby.test.ts`) proves the rules;
 * this proves the client composes a context on a table's address and drives
 * them: the stake through the sale's `purchaseAt`, the delegation at the table
 * (the table is its own registry), the creator's two transactions, and the
 * eager advance.
 */

/** The table's cycle, read off the chain through the page's own client. */
async function cycleOf(page: Page): Promise<{
	cycleNumber: number;
	commiting: boolean;
	phaseStart: number;
	phaseEnd: number;
}> {
	return page.evaluate(async () => {
		const context = (globalThis as unknown as {context: any}).context;
		const game = context.deployments.get().contracts.Game;
		const cycle = await context.publicClient.readContract({
			address: game.address,
			abi: game.abi,
			functionName: 'getCycle',
		});
		return {
			cycleNumber: Number(cycle.cycleNumber),
			commiting: cycle.commiting,
			phaseStart: Number(cycle.phaseStart),
			phaseEnd: Number(cycle.phaseEnd),
		};
	});
}

/** The chain's last block, as the page's own client reads it. */
async function headOf(page: Page): Promise<number> {
	await page.waitForFunction(
		() => (globalThis as unknown as {context?: unknown}).context !== undefined,
	);
	return page.evaluate(async () => {
		const context = (globalThis as unknown as {context: any}).context;
		return Number(await context.publicClient.getBlockNumber());
	});
}

/** The table's roster as the page's table store last read it. */
async function rosterOf(
	page: Page,
): Promise<{members: number; started: boolean} | undefined> {
	return page.evaluate(() => {
		const context = (globalThis as unknown as {context: any}).context;
		let value: any;
		const stop = context.game.table.subscribe((v: unknown) => (value = v));
		stop();
		return value.step === 'Loaded'
			? {
					members: value.roster.members.length,
					started: value.roster.started,
				}
			: undefined;
	});
}

/**
 * Wait until the board takes a turn: the stake has been READ back, not only
 * sent. The roster and the reserve are two reads on two clocks, so a member
 * the table already shows as seated can still be behind the setup gate.
 */
async function readyToPlay(page: Page): Promise<void> {
	await expect
		.poll(() => canPlay(page), {
			message: 'the board should take a turn',
			timeout: 60_000,
		})
		.toBe(true);
}

/** Whether the board takes a turn right now. */
async function canPlay(page: Page): Promise<boolean> {
	return page.evaluate(() => {
		const context = (globalThis as unknown as {context: any}).context;
		let value = false;
		const stop = context.game.readyToPlay.subscribe(
			(v: boolean) => (value = v),
		);
		stop();
		return value;
	});
}

async function commitNow(page: Page): Promise<void> {
	const commit = page.getByRole('button', {name: /commit now/i});
	if (await commit.isEnabled().catch(() => false)) {
		await commit.click().catch(() => {});
	}
	await expect
		.poll(async () => (await submissionStep(page)).step, {
			message: 'the commitment should reach the chain',
			timeout: 90_000,
		})
		// OR PAST IT: the last member to commit closes the phase, and its page may
		// have revealed before the next look. The plan was `Planning` when this was
		// called (`planOnCanvas`), so any of these is this commitment's.
		.toMatch(/^(Committed|Revealing|Revealed)$/);
}

/**
 * The advances this page sent and has not seen the end of. What a failed one
 * would say, it says once this is none.
 */
async function advancesPending(page: Page): Promise<number> {
	return page.evaluate(() => {
		const context = (globalThis as unknown as {context: any}).context;
		const operations: any[] = Object.values(
			context.accountData.read()?.operations ?? {},
		);
		return operations.filter(
			({metadata, state}) =>
				metadata.functionName === 'advanceCycle' &&
				(state === undefined ||
					['InMemPool', 'NotFound'].includes(state.inclusion)),
		).length;
	});
}

/**
 * NO PAGE IS TOLD IT FAILED because another closed the phase: the error toast
 * would stay until it is closed, over whatever is under it.
 */
async function noErrorToast(page: Page): Promise<void> {
	await expect
		.poll(() => advancesPending(page), {
			message: 'every advance this page sent should be settled',
			timeout: 60_000,
		})
		.toBe(0);
	await expect(
		page.locator('[data-sonner-toast][data-type="error"]'),
	).toHaveCount(0);
}

describe('A table for a fixed set of players', () => {
	// The creator's account, a claim `test/e2e-account-claims.test.ts` checks:
	// nine, because `with/fuzd` claims seven and eight for its own two suites
	// and every node has to agree. The guest's is NOT a claim: it connects in a
	// browser context of its own, whose burner generates a fresh mnemonic, so
	// its first account is nobody else's.
	test.use({walletAccountIndex: 9});

	/**
	 * CREATED ON A NODE THAT LAGS, as one of a public RPC's many may: for some
	 * seconds it has never heard of the transaction it was sent. The table opens
	 * all the same, after a reload too: the lobby finds it in its list
	 * (`#lib/game/lobby/created-table.js`).
	 */
	for (const reloaded of [false, true]) {
		test(`opens for its creator once a lagging node has it${reloaded ? ', the page reloaded meanwhile' : ''}`, async ({
			connectedPage: page,
		}) => {
			test.setTimeout(180_000);
			const lag = 9_000;
			let sentAt = Infinity;
			let sent: () => void = () => {};
			const isSent = new Promise<void>((resolve) => (sent = resolve));
			await page.goto('/lobby/');
			await expect(page.getByTestId('table-create')).toBeVisible();
			await page.route('**/*', async (route) => {
				let body: unknown;
				try {
					body = route.request().postDataJSON();
				} catch {
					return route.fallback();
				}
				const calls = (Array.isArray(body) ? body : [body]) as {
					id: number;
					method?: string;
				}[];
				if (calls.some((call) => call?.method === 'eth_sendRawTransaction')) {
					const response = await route.fetch();
					sentAt = Date.now();
					await route.fulfill({response});
					return sent();
				}
				const unheardOf =
					Date.now() - sentAt < lag &&
					calls.every((call) =>
						/^eth_getTransaction(ByHash|Receipt)$/.test(call?.method ?? ''),
					);
				if (!unheardOf) return route.fallback();
				const answers = calls.map(({id}) => ({
					jsonrpc: '2.0',
					id,
					result: null,
				}));
				return route.fulfill({
					json: Array.isArray(body) ? answers : answers[0],
					headers: {'access-control-allow-origin': '*'},
				});
			});
			await page.getByTestId('table-create').click();
			await isSent;
			if (reloaded) await page.reload();
			await page.waitForURL(/[?&]game=0x[0-9a-fA-F]{40}/, {timeout: 60_000});
			await expect(page.getByTestId('table-lobby')).toBeVisible({
				timeout: 60_000,
			});
			// the start is offered to its creator only
			await expect(page.getByTestId('table-start')).toBeVisible();
		});
	}

	/**
	 * CREATED, THEN ASKED OF A NODE THAT DOES NOT HAVE IT YET: the nodes that
	 * answer the table's page first are at the block before the creation, so there
	 * is nothing at its address, and then no code behind the roster's read either.
	 * The page says it is still looking, and opens.
	 */
	test('opens though the nodes asked first are a block behind', async ({
		connectedPage: page,
	}) => {
		test.setTimeout(180_000);
		/** The head before the table was created; the page is at the table once set. */
		let before: number | undefined;
		let codes = 0;
		let calls = 0;
		const node = await lagTheNodeOf(page, {
			lags: (method) => {
				if (before === undefined) return false;
				if (method === 'eth_getCode') return ++codes <= 2;
				return method === 'eth_call' && codes > 0 && ++calls <= 2;
			},
			sees: () => before!,
		});
		await page.goto('/lobby/');
		await expect(page.getByTestId('table-create')).toBeVisible();
		before = await headOf(page);
		await page.getByTestId('table-create').click();
		// looked for from before the page is at the table: it shows a few seconds only
		await expect(
			page.getByTestId('table-gate').getByText(/Still looking/),
		).toBeVisible({timeout: 60_000});
		await expect(page.getByTestId('table-lobby')).toBeVisible({
			timeout: 60_000,
		});
		expect(node.lagged()).toBe(4);
		await expect(page.getByTestId('table-start')).toBeVisible();
	});

	/**
	 * Opening the table leaves the page while the creation is still being written
	 * to the account's data. The first save after the click is made to last here
	 * until past the time the receipt is asked for again (four seconds), which is
	 * when the table opens, and whether the browser would ask is noted instead of
	 * asked.
	 */
	test('opens without the browser asking whether to leave, though a save is slow', async ({
		connectedPage: page,
	}) => {
		test.setTimeout(180_000);
		await page.addInitScript(() => {
			const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
			crypto.subtle.encrypt = async (...args) => {
				if (sessionStorage.getItem('next save') === 'slow') {
					sessionStorage.setItem('next save', 'was slow');
					await new Promise((resolve) => setTimeout(resolve, 4_500));
				}
				return encrypt(...args);
			};
			const asks = () => sessionStorage.setItem('asked to leave', 'yes');
			BeforeUnloadEvent.prototype.preventDefault = asks;
			Object.defineProperty(BeforeUnloadEvent.prototype, 'returnValue', {
				set: asks,
			});
		});
		await page.goto('/lobby/');
		await expect(page.getByTestId('table-create')).toBeVisible();
		await page.evaluate(() => sessionStorage.setItem('next save', 'slow'));
		await page.getByTestId('table-create').click();
		await page.waitForURL(/[?&]game=0x[0-9a-fA-F]{40}/, {timeout: 60_000});
		const noted = (key: string) =>
			page.evaluate((key) => sessionStorage.getItem(key), key);
		expect(await noted('next save'), 'a save was slow').toBe('was slow');
		expect(await noted('asked to leave')).toBe(null);
		await expect(page.getByTestId('table-lobby')).toBeVisible({
			timeout: 60_000,
		});
	});

	test('is created, joined by link, started, advanced early and by the clock, a vanished member forfeited, and played to its end', async ({
		connectedPage,
		browser,
		authoriseBrowser,
	}) => {
		// Three cycles of a 45 s commit phase and a 15 s reveal, two browsers.
		test.setTimeout(600_000);
		const host = connectedPage;

		// CREATE, from the lobby.
		await host.goto('/lobby/');
		await host.getByTestId('table-seats-2').click();
		// THREE CYCLES, the fewest this story needs: one advanced early, one by
		// the clock, and the one the forfeit is in, after which it has ended.
		await host.getByTestId('table-cycles').fill('3');
		await host.getByTestId('table-create').click();
		await host.waitForURL(/[?&]game=0x[0-9a-fA-F]{40}/, {timeout: 90_000});
		const table = new URL(host.url()).searchParams.get('game');
		if (!table) throw new Error('the lobby did not open the table');
		await expect(host.locator('canvas')).toBeVisible({timeout: 30_000});
		// BEFORE THE START THE PAGE IS THE TABLE'S LOBBY: what it plays by, who
		// is seated, and the seat to take.
		await expect(host.getByTestId('table-lobby')).toBeVisible();
		await expect(
			host.getByTestId('table-lobby').getByTestId('table-cycles'),
		).toHaveText('3');

		// The context is AT the table: its game is the table's address, so every
		// transaction below goes there and nowhere else.
		expect(
			(
				await host.evaluate(
					() =>
						(globalThis as unknown as {context: any}).context.deployments.get()
							.contracts.Game.address as string,
				)
			).toLowerCase(),
		).toBe(table.toLowerCase());

		// THE CREATOR TAKES A SEAT the way anyone does: by staking at the table.
		await stake(host);
		await authoriseToPlay(host, authoriseBrowser);
		await expect
			.poll(async () => (await rosterOf(host))?.members, {
				message: 'the creator should be seated by their stake',
				timeout: 60_000,
			})
			.toBe(1);
		// One seated is not a game: the start waits for a second.
		await expect(host.getByTestId('table-start')).toBeDisabled();

		// THE GUEST, in a browser of their own, from the invite link.
		const guestContext = await browser.newContext({
			storageState: {cookies: [], origins: []},
		});
		const guest = await guestContext.newPage();
		let second: Awaited<ReturnType<typeof cycleOf>>;
		try {
			await connectPageAs(guest, 0, `/play/?game=${table}`);
			await expect(guest.getByTestId('table-lobby')).toBeVisible();
			// Nobody but the creator is offered the start.
			await expect(guest.getByTestId('table-start')).toHaveCount(0);
			await stake(guest);
			await authoriseToPlay(guest, authoriseBrowser);
			await expect
				.poll(async () => (await rosterOf(host))?.members, {
					message: 'the guest should take the second seat',
					timeout: 60_000,
				})
				.toBe(2);
			// Seated, and still not playing: the guest waits for the creator, and
			// the board takes no turn until the table has started.
			await expect(guest.getByTestId('table-status')).toContainText(
				/waiting for the creator/i,
			);
			expect(await canPlay(guest)).toBe(false);

			// START: the roster closes and the clock is anchored at the press.
			await expect(host.getByTestId('table-start')).toBeEnabled({
				timeout: 30_000,
			});
			await host.getByTestId('table-start').click();
			await expect
				.poll(async () => (await rosterOf(host))?.started, {
					message: 'the creator should start the table',
					timeout: 60_000,
				})
				.toBe(true);
			// The lobby gives way to the board, for both.
			await expect(host.getByTestId('table-lobby')).toBeHidden({
				timeout: 30_000,
			});
			await expect(guest.getByTestId('table-lobby')).toBeHidden({
				timeout: 30_000,
			});
			const first = await cycleOf(host);
			expect(first.commiting).toBe(true);
			await expect(host.getByTestId('table-progress')).toHaveText(
				'Cycle 1 of 3',
				{timeout: 30_000},
			);

			// CYCLE ONE, ADVANCED EARLY: both commit, so the reveal phase opens
			// before the commit phase's nominal end, and both reveal, so the next
			// cycle starts before the reveal phase's.
			// Each page brought to the front before it is clicked, as a person
			// switching windows would.
			await host.bringToFront();
			await readyToPlay(host);
			await planOnCanvas(host, {x: 40, y: 30});
			await guest.bringToFront();
			await readyToPlay(guest);
			await planOnCanvas(guest, {x: -60, y: 40});
			await commitNow(host);
			await commitNow(guest);
			await expect
				.poll(async () => (await cycleOf(host)).commiting, {
					message:
						'the reveal phase should open as soon as both have committed',
					timeout: 60_000,
				})
				.toBe(false);
			const firstReveal = await cycleOf(host);
			expect(firstReveal.cycleNumber).toBe(first.cycleNumber);
			expect(
				firstReveal.phaseStart,
				'the reveal phase should have opened before the clock would have opened it',
			).toBeLessThan(first.phaseEnd);
			for (const page of [host, guest]) await noErrorToast(page);
			for (const page of [host, guest]) {
				await expect
					.poll(async () => (await submissionStep(page)).step, {
						message: 'each submission should reveal itself',
						timeout: 90_000,
					})
					.toBe('Revealed');
			}
			await expect
				.poll(async () => (await cycleOf(host)).cycleNumber, {
					message: 'the next cycle should start once both have revealed',
					timeout: 60_000,
				})
				.toBe(first.cycleNumber + 1);
			second = await cycleOf(host);
			expect(second.commiting).toBe(true);
			expect(
				second.phaseStart,
				'the next cycle should have started before the reveal phase ran out',
			).toBeLessThan(firstReveal.phaseEnd);
			for (const page of [host, guest]) await noErrorToast(page);
		} finally {
			// THE GUEST VANISHES: closes the tab and is never seen again.
			await guestContext.close();
		}

		// CYCLE TWO, ADVANCED BY THE CLOCK: the creator commits, the guest is
		// gone, so nothing can open the reveal phase early and the clock does.
		await host.bringToFront();
		await readyToPlay(host);
		await planOnCanvas(host, {x: 70, y: 50});
		await commitNow(host);
		await expect
			.poll(async () => (await cycleOf(host)).commiting, {
				message: 'the clock should open the reveal phase',
				timeout: 120_000,
			})
			.toBe(false);
		const secondReveal = await cycleOf(host);
		expect(secondReveal.cycleNumber).toBe(second.cycleNumber);
		expect(
			secondReveal.phaseStart,
			'with one member absent the reveal phase opens on the clock, not before',
		).toBe(second.phaseEnd);
		await expect
			.poll(async () => (await submissionStep(host)).step, {
				message: 'the creator should still reveal',
				timeout: 90_000,
			})
			.toBe('Revealed');
		await expect
			.poll(async () => (await cycleOf(host)).cycleNumber, {
				message: 'the next cycle should come with the clock',
				timeout: 120_000,
			})
			.toBe(second.cycleNumber + 1);

		// THE FORFEIT: the creator removes the member who has not acted in this
		// commit phase, and the table waits for them no longer.
		const forfeit = host.getByTestId('table-forfeit');
		await expect(forfeit).toBeVisible({timeout: 30_000});
		await forfeit.click();
		await expect
			.poll(async () => (await rosterOf(host))?.members, {
				message: 'the vanished member should be forfeited',
				timeout: 60_000,
			})
			.toBe(1);

		// THE LAST CYCLE, alone: the one member left commits and reveals, both
		// phases close early, and the table has played its three cycles.
		await expect(host.getByTestId('table-progress')).toHaveText('Cycle 3 of 3');
		await readyToPlay(host);
		await planOnCanvas(host, {x: 90, y: 60});
		await commitNow(host);
		await expect
			.poll(async () => (await submissionStep(host)).step, {
				message: 'the last turn should be revealed',
				timeout: 90_000,
			})
			.toBe('Revealed');
		await expect(host.getByTestId('table-progress')).toHaveText(
			'Ended after 3 cycles',
			{timeout: 60_000},
		);
		// After the end the board takes no turn, and the creator has nobody to
		// forfeit.
		expect(await canPlay(host)).toBe(false);
		await expect(host.getByTestId('table-forfeit')).toHaveCount(0);
	});
});
