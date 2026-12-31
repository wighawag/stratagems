import {Abi_GameToken} from '../generated/abis/GameToken.js';
import {Abi_IGameLobby} from '../generated/abis/IGameLobby.js';
import {Abi_CommitRevealGameFactory} from '../generated/abis/CommitRevealGameFactory.js';
import {deployScript, artifacts} from '../rocketh/deploy.js';
import {parseEther, zeroAddress} from 'viem';

/**
 * GAMES FOR A FIXED SET OF PLAYERS, beside the persistent world.
 *
 * One lobby implementation, the same routes as the world's `Game` plus the
 * base's `CommitRevealLobby`, built with the lobby's config (`data.Lobby`),
 * and a factory that clones it per table. The implementation is a router WITHOUT a proxy: nothing
 * upgrades a table, and a clone delegates to the router, which delegates to
 * the routes, so each table's storage is its own.
 *
 * THE CLOCK IS EACH TABLE'S, chosen by its creator and carried by its clone
 * (`clockPerTable`, see `UsingCommitReveal`), so these routes have none of
 * their own: ONE implementation and ONE factory serve a Manual table offline
 * and a timed one online, of any speed. `data.Lobby`'s clock is only what a
 * client offers a creator first (`defaultTableClock` in the factory's
 * `linkedData`), so it changes no address: the implementation is the same
 * contract in every environment whose chunk and costs are the same.
 *
 * The world's `Game` is untouched: it has no lobby route, so nothing can
 * open a roster on it and its entry stays open.
 */
export default deployScript(
	async ({get, deploy, deployViaRouter, namedAccounts, data}) => {
		const {deployer} = namedAccounts;

		const GameToken = get<Abi_GameToken>('GameToken');

		// No clock of its own: every clock field zero (the contract refuses
		// anything else with `clockPerTable`).
		const config = {
			startTime: 0n,
			commitPhaseDuration: 0n,
			revealPhaseDuration: 0n,
			time: zeroAddress,
			tokens: GameToken.address,
			placementCost: parseEther('1'),
			actionsPerReveal: data.Lobby.actionsPerReveal,
			cyclePolicy: 0,
			clockPerTable: true,
		};

		// What a client offers a creator first, as `TableClock` takes it: this
		// environment's choice (Manual offline, timed online), never a rule.
		const defaultTableClock = {
			cyclePolicy: data.Lobby.cyclePolicy,
			commitPhaseDuration: data.Lobby.commitPhaseDuration,
			revealPhaseDuration: data.Lobby.revealPhaseDuration,
		};

		// What the client budgets with, as for the world (see 010_deploy_game.ts).
		const clientGas = {
			commitGas: data.Lobby.commitGas,
			revealGas: data.Lobby.revealGas,
			// On a chain that has taken the Glamsterdam upgrade.
			commitGasAfterGlamsterdam: data.Lobby.commitGasAfterGlamsterdam,
			revealGasAfterGlamsterdam: data.Lobby.revealGasAfterGlamsterdam,
			expectedActionsPerTurn: data.Lobby.expectedActionsPerTurn,
		};

		const implementation = await deployViaRouter<Abi_IGameLobby>(
			'GameLobbyImplementation',
			{account: deployer},
			[
				{name: 'Getters', artifact: artifacts.GameGetters, args: [config]},
				{name: 'Commit', artifact: artifacts.GameCommit, args: [config]},
				{name: 'Reveal', artifact: artifacts.GameReveal, args: [config]},
				{
					name: 'Simulation',
					artifact: artifacts.GameSimulation,
					args: [config],
				},
				{name: 'Delegation', artifact: artifacts.GameDelegation, args: []},
				// The base's own lobby route, the same for every game: it takes
				// only the cycle's half of the config, reading the table's clock
				// as every other route here does.
				{
					name: 'Lobby',
					artifact: artifacts.CommitRevealLobby,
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
			// The router and every route. Deterministic (CREATE2), like every
			// contract here: see "Deterministic deployments" in README.md.
			// A route identical to the world's (Delegation) lands at the address
			// the world's already has, and is shared: a route holds no state.
			//
			// ON `InlineRouter`, which keeps its routes in its own code where the
			// default `Router` reads them from a data contract: one cold account
			// fewer on EVERY transaction of every table (about 3k gas), and a
			// smaller deploy. Its price is that an explorer can verify it by its
			// creation code only (Sourcify, Blockscout, not Etherscan's source
			// match), which nobody needs of a table's router: it is never
			// upgraded, and the routes behind it, where the game's code is, are
			// verified as before. The world keeps the default behind its proxy.
			// (The router is part of what the implementation IS: a game already
			// deployed that changes it gets a new implementation and a new
			// factory, whose list does not hold the old factory's tables.)
			{deterministic: true, routerContract: 'InlineRouter'},
		);

		await deploy<Abi_CommitRevealGameFactory>(
			'GameFactory',
			{
				account: deployer,
				artifact: artifacts.CommitRevealGameFactory,
				args: [implementation.address],
			},
			{
				// Every table's rules, where a client finds them: a table is
				// composed at run time from its address, its clock (read off its
				// clone's code) and THIS record, as the world is from `Game`'s.
				// No clock here but the one offered first: a table's own is the
				// table's, and a reader that found one here would be wrong at
				// every table created on another.
				linkedData: {
					time: config.time,
					tokens: config.tokens,
					placementCost: config.placementCost,
					actionsPerReveal: config.actionsPerReveal,
					clockPerTable: config.clockPerTable,
					defaultTableClock,
					...clientGas,
				},
				deterministic: true,
			},
		);
	},
	{
		tags: ['Lobby', 'Lobby_deploy'],
		dependencies: ['GameToken_deploy'],
	},
);
