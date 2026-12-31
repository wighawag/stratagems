import {expect} from 'earl';
import {describe, it} from 'node:test'; // using node:test as hardhat v3 do not support vitest
import {network} from 'hardhat';
import {parseEther, parseEventLogs, zeroAddress, type Abi} from 'viem';
import {artifacts} from '../../rocketh/environment.js';
import {
	commitmentHashFor,
	enterGame,
	idOf,
	revealTurn,
	setupFixtures,
	TURN_BOND,
	CYCLE_POLICY,
	type Placement,
} from './utils/index.js';

/**
 * GAMES FOR A FIXED SET OF PLAYERS: the factory, the reference game's lobby
 * implementation, and one table played from its creation to a forfeit.
 *
 * The roster's rules are pinned on the base by `CommitRevealRoster.test.ts`;
 * this pins that the reference game's deployment carries them: a table is an
 * address of its own, cloned from the lobby implementation, with the lobby's
 * config (`TimedWithEarlyAdvance`), its own board and its own roster, and the
 * persistent world beside it keeps open entry.
 */

/** A chain of its own, with everything deployed when a test asks. */
async function createChain(override?: {hardfork: string}) {
	const {provider, networkHelpers} = await network.create(
		override && {override},
	);
	return {provider, networkHelpers, ...setupFixtures(provider)};
}
const usual = await createChain();
const {provider} = usual;

const SECRET =
	'0x00000000000000000000000000000000000000000000000000000000000ab0b1';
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

/** What the shipped deployment offers first: its `data.Lobby` (45 s + 15 s, early advance). */
const TIMED_CLOCK: TableClock = {
	cyclePolicy: CYCLE_POLICY.TimedWithEarlyAdvance,
	commitPhaseDuration: 45,
	revealPhaseDuration: 15,
};

/**
 * THE MANUAL CLOCK, both durations zero: what an offline world offers first
 * (the template's `web/src/lib/placement/offline.ts`, its `data.Lobby`). From the SAME
 * implementation and factory as a timed table: the clock is the table's.
 */
const MANUAL_CLOCK: TableClock = {
	cyclePolicy: CYCLE_POLICY.Manual,
	commitPhaseDuration: 0,
	revealPhaseDuration: 0,
};

