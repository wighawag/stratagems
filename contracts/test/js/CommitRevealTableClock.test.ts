import {expect} from 'earl';
import {describe, it} from 'node:test'; // using node:test as hardhat v3 do not support vitest
import {network} from 'hardhat';
import {parseEventLogs, zeroAddress, type Abi} from 'viem';
import {artifacts} from '../../rocketh/environment.js';
import {
	setupBaseFixtures,
	deployStubTables,
	orderChain,
	idOf,
	CYCLE_POLICY,
	type Order,
} from './commit-reveal/fixtures.js';

/**
 * A CLOCK PER TABLE, on the base alone: one lobby implementation and one
 * factory (`CommitRevealGameFactory`) serve tables of every clock, each
 * table's clock read from its own clone's immutable args, never from the
 * implementation. Played on the base's stub game
 * (`src/commit-reveal/test/CommitRevealTableStubGame.sol`), so a game that
 * replaces the reference game keeps it. The reference game's deployment of the
 * same (its lobby implementation, its routes, its world beside the tables) is
 * pinned by its own `Lobby.test.ts`.
 */

const {provider, networkHelpers} = await network.create();
const {deployBase} = setupBaseFixtures(provider);

const SECRET =
	'0x00000000000000000000000000000000000000000000000000000000000ab0b1';
const CHUNK = 4;
/** How many cycles a table plays when a test does not say: more than any test reaches. */
const CYCLES = 100;
const NO_OPTIONS =
	'0x0000000000000000000000000000000000000000000000000000000000000000' as const;

type Cycle = {
	cycleNumber: bigint;
	commiting: boolean;
	phaseStart: bigint;
	phaseEnd: bigint;
};

/** A table's clock, as `CommitRevealGameFactory.createGame` takes it. */
type TableClock = {
	cyclePolicy: number;
	commitPhaseDuration: number;
	revealPhaseDuration: number;
};

const TIMED_CLOCK: TableClock = {
	cyclePolicy: CYCLE_POLICY.TimedWithEarlyAdvance,
	commitPhaseDuration: 45,
	revealPhaseDuration: 15,
};

/** THE MANUAL CLOCK, both durations zero: what an offline world offers. */
const MANUAL_CLOCK: TableClock = {
	cyclePolicy: CYCLE_POLICY.Manual,
	commitPhaseDuration: 0,
	revealPhaseDuration: 0,
};

const order = (kind: number): Order => ({kind, quantity: 1n});

async function deployTables() {
	const base = await deployBase();
	return {...base, ...(await deployStubTables(base.env))};
}

