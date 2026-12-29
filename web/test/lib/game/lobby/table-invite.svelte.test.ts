import {afterEach, describe, it, expect, vi} from 'vitest';
import {render} from 'vitest-browser-svelte';
import {readable} from 'svelte/store';
import TableLobby from '#lib/game/lobby/ui/TableLobby.svelte';
import {
	NO_WEBSITE,
	type PageAddress,
} from '#lib/core/connection/page-address.js';
import type {TableStore} from '#lib/game/lobby/table.js';
import {canonicalURL} from '../../../../src/web-config.json';

// The invite is the page a game passes, handed out as `pageAddress` says: every
// game's table goes through this component, so none has to know of packaged apps.

const address = vi.hoisted(() => ({
	current: undefined as unknown,
	askedFor: undefined as string | undefined,
}));
vi.mock('#lib/core/connection/page-address.js', async (original) => {
	const real = (await original()) as {
		pageAddress: (website?: string, href?: string) => PageAddress;
	};
	return {
		...real,
		pageAddress: (website?: string, href?: string) => {
			address.askedFor = website;
			return address.current ?? real.pageAddress(website, href);
		},
	};
});

const TABLE = '0x00000000000000000000000000000000000000aB';
const PAGE = `https://any.example/play/?game=${TABLE}`;

const table = {
	...readable({
		step: 'Loaded',
		roster: {creator: TABLE, members: []},
		table: [{occupant: undefined}, {occupant: undefined}],
		isCreator: true,
		seated: false,
	}),
	address: TABLE,
	screen: readable({
		screen: 'lobby',
		seated: false,
		isCreator: true,
		canStart: false,
		seatFree: true,
		taken: 0,
		seats: 2,
		status: 'Waiting for players.',
	}),
	action: readable({step: 'Idle'}),
} as unknown as TableStore;

const settings = {
	commitPhaseDuration: 60,
	revealPhaseDuration: 60,
	earlyAdvance: true,
	manual: false,
};

describe("a table's invite", () => {
	afterEach(() => {
		address.current = undefined;
		vi.restoreAllMocks();
	});

	async function copied() {
		const copy = vi
			.spyOn(navigator.clipboard, 'writeText')
			.mockResolvedValue(undefined);
		const screen = await render(TableLobby, {
			table,
			settings,
			inviteLink: PAGE,
		});
		await screen.getByTestId('table-invite').click();
		return copy;
	}

	it('is the page it was given, on a website', async () => {
		expect(await copied()).toHaveBeenCalledWith(PAGE);
	});

	it("is the website's page in a packaged app", async () => {
		address.current = {href: `https://game.example/play/?game=${TABLE}`};
		expect(await copied()).toHaveBeenCalledWith(
			`https://game.example/play/?game=${TABLE}`,
		);
		expect(address.askedFor).toBe(canonicalURL);
	});

	it('is none in a packaged app with no website, and says why', async () => {
		address.current = {missing: 'website'};
		const screen = await render(TableLobby, {
			table,
			settings,
			inviteLink: PAGE,
		});
		await expect
			.element(screen.getByTestId('table-invite-missing'))
			.toHaveTextContent(NO_WEBSITE);
		await expect
			.element(screen.getByTestId('table-invite'))
			.not.toBeInTheDocument();
	});
});