async function createTable(
	seats: number,
	cycles = CYCLES,
	gameOptions: `0x${string}` = NO_OPTIONS,
	options?: {clock?: TableClock; chain?: typeof usual},
) {
	const {provider, networkHelpers, deployAll} = options?.chain ?? usual;
	const fixtures = await networkHelpers.loadFixture(deployAll);
	const {env} = fixtures;
	// Blocks between the deployment and the table, as a table created later has.
	for (let i = 0; i < 3; i++) await provider.request({method: 'evm_mine'});
	const [creator, alice, bob, carol] =
		fixtures.unnamedAccounts as `0x${string}`[];
	const Factory = env.get<Abi>('GameFactory');
	const Implementation = env.get<Abi>('GameLobbyImplementation');
	const clock = options?.clock ?? TIMED_CLOCK;

	const receipt = await env.execute(Factory, {
		account: creator,
		functionName: 'createGame',
		args: [seats, cycles, gameOptions, clock],
	});
	const [created] = parseEventLogs({
		abi: Factory.abi,
		logs: receipt.logs as Parameters<typeof parseEventLogs>[0]['logs'],
		eventName: 'GameCreated',
	}) as unknown as {
		args: {
			game: `0x${string}`;
			creator: string;
			seats: number;
			cycles: number;
			gameOptions: string;
			clock: TableClock;
		};
	}[];
	const Table = {address: created.args.game, abi: Implementation.abi};

	/** A table's reads and its players' moves, at `Table`. */
	function at(Table: {address: `0x${string}`; abi: Abi}) {
		const tableFixtures = {...fixtures, Game: Table};
		const read = {
			cycle: async () =>
				(await env.read(Table, {functionName: 'getCycle'})) as Cycle,
			attendance: async () =>
				(await env.read(Table, {functionName: 'getAttendance'})) as {
					waitedFor: bigint;
					committed: bigint;
					revealed: bigint;
				},
			roster: async () =>
				(await env.read(Table, {functionName: 'getRoster'})) as [
					{
						creator: string;
						seats: number;
						started: boolean;
						cycles: number;
						startedWith: number;
						openedAtBlock: number;
					},
					bigint[],
				],
			end: async () => {
				const [cycleNumber, lastCycleNumber, ended] = (await env.read(Table, {
					functionName: 'getEnd',
				})) as [bigint, bigint, boolean];
				return {cycleNumber, lastCycleNumber, ended};
			},
			cell: async (cellID: bigint) =>
				(await env.read(Table, {functionName: 'getCell', args: [cellID]})) as {
					totalStake: bigint;
					numClaimants: number;
				},
		};

		async function commit(account: `0x${string}`, placements: Placement[]) {
			await env.execute(Table, {
				account,
				functionName: 'makeCommitment',
				args: [
					idOf(account),
					commitmentHashFor(placements, SECRET, fixtures.actionsPerReveal),
					TURN_BOND,
					'0x0000000000000000000000000000000000000000',
				],
			});
		}

		async function reveal(account: `0x${string}`, placements: Placement[]) {
			await revealTurn(tableFixtures, {
				account,
				identity: idOf(account),
				placements,
				secret: SECRET,
				actionsPerReveal: fixtures.actionsPerReveal,
			});
		}

		function advance() {
			return env.execute(Table, {account: carol, functionName: 'advanceCycle'});
		}

		return {
			Table,
			tableFixtures,
			read,
			commit,
			reveal,
			advance,
			join: (account: `0x${string}`) => enterGame(tableFixtures, account),
			start: (account: `0x${string}`) =>
				env.execute(Table, {account, functionName: 'start'}),
			forfeit: (member: `0x${string}`) =>
				env.execute(Table, {
					account: creator,
					functionName: 'forfeitMember',
					args: [idOf(member)],
				}),
		};
	}

	/**
	 * ANOTHER TABLE ON THE SAME CHAIN, from the same factory, on `clock`:
	 * what shows one implementation serving tables of different clocks.
	 */
	async function another(anotherClock: TableClock, anotherSeats = seats) {
		const anotherReceipt = await env.execute(Factory, {
			account: creator,
			functionName: 'createGame',
			args: [anotherSeats, cycles, NO_OPTIONS, anotherClock],
		});
		const [anotherCreated] = parseEventLogs({
			abi: Factory.abi,
			logs: anotherReceipt.logs as Parameters<typeof parseEventLogs>[0]['logs'],
			eventName: 'GameCreated',
		}) as unknown as {args: {game: `0x${string}`; clock: TableClock}}[];
		return {
			...at({address: anotherCreated.args.game, abi: Implementation.abi}),
			created: anotherCreated,
		};
	}

	return {
		...fixtures,
		...at(Table),
		Factory,
		Implementation,
		created,
		createdIn: BigInt(receipt.blockNumber),
		creator,
		alice,
		bob,
		carol,
		another,
	};
}