async function createTable(
	seats: number,
	cycles = CYCLES,
	options?: {clock?: TableClock},
) {
	const fixtures = await networkHelpers.loadFixture(deployTables);
	const {env, Factory, Implementation} = fixtures;
	const [creator, alice, bob, carol] = fixtures.unnamedAccounts;

	async function create(clock: TableClock, tableSeats = seats) {
		const receipt = await env.execute(Factory, {
			account: creator,
			functionName: 'createGame',
			args: [tableSeats, cycles, NO_OPTIONS, clock],
		});
		const [created] = parseEventLogs({
			abi: Factory.abi as Abi,
			logs: receipt.logs as Parameters<typeof parseEventLogs>[0]['logs'],
			eventName: 'GameCreated',
		}) as unknown as {args: {game: `0x${string}`; clock: TableClock}}[];
		return {
			...at({address: created.args.game, abi: Implementation.abi as Abi}),
			created,
		};
	}

	/** A table's reads and its members' moves, at `Table`. */
	function at(Table: {address: `0x${string}`; abi: Abi}) {
		const read = {
			cycle: async () =>
				(await env.read(Table, {functionName: 'getCycle'})) as Cycle,
			clock: async () =>
				(await env.read(Table, {functionName: 'getClock'})) as {
					policy: number;
					commitPhaseDuration: bigint;
					revealPhaseDuration: bigint;
				},
			attendance: async () =>
				(await env.read(Table, {functionName: 'getAttendance'})) as {
					waitedFor: bigint;
				},
			end: async () => {
				const [cycleNumber, lastCycleNumber, ended] = (await env.read(Table, {
					functionName: 'getEnd',
				})) as [bigint, bigint, boolean];
				return {cycleNumber, lastCycleNumber, ended};
			},
		};
		return {
			Table,
			read,
			join: (account: `0x${string}`) =>
				env.execute(Table, {
					account,
					functionName: 'deposit',
					args: [idOf(account), 10n],
				}),
			start: (account: `0x${string}`) =>
				env.execute(Table, {account, functionName: 'start'}),
			commit: (account: `0x${string}`, orders: Order[]) =>
				env.execute(Table, {
					account,
					functionName: 'makeCommitment',
					args: [idOf(account), orderChain(orders, SECRET, CHUNK).head, 0n],
				}),
			reveal: async (account: `0x${string}`, orders: Order[]) => {
				for (const chunk of orderChain(orders, SECRET, CHUNK).chunks) {
					await env.execute(Table, {
						account,
						functionName: 'reveal',
						args: [idOf(account), chunk.orders, SECRET, chunk.furtherActions],
					});
				}
			},
			advance: () =>
				env.execute(Table, {account: carol, functionName: 'advanceCycle'}),
		};
	}

	const first = await create(options?.clock ?? TIMED_CLOCK);
	return {
		...fixtures,
		...first,
		creator,
		alice,
		bob,
		carol,
		another: (clock: TableClock, anotherSeats = seats) =>
			create(clock, anotherSeats),
	};
}

