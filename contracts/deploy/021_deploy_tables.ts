import {deployScript, artifacts} from '../rocketh/deploy.js';
import {Abi_UsingStratagemsDebugEvents} from '../generated/abis/UsingStratagemsDebugEvents.js';
import {checksumAddress} from 'viem';
import {CLIENT_GAS} from './.config/gas.js';
import {getConfig} from './.config/index.js';

/**
 * TABLES: stratagems games for a fixed set of players, created by anyone, beside
 * the persistent world (step L2 of work/plans/join-template-commit-reveal.md).
 *
 * A table is an ADDRESS of its own, an EIP-1167 clone of one implementation
 * made by the base's `CommitRevealGameFactory`, which also opens its roster.
 * The implementation is the world's routes (without Debug) with the table's
 * rules compiled in (`src/game/table/`, step L4), its own `StratagemsTable`
 * route (the settlement and the winners), plus the base's lobby route,
 * `CommitRevealLobby`, behind a router WITHOUT a proxy: nothing upgrades a
 * table. The world deploys none of the table's routes. Every table plays by
 * the implementation's immutables but one: THE CLOCK IS EACH TABLE'S, chosen by
 * its creator and carried by its clone (`clockPerTable`, see the base's
 * `UsingCommitReveal`), so ONE implementation and ONE factory serve a Manual
 * table offline and a timed one online, of any speed. The rest of the config
 * (below) is the factory's linked data, where a client finds it, with this
 * environment's clock ({@link tableCycleOf}) only as what a client offers a
 * creator first (`defaultTableClock`), so it changes no address. Every route
 * of a table, the lobby route included (`StratagemsTableLobby`), counts its
 * cycles from `TABLE_START_TIME` (`src/game/table/TableStartTime.sol`).
 *
 * Named 021 and not 030 because `.offshoot-omissions` deletes the template's
 * `030_deploy_lobby.ts` by path on every cascade.
 *
 * Runs wherever the world's script runs, the offline world included (step OT2
 * of the plan): a table there is played by the people at the device and the
 * world's seats (`web/src/lib/stratagems/offline.ts`'s `startOfflineTable`), offered the
 * world's own clock (see {@link tableCycleOf}). The world is untouched: it has
 * no lobby route, so nothing can open a roster on it.
 */

/** The base's `CyclePolicy.Manual`: the cycle moves when every member has acted and someone pushes it. */
const MANUAL = 1;
/** The base's `CyclePolicy.TimedWithEarlyAdvance`. */
const TIMED_WITH_EARLY_ADVANCE = 2;

/**
 * A CELL STORES ITS CYCLE IN 24 BITS (`_currentCycle`), and minute-long cycles
 * counted from 1970 are about 29 million, past them. Counted from 2025-01-01
 * they fit for 30 years at a minute, and longer at the `lan` durations. A fixed
 * date, so a redeploy does not move the clock. `_startGame` re-anchors at the
 * grid's cycle, so this still decides the numbers a table plays. The routes
 * count from it themselves (`src/game/table/TableStartTime.sol`, which must
 * say the same date); it is recorded here for the client, whose cycle reads
 * count from the record's `startTime`.
 */
export const TABLE_START_TIME = 1_735_689_600n;

/** A table's phases, in seconds, by environment (PL2-4). */
function tableDurations(envName: string): {commitPhaseDuration: bigint; revealPhaseDuration: bigint} {
	// the local chain and the tests: the template's lobby durations, which its
	// two-browser e2e's waits are sized for
	if (
		envName === 'localhost' ||
		envName === 'hardhat' ||
		envName === 'memory' ||
		envName === 'default' ||
		envName === 'test'
	) {
		return {commitPhaseDuration: 45n, revealPhaseDuration: 15n};
	}
	// `lan` (a box of the user's) and, until step D-live says otherwise, every
	// live environment: three minutes to plan, one to reveal
	return {commitPhaseDuration: 180n, revealPhaseDuration: 60n};
}

/**
 * A TABLE'S CLOCK, by environment: the timed cycle with early advance
 * everywhere, at {@link tableDurations}, except in the OFFLINE WORLD, where a
 * table runs the world's clock, the Manual cycle with both durations zero, for
 * the world's reason (`020_deploy_game.ts`: an automined chain in a tab has no
 * clock between transactions, and a game there is its players' to pace). One
 * branch on the environment's NAME, as `020` branches, since stratagems'
 * deploys read no `data` (step O's P2). Exported for the contract test.
 */
export function tableCycleOf(envName: string): {
	cyclePolicy: number;
	commitPhaseDuration: bigint;
	revealPhaseDuration: bigint;
} {
	if (envName === 'offline') {
		return {cyclePolicy: MANUAL, commitPhaseDuration: 0n, revealPhaseDuration: 0n};
	}
	return {cyclePolicy: TIMED_WITH_EARLY_ADVANCE, ...tableDurations(envName)};
}

