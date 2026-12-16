import {describe, it, expect} from 'vitest';
import {placementLobby} from '#lib/placement/table.js';

/**
 * THE REFERENCE GAME'S TABLES: the deployment record a table is composed with.
 * Here rather than beside the framework's tests (`test/lib/game/lobby/`)
 * because it is this game's answer, which a game built from this template
 * deletes with the rest of `placement`.
 */

const TABLE = '0x1111111111111111111111111111111111111111' as const;

describe("the reference game's table record", () => {
	it('is the world record with the game at the table, as a clone of the lobby implementation, starting at its creation, on its own clock', () => {
		const world = {
			chain: {id: 1},
			contracts: {
				Game: {address: '0xworld', abi: ['world'], linkedData: {world: true}},
				GameLobbyImplementation: {
					address: '0ximplementation',
					abi: ['lobby'],
					startBlock: 10,
				},
				GameFactory: {address: '0xfactory', linkedData: {lobby: true}},
				Game_Implementation_Router_Simulation_Route: {address: '0xworldsim'},
				GameLobbyImplementation_Router_Simulation_Route: {
					address: '0xlobbysim',
				},
				Token: {address: '0xtoken'},
			},
		};
		const record = placementLobby.deploymentsAt(world as never, {
			address: TABLE,
			openedAtBlock: 1234,
			clock: {cyclePolicy: 2, commitPhaseDuration: 60, revealPhaseDuration: 20},
		}) as never as typeof world & {
			contracts: {Game: {address: string; abi: string[]; linkedData: unknown}};
		};
		// Its history starts where the table was created, not where its
		// implementation was deployed; its rules are the factory's, its clock
		// the table's own.
		expect(record.contracts.Game).toEqual({
			address: TABLE,
			abi: ['lobby'],
			startBlock: 1234,
			linkedData: {
				lobby: true,
				startTime: 0,
				cyclePolicy: 2,
				commitPhaseDuration: 60,
				revealPhaseDuration: 20,
			},
		});
		expect(
			record.contracts.Game_Implementation_Router_Simulation_Route,
		).toEqual({
			address: '0xlobbysim',
		});
		// Everything else is the world's.
		expect(record.contracts.Token).toBe(world.contracts.Token);
		expect(placementLobby.factory(world as never)).toBe(
			world.contracts.GameFactory,
		);
		expect(placementLobby.implementation(world as never)).toBe(
			world.contracts.GameLobbyImplementation,
		);
	});
});
