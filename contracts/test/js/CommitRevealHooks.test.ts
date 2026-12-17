import {expect} from 'earl';
import {describe, it} from 'node:test'; // using node:test as hardhat v3 do not support vitest
import {network} from 'hardhat';
import {
	encodeAbiParameters,
	keccak256,
	parseEventLogs,
	zeroAddress,
	type Abi,
} from 'viem';
import {
	artifacts,
	loadAndExecuteDeploymentsFromFiles,
} from '../../rocketh/environment.js';

// SELF-CONTAINED ON PURPOSE, as `CommitRevealRoster.test.ts` is: the base and
// this suite arrive in every game of the tree, whose `test/js/utils` are their
// own, so nothing here comes from `./utils`.

/**
 * THE GAME'S HOOKS AT A TABLE, ON THE BASE, UNDER A STUB LOBBY ROUTE.
 *
 * What the base promises a game that sets its tables up: `_onTableOpened`
 * runs once, in the transaction that creates the table, after the roster is
 * stored and before anyone is seated, and its revert undoes the table;
 * `_onTableStarted` runs once, when the creator starts the table, with the
 * members fixed and the end known, and its revert refuses the start while
 * leaving every member free to go; `_onMemberForfeited` runs when the creator
 * forfeits a member, after the seat is gone. Each stub hook emits what it was
 * given and what the table held, so the order is in the logs.
 *
 * Through `CommitRevealGameFactory`, as a table is made: the stub is the
 * lobby implementation and each table a clone of it.
 */

const {provider, networkHelpers} = await network.create();

const MANUAL = 1;
const MANUAL_CLOCK = {
	cyclePolicy: MANUAL,
	commitPhaseDuration: 0,
	revealPhaseDuration: 0,
};
const CYCLES = 7;
const OPTIONS =
	'0x00000000000000000000000000000000000000000000000000000000000b0a2d' as const;
const UNSTARTABLE_OPTIONS =
	'0x0000000000000000000000000000000000000000000000000000000000057a11' as const;

function idOf(account: `0x${string}`): bigint {
	return BigInt(account);
}

async function deployFactory() {
	const env = await loadAndExecuteDeploymentsFromFiles({provider});
	const Stub = await env.deploy('CommitRevealHookedStubLobby', {
		account: env.namedAccounts.deployer,
		artifact: artifacts.CommitRevealHookedStubLobby,
		// A lobby implementation's config: the clock is each table's.
		args: [
			{
				startTime: 0n,
				commitPhaseDuration: 0n,
				revealPhaseDuration: 0n,
				time: zeroAddress,
				actionsPerReveal: 2n,
				cyclePolicy: 0,
				clockPerTable: true,
			},
		],
	});
	const Factory = await env.deploy('CommitRevealHookedStubFactory', {
		account: env.namedAccounts.deployer,
		artifact: artifacts.CommitRevealGameFactory,
		args: [Stub.address],
	});
	return {
		env,
		Stub,
		Factory,
		unnamedAccounts: env.unnamedAccounts as `0x${string}`[],
	};
}

type Logged = {eventName: string; args: Record<string, unknown>};