describe('games for a fixed set of players', function () {
	it('creates a table as an address of its own, with the lobby config, listed by the factory', async function () {
		const table = await createTable(3);
		expect(table.created.args.creator.toLowerCase()).toEqual(
			table.creator.toLowerCase(),
		);
		expect(table.created.args.seats).toEqual(3);
		expect(table.Table.address).not.toEqual(table.Game.address);

		const games = (await table.env.read(table.Factory, {
			functionName: 'getGames',
			args: [0n, 10n],
		})) as string[];
		expect(games).toEqual([table.Table.address]);

		const config = (await table.env.read(table.Table, {
			functionName: 'getConfig',
		})) as {cyclePolicy: number};
		expect(config.cyclePolicy).toEqual(CYCLE_POLICY.TimedWithEarlyAdvance);

		const [roster, members] = await table.read.roster();
		expect(roster.started).toEqual(false);
		expect(roster.seats).toEqual(3);
		expect(members).toEqual([]);

		// The table's roster cannot be opened a second time, by anyone.
		await expect(
			table.env.execute(table.Table, {
				account: table.alice,
				functionName: 'initializeLobby',
				args: [table.alice, 2, CYCLES, NO_OPTIONS],
			}),
		).toBeRejectedWith(/RosterAlreadyOpened/);
	});

	it('opens a table at the block it was created in, not where its implementation was deployed', async function () {
		const table = await createTable(3);
		const [roster] = await table.read.roster();
		expect(BigInt(roster.openedAtBlock)).toEqual(table.createdIn);
		expect(
			BigInt(roster.openedAtBlock) >
				BigInt(table.Implementation.receipt!.blockNumber),
		).toEqual(true);
	});

	it("seats a player who buys a stake at the table through the world's sale", async function () {
		const table = await createTable(2);
		const price = BigInt((table.StakeSale.linkedData as {price: string}).price);
		await table.env.execute(table.StakeSale, {
			account: table.alice,
			functionName: 'purchaseAt',
			args: [
				table.Table.address,
				table.alice,
				'0x0000000000000000000000000000000000000000',
				0n,
			],
			value: price,
		});
		const [, members] = await table.read.roster();
		expect(members).toEqual([idOf(table.alice)]);
		const worldReserve = (await table.env.read(table.Game, {
			functionName: 'getReserve',
			args: [idOf(table.alice)],
		})) as bigint;
		expect(worldReserve).toEqual(0n);
	});

	it('leaves the persistent world with open entry and no lobby route', async function () {
		const table = await createTable(2);
		await table.join(table.alice);
		const WorldAsTable = {address: table.Game.address, abi: table.Table.abi};
		await expect(
			table.env.read(WorldAsTable, {functionName: 'getRoster'}),
		).toBeRejected();
		await expect(
			table.env.execute(WorldAsTable, {
				account: table.alice,
				functionName: 'initializeLobby',
				args: [table.alice, 2, CYCLES, NO_OPTIONS],
			}),
		).toBeRejected();
		// A member of the world is a member at once: no start.
		await enterGame(table, table.bob);
		const attendance = (await table.env.read(table.Game, {
			functionName: 'getAttendance',
		})) as {waitedFor: bigint};
		expect(attendance.waitedFor).toEqual(1n);
		// The table's seat is its own: the world's stake seated nobody there.
		const [, members] = await table.read.roster();
		expect(members).toEqual([idOf(table.alice)]);
	});

	it('plays a three-seat table from its creation to a forfeit: a cycle advanced early, one by the clock', async function () {
		const table = await createTable(3);
		await table.join(table.creator);
		await expect(table.start(table.creator)).toBeRejectedWith(
			/NotEnoughMembers/,
		);
		await table.join(table.alice);
		// In the deployment's commit phase, so the refusal is about the roster.
		const grid = await table.read.cycle();
		if (!grid.commiting) {
			await table.advanceToTime(Number(grid.phaseEnd), true);
		}
		await expect(table.commit(table.alice, [])).toBeRejectedWith(/NotInGame/);
		await table.join(table.bob);
		await expect(table.join(table.carol)).toBeRejectedWith(/GameFull/);
		await expect(table.start(table.alice)).toBeRejectedWith(/NotDelegate/);
		await table.start(table.creator);
		await expect(table.join(table.carol)).toBeRejectedWith(
			/GameAlreadyStarted/,
		);
		expect((await table.read.attendance()).waitedFor).toEqual(3n);

		// Cycle one: everyone acts, and both phases close early.
		const first = await table.read.cycle();
		expect(first.commiting).toEqual(true);
		const turns: [`0x${string}`, Placement[]][] = [
			[table.creator, [{cellID: 1n}]],
			[table.alice, [{cellID: 1n}, {cellID: 2n}]],
			[table.bob, [{cellID: 3n}]],
		];
		for (const [account, placements] of turns) {
			await table.commit(account, placements);
		}
		await table.advance();
		const revealing = await table.read.cycle();
		expect(revealing.commiting).toEqual(false);
		expect(revealing.phaseEnd).toEqual(first.phaseEnd + 15n);
		for (const [account, placements] of turns) {
			await table.reveal(account, placements);
		}
		await table.advance();
		const second = await table.read.cycle();
		expect(second.cycleNumber).toEqual(first.cycleNumber + 1n);
		expect(second.commiting).toEqual(true);
		expect((await table.read.cell(1n)).numClaimants).toEqual(2);
		// The world's board is not the table's.
		const worldCell = (await table.env.read(table.Game, {
			functionName: 'getCell',
			args: [1n],
		})) as {numClaimants: number};
		expect(worldCell.numClaimants).toEqual(0);

		// Cycle two: Bob is gone. Nothing closes early; the clock does.
		await table.commit(table.creator, [{cellID: 4n}]);
		await table.commit(table.alice, []);
		await expect(table.advance()).toBeRejectedWith(/StillWaitingToCommit/);
		await table.advanceToTime(Number(second.phaseEnd), true);
		expect((await table.read.cycle()).commiting).toEqual(false);
		await table.reveal(table.creator, [{cellID: 4n}]);
		await table.reveal(table.alice, []);
		const revealEnd = (await table.read.cycle()).phaseEnd;
		await table.advanceToTime(Number(revealEnd), true);
		const third = await table.read.cycle();
		expect(third.cycleNumber).toEqual(second.cycleNumber + 1n);
		expect(third.commiting).toEqual(true);

		// Cycle three: the creator forfeits the member who vanished, and the
		// two left close the cycle early again.
		await table.commit(table.creator, []);
		await expect(table.forfeit(table.creator)).toBeRejectedWith(
			/MemberHasActed/,
		);
		await table.forfeit(table.bob);
		expect((await table.read.attendance()).waitedFor).toEqual(2n);
		await table.commit(table.alice, [{cellID: 5n}]);
		await table.advance();
		await table.reveal(table.creator, []);
		await table.reveal(table.alice, [{cellID: 5n}]);
		await table.advance();
		const fourth = await table.read.cycle();
		expect(fourth.cycleNumber).toEqual(third.cycleNumber + 1n);
		expect((await table.read.cell(5n)).numClaimants).toEqual(1);
		await expect(table.join(table.bob)).toBeRejectedWith(/GameAlreadyStarted/);
	});

	it('ends a table after the cycles its creator chose: the last reveals land, then no commit or advance, and a missed reveal is still settled', async function () {
		const options =
			'0x00000000000000000000000000000000000000000000000000000000000c0de5' as const;
		const table = await createTable(2, 2, options);
		expect(table.created.args.cycles).toEqual(2);
		expect(table.created.args.gameOptions).toEqual(options);
		expect(
			await table.env.read(table.Table, {functionName: 'getGameOptions'}),
		).toEqual(options);
		await table.join(table.creator);
		await table.join(table.alice);
		await table.start(table.creator);
		const [roster] = await table.read.roster();
		expect(roster.cycles).toEqual(2);
		expect(roster.startedWith).toEqual(2);

		// Cycle one of two, closed early.
		const first = await table.read.cycle();
		await table.commit(table.creator, [{cellID: 1n}]);
		await table.commit(table.alice, [{cellID: 2n}]);
		await table.advance();
		await table.reveal(table.creator, [{cellID: 1n}]);
		await table.reveal(table.alice, [{cellID: 2n}]);
		await table.advance();

		// The last cycle: Alice commits and never reveals.
		const last = await table.read.cycle();
		expect(last.cycleNumber).toEqual(first.cycleNumber + 1n);
		expect((await table.read.end()).lastCycleNumber).toEqual(last.cycleNumber);
		await table.commit(table.creator, [{cellID: 3n}]);
		await table.commit(table.alice, [{cellID: 4n}]);
		await table.advance();
		await table.reveal(table.creator, [{cellID: 3n}]);
		expect((await table.read.cell(3n)).numClaimants).toEqual(1);
		const revealEnd = (await table.read.cycle()).phaseEnd;
		await table.advanceToTime(Number(revealEnd), true);

		expect((await table.read.end()).ended).toEqual(true);
		expect(
			await table.env.read(table.Table, {functionName: 'hasEnded'}),
		).toEqual(true);
		await expect(table.commit(table.creator, [])).toBeRejectedWith(/GameEnded/);
		await expect(table.advance()).toBeRejectedWith(/GameEnded/);
		await table.env.execute(table.Table, {
			account: table.alice,
			functionName: 'forfeitMissedReveal',
			args: [idOf(table.alice)],
		});
		const commitment = (await table.env.read(table.Table, {
			functionName: 'getCommitment',
			args: [idOf(table.alice)],
		})) as {cycleNumber: bigint};
		expect(commitment.cycleNumber).toEqual(0n);
		// The persistent world beside it never ends.
		const WorldAsTable = {address: table.Game.address, abi: table.Table.abi};
		await expect(
			table.env.read(WorldAsTable, {functionName: 'hasEnded'}),
		).toBeRejected();
	});

	it('plays a MANUAL table, as an offline world creates one, from its start to its end: every cycle closed by its members, none by a clock', async function () {
		const table = await createTable(2, 2, NO_OPTIONS, {clock: MANUAL_CLOCK});
		const config = (await table.env.read(table.Table, {
			functionName: 'getConfig',
		})) as {cyclePolicy: number};
		expect(config.cyclePolicy).toEqual(CYCLE_POLICY.Manual);

		// Seated as the offline world seats them: a stake bought at the table.
		const price = BigInt((table.StakeSale.linkedData as {price: string}).price);
		for (const account of [table.creator, table.alice]) {
			await table.env.execute(table.StakeSale, {
				account: table.creator,
				functionName: 'purchaseAt',
				args: [table.Table.address, account, zeroAddress, 0n],
				value: price,
			});
		}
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
			await table.commit(table.creator, [{cellID: BigInt(10 + played)}]);
			// No clock: the phase waits for the last member, however long.
			await expect(table.advance()).toBeRejectedWith(/StillWaitingToCommit/);
			await table.advanceToTime((await table.getTimestamp()) + 100_000, true);
			expect((await table.read.cycle()).commiting).toEqual(true);
			await table.commit(table.alice, []);
			await table.advance();
			expect((await table.read.cycle()).commiting).toEqual(false);
			await table.reveal(table.creator, [{cellID: BigInt(10 + played)}]);
			await expect(table.advance()).toBeRejectedWith(/StillWaitingToReveal/);
			await table.reveal(table.alice, []);
			await table.advance();
		}

		expect((await table.read.end()).ended).toEqual(true);
		expect(
			await table.env.read(table.Table, {functionName: 'hasEnded'}),
		).toEqual(true);
		expect((await table.read.cell(10n)).numClaimants).toEqual(1);
		expect((await table.read.cell(11n)).numClaimants).toEqual(1);
		await expect(table.commit(table.creator, [])).toBeRejectedWith(/GameEnded/);
		await expect(table.advance()).toBeRejectedWith(/GameEnded/);
	});

	async function keepsUnderTheDeclaredGas(
		hardfork: string,
		commitGas: string,
		revealGas: string,
	) {
		const table = await createTable(2, CYCLES, NO_OPTIONS, {
			chain: await createChain({hardfork}),
		});
		await table.join(table.creator);
		await table.join(table.alice);
		const startReceipt = await table.start(table.creator);

		// The reveal's worst case, as `GasBudget.test.ts` builds it for the
		// world: a full chunk of first claims, each in a different zone.
		const cellAt = (x: number, y: number) =>
			(BigInt.asUintN(32, BigInt(y)) << 32n) + BigInt.asUintN(32, BigInt(x));
		const placements = Array.from({length: table.actionsPerReveal}, (_, i) => ({
			cellID: cellAt(i * 40, 100),
		}));
		const commitReceipt = await table.env.execute(table.Table, {
			account: table.creator,
			functionName: 'makeCommitment',
			args: [
				idOf(table.creator),
				commitmentHashFor(placements, SECRET, table.actionsPerReveal),
				TURN_BOND,
				'0x0000000000000000000000000000000000000000',
			],
		});
		await table.commit(table.alice, []);
		await table.advance();
		const revealReceipt = await table.env.execute(table.Table, {
			account: table.creator,
			functionName: 'reveal',
			args: [
				idOf(table.creator),
				placements,
				SECRET,
				'0x000000000000000000000000000000000000000000000000',
				'0x0000000000000000000000000000000000000000',
			],
		});

		const linkedData = table.Factory.linkedData as Record<string, string>;
		const startUsed = BigInt(startReceipt.gasUsed);
		const commitUsed = BigInt(commitReceipt.gasUsed);
		const revealUsed = BigInt(revealReceipt.gasUsed);
		console.log(
			`lobby gas (${hardfork}): start ${startUsed} (two members), commit ${commitUsed}/${linkedData[commitGas]}, reveal ${revealUsed}/${linkedData[revealGas]}`,
		);
		// The tenth above it is GasBudget.test.ts's rule: the figures are limits.
		for (const [used, declared] of [
			[commitUsed, linkedData[commitGas]],
			[revealUsed, linkedData[revealGas]],
		] as const) {
			expect(used * 110n <= BigInt(declared) * 100n).toEqual(true);
		}
	}
	// Under both of the prices a chain may charge: see `GasBudget.test.ts`.
	it("keeps a table's commit and worst reveal under the lobby's declared gas", () =>
		keepsUnderTheDeclaredGas('osaka', 'commitGas', 'revealGas'));
	it('keeps them under what it declares for after Glamsterdam', () =>
		keepsUnderTheDeclaredGas(
			'amsterdam',
			'commitGasAfterGlamsterdam',
			'revealGasAfterGlamsterdam',
		));
});