/** The table's rules without the clock fields every route has zeroed. */
function withoutClock<T extends Record<string, unknown>>(config: T) {
	const clockFields = ['startTime', 'commitPhaseDuration', 'revealPhaseDuration', 'cyclePolicy'];
	return Object.fromEntries(Object.entries(config).filter(([key]) => !clockFields.includes(key))) as Omit<
		T,
		'startTime' | 'commitPhaseDuration' | 'revealPhaseDuration' | 'cyclePolicy'
	>;
}

export default deployScript(
	async (env) => {
		const {deploy, deployViaRouter, namedAccounts, get} = env;
		const {deployer} = namedAccounts;
		const {deterministic} = getConfig(env);

		const world = get('Stratagems');
		const testTokens = get<typeof artifacts.TestTokens.abi>('TestTokens');
		const worldConfig = world.linkedData as Record<string, unknown> & {
			currency: {symbol: string; name: string; decimals: number};
			admin: `0x${string}`;
		};

		const noRewards = await deploy(
			'NoRewards',
			{
				account: deployer,
				artifact: artifacts.NoRewards,
			},
			{deterministic},
		);

		const config = {
			tokens: testTokens.address,
			numTokensPerGems: BigInt(10) ** BigInt(worldConfig.currency.decimals),
			burnAddress: checksumAddress(`0xDEADDEADDEADDEADDEADDEADDEADDEADDEADDEAD`),
			// No clock of its own: every clock field zero (the contract refuses
			// anything else with `clockPerTable`).
			startTime: 0n,
			commitPhaseDuration: 0n,
			revealPhaseDuration: 0n,
			cyclePolicy: 0,
			clockPerTable: true,
			maxLife: 7,
			time: worldConfig.time as `0x${string}`,
			actionsPerReveal: 32n,
			// no rewards at a table, by design (PL2-2)
			generator: noRewards.address,
		};

		const implementation = await deployViaRouter(
			'StratagemsTableImplementation',
			{account: deployer},
			[
				// the world's routes with the table's rules compiled in (step L4: a
				// fixed stake, payouts credited to reserves, a board sized to the
				// gems, the final board after the end), the cells as tokens, and its
				// own route: the settlement, the scores and the winners
				{name: 'Getters', artifact: artifacts.StratagemsTableGetters, args: [config]},
				{name: 'Commit', artifact: artifacts.StratagemsTableCommit, args: [config]},
				{name: 'Reveal', artifact: artifacts.StratagemsTableReveal, args: [config]},
				{name: 'Poke', artifact: artifacts.StratagemsTablePoke, args: [config]},
				{name: 'ERC721', artifact: artifacts.StratagemsTableERC721 as any, args: [config]},
				{name: 'Table', artifact: artifacts.StratagemsTable, args: [config]},
				{name: 'Delegation', artifact: artifacts.StratagemsDelegation as any, args: []},
				// the base's lobby route, counting the table's cycles from
				// `TABLE_START_TIME` as every route here does: it takes only the
				// cycle's half of the config
				{
					name: 'Lobby',
					artifact: artifacts.StratagemsTableLobby,
					args: [
						{
							startTime: config.startTime,
							commitPhaseDuration: config.commitPhaseDuration,
							revealPhaseDuration: config.revealPhaseDuration,
							time: config.time,
							actionsPerReveal: config.actionsPerReveal,
							cyclePolicy: config.cyclePolicy,
							clockPerTable: config.clockPerTable,
						},
					],
				},
			],
			{extraABIs: [Abi_UsingStratagemsDebugEvents], deterministic},
		);

		// what a table's moves will do, answered by the reveal's own code over
		// storage of its own, with the table's rules (020 says why it is a
		// contract and never a route)
		await deploy(
			'StratagemsTableSimulation',
			{
				account: deployer,
				artifact: artifacts.StratagemsSimulation,
				args: [config],
			},
			{deterministic},
		);

		await deploy(
			'StratagemsTableFactory',
			{
				account: deployer,
				artifact: artifacts.CommitRevealGameFactory,
				args: [implementation.address],
			},
			{
				// every table's rules, where a client finds them: a table's record is
				// the world's with this in place of the world's linked data
				linkedData: {
					// no clock here but the one offered first: a table's own is the
					// table's, and a reader that found one here would be wrong at
					// every table created on another
					...withoutClock(config),
					// where a table's cycles are counted from, for the client
					// (`#lib/stratagems/table.js` lays it over the table's clock)
					startTime: Number(TABLE_START_TIME),
					// what a client offers a creator first, as `TableClock` takes it:
					// this environment's choice (Manual offline, timed online), never a
					// rule; a table's own clock is read off its clone
					defaultTableClock: (({cyclePolicy, commitPhaseDuration, revealPhaseDuration}) => ({
						cyclePolicy,
						commitPhaseDuration: Number(commitPhaseDuration),
						revealPhaseDuration: Number(revealPhaseDuration),
					}))(tableCycleOf(env.name)),
					...CLIENT_GAS,
					currency: worldConfig.currency,
					admin: worldConfig.admin,
				},
				deterministic,
			},
		);
	},
	{
		tags: ['StratagemsTables', 'StratagemsTables_deploy'],
		dependencies: ['Stratagems_deploy'],
	},
);