async function setup() {
	const fixtures = await networkHelpers.loadFixture(deployFactory);
	const {env, Stub, Factory, unnamedAccounts} = fixtures;
	const [creator, alice, bob, stranger] = unnamedAccounts;

	/** Every event of a receipt the stub or the factory declares, in order. */
	const events = (receipt: {logs: unknown[]}): Logged[] =>
		parseEventLogs({
			abi: [...(Stub.abi as Abi), ...(Factory.abi as Abi)],
			logs: receipt.logs as Parameters<typeof parseEventLogs>[0]['logs'],
		}).map((log) => ({
			eventName: (log as unknown as {eventName: string}).eventName,
			args: (log as unknown as {args: Record<string, unknown>}).args,
		}));

	const create = (seats: number, gameOptions: `0x${string}` = OPTIONS) =>
		env.execute(Factory, {
			account: creator,
			functionName: 'createGame',
			args: [seats, CYCLES, gameOptions, MANUAL_CLOCK],
		});

	/** A table created by `creator`, and its reads and moves. */
	async function table(seats = 3, gameOptions: `0x${string}` = OPTIONS) {
		const receipt = await create(seats, gameOptions);
		const logged = events(receipt);
		const created = logged.find((e) => e.eventName === 'GameCreated')!;
		const Table = {
			address: created.args.game as `0x${string}`,
			abi: Stub.abi as Abi,
		};
		const count = async (hook: 'opened' | 'started' | 'forfeited') =>
			(await env.read(Table, {functionName: hook})) as bigint;
		return {
			Table,
			createReceipt: receipt,
			created: logged,
			count,
			board: async () =>
				(await env.read(Table, {functionName: 'board'})) as string,
			homeOf: async (account: `0x${string}`) =>
				(await env.read(Table, {
					functionName: 'homeOf',
					args: [idOf(account)],
				})) as bigint,
			roster: async () => {
				const [roster, members] = (await env.read(Table, {
					functionName: 'getRoster',
				})) as [{started: boolean; seats: number}, bigint[]];
				return {...roster, members};
			},
			reserve: async (account: `0x${string}`) =>
				(await env.read(Table, {
					functionName: 'getReserve',
					args: [idOf(account)],
				})) as bigint,
			join: (account: `0x${string}`) =>
				env.execute(Table, {
					account,
					functionName: 'deposit',
					args: [idOf(account), 10n],
				}),
			withdraw: (account: `0x${string}`) =>
				env.execute(Table, {
					account,
					functionName: 'withdraw',
					args: [10n],
				}),
			start: (account: `0x${string}`) =>
				env.execute(Table, {account, functionName: 'start'}),
			forfeit: (account: `0x${string}`, member: `0x${string}`) =>
				env.execute(Table, {
					account,
					functionName: 'forfeitMember',
					args: [idOf(member)],
				}),
		};
	}

	const numGames = async () =>
		(await env.read(Factory, {functionName: 'numGames'})) as bigint;

	return {
		...fixtures,
		creator,
		alice,
		bob,
		stranger,
		events,
		create,
		table,
		numGames,
	};
}