/**
 * A CLOCK PER TABLE: the lobby implementation's routes are built with
 * `clockPerTable`, so each table reads the clock its creator chose from its
 * own clone, and one implementation and one factory make every kind.
 */
describe('a clock per table', function () {
	it('makes a timed table and a Manual one from ONE implementation and ONE factory, each played through a cycle on its own clock', async function () {
		const timed = await createTable(2);
		const manual = await timed.another(MANUAL_CLOCK);
		expect(manual.Table.address).not.toEqual(timed.Table.address);
		expect(manual.created.args.clock).toEqual(MANUAL_CLOCK);
		expect(timed.created.args.clock).toEqual(TIMED_CLOCK);

		// Both are clones of the one implementation, carrying their clock.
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

		// Each says its own clock, and the implementation none.
		const configOf = async (Table: {address: `0x${string}`; abi: Abi}) =>
			(await timed.env.read(Table, {functionName: 'getConfig'})) as {
				cyclePolicy: number;
				commitPhaseDuration: bigint;
				revealPhaseDuration: bigint;
				clockPerTable: boolean;
			};
		expect(await configOf(timed.Table)).toEqual(
			expect.subset({
				cyclePolicy: CYCLE_POLICY.TimedWithEarlyAdvance,
				commitPhaseDuration: 45n,
				revealPhaseDuration: 15n,
				clockPerTable: true,
			}),
		);
		expect(await configOf(manual.Table)).toEqual(
			expect.subset({
				cyclePolicy: CYCLE_POLICY.Manual,
				commitPhaseDuration: 0n,
				revealPhaseDuration: 0n,
				clockPerTable: true,
			}),
		);

		for (const table of [timed, manual]) {
			await table.join(timed.creator);
			await table.join(timed.alice);
			await table.start(timed.creator);
		}

		// The timed table: a commit phase of 45 s from its start, the reveal
		// phase opened early by unanimity, its deadline still the clock's.
		const t1 = await timed.read.cycle();
		expect(t1.commiting).toEqual(true);
		expect(t1.phaseEnd - t1.phaseStart).toEqual(45n);
		// The Manual table: no clock, no bounds.
		const m1 = await manual.read.cycle();
		expect(m1).toEqual(
			expect.subset({commiting: true, phaseStart: 0n, phaseEnd: 0n}),
		);

		for (const table of [timed, manual]) {
			await table.commit(timed.creator, [{cellID: 1n}]);
			await table.commit(timed.alice, [{cellID: 2n}]);
			await table.advance();
		}
		const t2 = await timed.read.cycle();
		expect(t2.commiting).toEqual(false);
		expect(t2.phaseEnd).toEqual(t1.phaseEnd + 15n);
		expect(await manual.read.cycle()).toEqual(
			expect.subset({
				commiting: false,
				phaseEnd: 0n,
			}),
		);
		for (const table of [timed, manual]) {
			await table.reveal(timed.creator, [{cellID: 1n}]);
			await table.reveal(timed.alice, [{cellID: 2n}]);
			await table.advance();
			const next = await table.read.cycle();
			expect(next.commiting).toEqual(true);
			expect((await table.read.cell(1n)).numClaimants).toEqual(1);
		}
		expect((await timed.read.cycle()).cycleNumber).toEqual(t1.cycleNumber + 1n);
		expect((await manual.read.cycle()).cycleNumber).toEqual(
			m1.cycleNumber + 1n,
		);

		// The timed table moves on the clock alone; the Manual one never does.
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
		const quick = await createTable(2, CYCLES, NO_OPTIONS, {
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
		// Timed has no early advance: the clock alone moves it.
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
		// Nothing was made: the factory lists the one table.
		expect(
			await table.env.read(table.Factory, {functionName: 'numGames'}),
		).toEqual(1n);
	});

	it('reads no clock but a clone’s: the implementation itself, and a clone without a clock, are refused', async function () {
		const table = await createTable(2);
		// The implementation (a router) is no table: its routes read no clock
		// from code that is not an EIP-1167 clone.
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
		// A clone made without args reads as a timed clock of zero phases,
		// which opening it refuses.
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

	it('builds no route that reads the table’s clock with a clock of its own: every clock field is zero there', async function () {
		const table = await createTable(2);
		const lobbyConfig = {
			startTime: 0n,
			commitPhaseDuration: 0n,
			revealPhaseDuration: 0n,
			time: zeroAddress,
			actionsPerReveal: BigInt(table.actionsPerReveal),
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
				table.env.deploy(`PerTableLobbyWithAClock_${i}`, {
					account: table.creator,
					artifact: artifacts.CommitRevealLobby,
					args: [{...lobbyConfig, ...change}],
				}),
			).toBeRejected();
		}
		// and with every clock field zero it is built
		await table.env.deploy('PerTableLobby', {
			account: table.creator,
			artifact: artifacts.CommitRevealLobby,
			args: [lobbyConfig],
		});
	});

	it('leaves the world on its own clock: its routes read their immutables', async function () {
		const table = await createTable(2);
		const config = (await table.env.read(table.Game, {
			functionName: 'getConfig',
		})) as {clockPerTable: boolean; cyclePolicy: number};
		expect(config.clockPerTable).toEqual(false);
		expect(config.cyclePolicy).toEqual(CYCLE_POLICY.Timed);
		await enterGame(table, table.bob);
		const cycle = (await table.env.read(table.Game, {
			functionName: 'getCycle',
		})) as Cycle;
		expect(cycle.phaseEnd > cycle.phaseStart).toEqual(true);
	});
});