describe('a clock per table, on the base alone', function () {
	it('plays a MANUAL table, as an offline world creates one, from its start to its end: every cycle closed by its members, none by a clock', async function () {
		const table = await createTable(2, 2, {clock: MANUAL_CLOCK});
		expect((await table.read.clock()).policy).toEqual(CYCLE_POLICY.Manual);

		await table.join(table.creator);
		await table.join(table.alice);
		await expect(table.commit(table.alice, [])).toBeRejectedWith(/NotInGame/);
		await table.start(table.creator);
		expect((await table.read.attendance()).waitedFor).toEqual(2n);
		const end = await table.read.end();
		expect(end.ended).toEqual(false);
		const first = await table.read.cycle();
		expect(first.commiting).toEqual(true);
		expect(end.lastCycleNumber).toEqual(first.cycleNumber + 1n);

		for (let played = 0; played < 2; played++) {
			const cycle = await table.read.cycle();
			expect(cycle.cycleNumber).toEqual(first.cycleNumber + BigInt(played));
			await table.commit(table.creator, [order(10 + played)]);
			// No clock: time passing closes nothing, only the members do.
			await expect(table.advance()).toBeRejectedWith(/StillWaitingToCommit/);
			await table.advanceToTime((await table.getTimestamp()) + 100_000, true);
			expect((await table.read.cycle()).commiting).toEqual(true);
			await table.commit(table.alice, []);
			await table.advance();
			expect((await table.read.cycle()).commiting).toEqual(false);
			await table.reveal(table.creator, [order(10 + played)]);
			await expect(table.advance()).toBeRejectedWith(/StillWaitingToReveal/);
			await table.reveal(table.alice, []);
			await table.advance();
		}

		expect((await table.read.end()).ended).toEqual(true);
		await expect(table.commit(table.creator, [])).toBeRejectedWith(/GameEnded/);
		await expect(table.advance()).toBeRejectedWith(/GameEnded/);
	});

	it('makes a timed table and a Manual one from ONE implementation and ONE factory, each played through a cycle on its own clock', async function () {
		const timed = await createTable(2);
		const manual = await timed.another(MANUAL_CLOCK);
		expect(manual.Table.address).not.toEqual(timed.Table.address);
		expect(manual.created.args.clock).toEqual(MANUAL_CLOCK);
		expect(timed.created.args.clock).toEqual(TIMED_CLOCK);

		// Each table's clock is in its clone's code, after the EIP-1167 body:
		// [cyclePolicy:1][commit:4][reveal:4].
		const codeOf = (address: `0x${string}`) =>
			provider.request({method: 'eth_getCode', params: [address, 'latest']});
		const impl = timed.Implementation.address.slice(2).toLowerCase();
		const clone = (args: string) =>
			`0x363d3d373d3d3d363d73${impl}5af43d82803e903d91602b57fd5bf3${args}`;
		expect(await codeOf(timed.Table.address)).toEqual(
			clone('02' + '0000002d' + '0000000f'),
		);
		expect(await codeOf(manual.Table.address)).toEqual(
			clone('01' + '00000000' + '00000000'),
		);
		expect(await timed.read.clock()).toEqual(
			expect.subset({
				policy: CYCLE_POLICY.TimedWithEarlyAdvance,
				commitPhaseDuration: 45n,
				revealPhaseDuration: 15n,
			}),
		);
		expect(await manual.read.clock()).toEqual(
			expect.subset({
				policy: CYCLE_POLICY.Manual,
				commitPhaseDuration: 0n,
				revealPhaseDuration: 0n,
			}),
		);

		for (const table of [timed, manual]) {
			await table.join(timed.creator);
			await table.join(timed.alice);
			await table.start(timed.creator);
		}

		const t1 = await timed.read.cycle();
		expect(t1.commiting).toEqual(true);
		expect(t1.phaseEnd - t1.phaseStart).toEqual(45n);
		const m1 = await manual.read.cycle();
		expect(m1).toEqual(
			expect.subset({commiting: true, phaseStart: 0n, phaseEnd: 0n}),
		);

		for (const table of [timed, manual]) {
			await table.commit(timed.creator, [order(1)]);
			await table.commit(timed.alice, [order(2)]);
			await table.advance();
		}
		const t2 = await timed.read.cycle();
		expect(t2.commiting).toEqual(false);
		expect(t2.phaseEnd).toEqual(t1.phaseEnd + 15n);
		expect(await manual.read.cycle()).toEqual(
			expect.subset({commiting: false, phaseEnd: 0n}),
		);
		for (const table of [timed, manual]) {
			await table.reveal(timed.creator, [order(1)]);
			await table.reveal(timed.alice, [order(2)]);
			await table.advance();
			expect((await table.read.cycle()).commiting).toEqual(true);
		}
		expect((await timed.read.cycle()).cycleNumber).toEqual(t1.cycleNumber + 1n);
		expect((await manual.read.cycle()).cycleNumber).toEqual(
			m1.cycleNumber + 1n,
		);

		// The timed table's clock moves on by itself; the Manual one's does not.
		await timed.commit(timed.creator, []);
		await manual.commit(timed.creator, []);
		const t3 = await timed.read.cycle();
		await timed.advanceToTime(Number(t3.phaseEnd) + 15 + 1, true);
		expect((await timed.read.cycle()).cycleNumber).toEqual(t3.cycleNumber + 1n);
		expect((await manual.read.cycle()).cycleNumber).toEqual(
			m1.cycleNumber + 1n,
		);
	});

	it('makes tables of two speeds from the one factory: the creator chooses the clock', async function () {
		const quick = await createTable(2, CYCLES, {
			clock: {
				cyclePolicy: CYCLE_POLICY.Timed,
				commitPhaseDuration: 60,
				revealPhaseDuration: 30,
			},
		});
		const daily = await quick.another({
			cyclePolicy: CYCLE_POLICY.TimedWithEarlyAdvance,
			commitPhaseDuration: 79_200,
			revealPhaseDuration: 7_200,
		});
		for (const table of [quick, daily]) {
			await table.join(quick.creator);
			await table.join(quick.alice);
			await table.start(quick.creator);
		}
		const q = await quick.read.cycle();
		const d = await daily.read.cycle();
		expect(q.phaseEnd - q.phaseStart).toEqual(60n);
		expect(d.phaseEnd - d.phaseStart).toEqual(79_200n);
		// The quick table is purely timed: unanimity does not push it.
		await quick.commit(quick.creator, []);
		await quick.commit(quick.alice, []);
		await expect(quick.advance()).toBeRejectedWith(/NextPhaseNotAllowed/);
	});

	it('refuses a table whose clock no game can play: a timed clock with a zero phase, a Manual one with durations', async function () {
		const table = await createTable(2);
		const refused: TableClock[] = [
			{
				cyclePolicy: CYCLE_POLICY.Timed,
				commitPhaseDuration: 30,
				revealPhaseDuration: 0,
			},
			{
				cyclePolicy: CYCLE_POLICY.TimedWithEarlyAdvance,
				commitPhaseDuration: 0,
				revealPhaseDuration: 10,
			},
			{
				cyclePolicy: CYCLE_POLICY.Manual,
				commitPhaseDuration: 30,
				revealPhaseDuration: 10,
			},
			{
				cyclePolicy: CYCLE_POLICY.Manual,
				commitPhaseDuration: 0,
				revealPhaseDuration: 1,
			},
		];
		for (const clock of refused) {
			await expect(table.another(clock)).toBeRejectedWith(
				/InvalidCycleConfiguration/,
			);
		}
		expect(
			await table.env.read(table.Factory, {functionName: 'numGames'}),
		).toEqual(1n);
	});

	it('reads no clock but a clone’s: the implementation itself, and a clone without a clock, are refused', async function () {
		const table = await createTable(2);
		await expect(
			table.env.read(table.Implementation, {functionName: 'getCycle'}),
		).toBeRejectedWith(/NotATableClone/);
		await expect(
			table.env.execute(table.Implementation, {
				account: table.alice,
				functionName: 'initializeLobby',
				args: [table.alice, 2, CYCLES, NO_OPTIONS],
			}),
		).toBeRejectedWith(/NotATableClone/);
		const Cloner = await table.env.deploy('PlainCloner', {
			account: table.creator,
			artifact: artifacts.TestPlainCloner,
			args: [],
		});
		await expect(
			table.env.execute(Cloner, {
				account: table.alice,
				functionName: 'cloneAndOpen',
				args: [table.Implementation.address],
			}),
		).toBeRejectedWith(/InvalidCycleConfiguration/);
	});

	it('builds no lobby that reads the table’s clock with a clock of its own: every clock field is zero there', async function () {
		const fixtures = await networkHelpers.loadFixture(deployTables);
		const lobbyConfig = {
			startTime: 0n,
			commitPhaseDuration: 0n,
			revealPhaseDuration: 0n,
			time: zeroAddress,
			actionsPerReveal: BigInt(CHUNK),
			cyclePolicy: CYCLE_POLICY.Timed,
			clockPerTable: true,
		};
		const refused = [
			{commitPhaseDuration: 30n, revealPhaseDuration: 10n},
			{startTime: 1n},
			{cyclePolicy: CYCLE_POLICY.Manual},
			{cyclePolicy: CYCLE_POLICY.TimedWithEarlyAdvance},
		];
		for (const [i, change] of refused.entries()) {
			await expect(
				fixtures.env.deploy(`PerTableLobbyWithAClock_${i}`, {
					account: fixtures.namedAccounts.deployer,
					artifact: artifacts.CommitRevealLobby,
					args: [{...lobbyConfig, ...change}],
				}),
			).toBeRejected();
		}
		await fixtures.env.deploy('PerTableLobby', {
			account: fixtures.namedAccounts.deployer,
			artifact: artifacts.CommitRevealLobby,
			args: [lobbyConfig],
		});
	});
});