describe("the game's hooks at a table, on the commit-reveal base", function () {
	it('sets a table up once, in the transaction that creates it, after the roster is stored and before anyone is seated', async function () {
		const game = await setup();
		const table = await game.table(3);

		// The roster's own event first, the hook's after it, the factory's last:
		// the hook ran inside `initializeLobby`, on a roster already opened.
		expect(table.created.map((e) => e.eventName)).toEqual([
			'RosterOpened',
			'TableSetUp',
			'GameCreated',
		]);
		const setUp = table.created[1].args;
		expect((setUp.creator as string).toLowerCase()).toEqual(
			game.creator.toLowerCase(),
		);
		expect(setUp.seats).toEqual(3);
		expect(setUp.cycles).toEqual(CYCLES);
		expect(setUp.options).toEqual(OPTIONS);
		// What the table held when the hook ran: its roster and options stored,
		// nobody seated.
		expect(setUp.storedSeats).toEqual(3);
		expect(setUp.storedOptions).toEqual(OPTIONS);
		expect(setUp.seated).toEqual(0n);

		// What it wrote is the TABLE's (the clone's storage), and it ran once.
		expect(await table.count('opened')).toEqual(1n);
		expect(await table.board()).toEqual(
			keccak256(encodeAbiParameters([{type: 'bytes32'}], [OPTIONS])),
		);
		expect(await game.env.read(game.Stub, {functionName: 'opened'})).toEqual(
			0n,
		);

		// Once per table: a roster is opened once, so the hook cannot run again.
		await expect(
			game.env.execute(table.Table, {
				account: game.creator,
				functionName: 'initializeLobby',
				args: [game.creator, 3, CYCLES, OPTIONS],
			}),
		).toBeRejectedWith(/RosterAlreadyOpened/);
		expect(await table.count('opened')).toEqual(1n);
	});

	it('never makes a table whose setup the game refuses', async function () {
		const game = await setup();
		// The stub plays at most four seats, as a game bounds what its start
		// pays for: `_checkTable` is not shown the seats, the opening hook is.
		await expect(game.create(5)).toBeRejectedWith(/TooManySeats/);
		expect(await game.numGames()).toEqual(0n);

		await game.create(4);
		expect(await game.numGames()).toEqual(1n);
	});

	it('sets the members up once, when the table starts, with the members fixed and the end known', async function () {
		const game = await setup();
		const table = await game.table(3);
		await table.join(game.creator);
		await table.join(game.alice);
		await table.join(game.bob);
		// Nothing of the start's ran while the seats were taken.
		expect(await table.count('started')).toEqual(0n);
		expect(await table.homeOf(game.alice)).toEqual(0n);

		// What `start` RETURNS, asked before it is sent: the first cycle, which
		// the event below names too.
		const returned = (await game.env.read(table.Table, {
			functionName: 'start',
			account: game.creator,
		})) as bigint;

		const logged = game.events(await table.start(game.creator));
		// The base's start first (who is waited for, the end, the cycle), the
		// hook's event last: it ran on a table already started.
		expect(logged.map((e) => e.eventName)).toEqual([
			'WaitedForChanged',
			'WaitedForChanged',
			'WaitedForChanged',
			'GameStarted',
			'CycleAdvanced',
			'MembersSetUp',
		]);
		const firstCycle = logged[4].args.cycleNumber as bigint;
		const setUp = logged[5].args;
		expect(setUp.firstCycle).toEqual(firstCycle);
		expect(returned).toEqual(firstCycle);
		expect(setUp.members).toEqual([
			idOf(game.creator),
			idOf(game.alice),
			idOf(game.bob),
		]);
		expect(setUp.started).toEqual(true);
		expect(setUp.lastCycleNumber).toEqual(firstCycle + BigInt(CYCLES) - 1n);
		expect(setUp.lastCycleNumber).toEqual(logged[3].args.lastCycleNumber);

		// A home each, by seat.
		expect(await table.homeOf(game.creator)).toEqual(1n);
		expect(await table.homeOf(game.alice)).toEqual(2n);
		expect(await table.homeOf(game.bob)).toEqual(3n);

		// Once per table: a table starts once.
		await expect(table.start(game.creator)).toBeRejectedWith(
			/GameAlreadyStarted/,
		);
		expect(await table.count('started')).toEqual(1n);
	});

	it('refuses the start when the game refuses it, and leaves every member free to go', async function () {
		const game = await setup();
		const table = await game.table(3, UNSTARTABLE_OPTIONS);
		await table.join(game.creator);
		await table.join(game.alice);

		await expect(table.start(game.creator)).toBeRejectedWith(/StartRefused/);
		const roster = await table.roster();
		expect(roster.started).toEqual(false);
		expect(roster.members).toEqual([idOf(game.creator), idOf(game.alice)]);
		expect(await table.count('started')).toEqual(0n);

		// The roster is still open, so a member leaves with their stake.
		await table.withdraw(game.alice);
		expect(await table.reserve(game.alice)).toEqual(0n);
		expect((await table.roster()).members).toEqual([idOf(game.creator)]);
	});

	it("tells the game of the creator's forfeit of a member, after the seat is gone", async function () {
		const game = await setup();
		const table = await game.table(3);
		await table.join(game.creator);
		await table.join(game.alice);
		await table.join(game.bob);
		const firstCycle = game.events(await table.start(game.creator))[4].args
			.cycleNumber as bigint;

		// A forfeit the base refuses tells the game nothing.
		await expect(table.forfeit(game.alice, game.bob)).toBeRejectedWith(
			/NotDelegate/,
		);
		expect(await table.count('forfeited')).toEqual(0n);

		const logged = game.events(await table.forfeit(game.creator, game.bob));
		expect(logged.map((e) => e.eventName)).toEqual([
			'SeatReleased',
			'WaitedForChanged',
			'MemberForfeited',
			'MemberWrittenOff',
		]);
		const writtenOff = logged[3].args;
		expect(writtenOff.player).toEqual(idOf(game.bob));
		expect(writtenOff.cycleNumber).toEqual(firstCycle);
		// What the table held when the hook ran: the member already gone.
		expect(writtenOff.membersLeft).toEqual(2n);
		expect(writtenOff.stillWaitedFor).toEqual(false);

		expect(await table.count('forfeited')).toEqual(1n);
		expect(await table.homeOf(game.bob)).toEqual(0n);
		expect(await table.homeOf(game.alice)).toEqual(2n);
		// THE STAKE IS UNTOUCHED: the hook is the game's own state, never the
		// missed reveal's `_forfeit`.
		expect(await table.reserve(game.bob)).toEqual(10n);
	});
});
