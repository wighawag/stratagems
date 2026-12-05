/**
 * A2-8's GATE, IN THE BROWSER (step A2 of work/plans/join-template-commit-reveal.md):
 * a greedy decision on a board of 30 moves, its moves simulated by
 * `StratagemsSimulation` in a Worker, as the offline world's seats run it
 * (`#lib/game/simulation/index.js`'s default node in a browser). The board is played by
 * the contract's own code (`./board.ts`).
 *
 * THE BOUND IS RELATIVE TO THE MACHINE (2026-12-04, the human's choice): the
 * decision's median at most `DECISION_PER_REFERENCE` times a reference call timed
 * in the same Worker in the same run (one simulated move on its neighbourhood,
 * which is what a candidate costs a few of). The absolute 500 ms it asserted
 * before swung with the machine: on GitHub's runners the same tree measured a
 * median of 354 ms on one run and 453 to 533 ms on others, and 663 to 688 ms on a
 * loaded developer machine, where the ratio stayed at 42 to 46. What the gate is
 * for still fails it: doubling the candidates (a cap of 24 measured 82.3), or
 * scoring a candidate on the whole board rather than its neighbourhood (about 16
 * times a candidate's cost in node, `strategy.ts`, so a ratio in the hundreds).
 * What it no longer catches is the sandbox getting slower as a whole, since the
 * reference slows with it; the absolute figures are logged for that.
 */
import {describe, expect, it} from 'vitest';
import {zeroAddress} from 'viem';
import {Color} from 'stratagems-common';
import {Artifact_StratagemsSimulation as Simulation} from 'stratagems-contracts/artifacts/StratagemsSimulation.js';
import {seededRandom} from '#lib/game/core/strategy.js';
import {createBytecodeSandbox} from '#lib/game/simulation/index.js';
import type {StoredCell} from '#lib/stratagems/preview.js';
import {
	createStratagemsStrategy,
	GREEDY_CANDIDATES,
	within,
	type DecisionMeasure,
	type StratagemsSimulator,
} from '#lib/stratagems/strategy.js';
import {
	ALICE,
	BOB,
	boardAfter,
	CAROL,
	GEM,
	MAX_LIFE,
	type Played,
} from './board';
import {SIMULATION_CONFIG} from './simulation';

/** Measured 42.5 to 46.2 (see above); the margin is for a noisier machine. */
const DECISION_PER_REFERENCE = 70;

const NO_START = {owner: zeroAddress, cycle: 0, life: 0} as const;
const EMPTY = {
	lastCycleUpdate: 0,
	cycleWhenTokenIsAdded: 0,
	producingCycles: 0,
	color: 0,
	life: 0,
	delta: 0,
	enemyMap: 0,
	distribution: 0,
	stake: 0,
};

describe('a greedy decision in the browser (A2-8)', () => {
	it(`takes at most ${DECISION_PER_REFERENCE} reference calls, median, on a board of 30 moves`, async () => {
		let s = 7;
		const next = () => (
			(s = (s * 1103515245 + 12345) % 2147483648),
			s / 2147483648
		);
		const players = [
			[ALICE, Color.Blue],
			[BOB, Color.Red],
			[CAROL, Color.Green],
		] as const;
		const used = new Set<string>();
		const history: {cycle: number; moves: Played[]}[] = [];
		for (let c = 0; c < 10; c++) {
			const moves: Played[] = [];
			for (const [player, color] of players) {
				let x: number, y: number;
				do {
					x = Math.floor(next() * 13) - 6;
					y = Math.floor(next() * 13) - 6;
				} while (used.has(`${x},${y}`));
				used.add(`${x},${y}`);
				moves.push({player, x, y, color});
			}
			history.push({cycle: 10 + c, moves});
		}
		const played = await boardAfter(history, 20);
		const board = new Map<string, StoredCell>();
		for (const [key, cell] of Object.entries(played.data.cells)) {
			board.set(key, {
				position: BigInt(key),
				owner: (played.data.owners[key] ?? zeroAddress) as `0x${string}`,
				cell: {...cell},
				start: NO_START,
			});
		}

		// THE WORLD'S WAY: a sandbox whose node is a Worker
		const sandbox = createBytecodeSandbox({
			contracts: {
				simulation: {
					creationCode: Simulation.bytecode as `0x${string}`,
					abi: Simulation.abi,
					args: [SIMULATION_CONFIG],
				},
			},
		});
		const call = (functionName: 'resolveMoves' | 'poke', args: unknown[]) =>
			sandbox.call({
				contract: 'simulation',
				abi: Simulation.abi,
				functionName: functionName as never,
				args: args as never,
			}) as never;
		const simulator: StratagemsSimulator = {
			resolveMoves: (b, player, cycle, moves) =>
				call('resolveMoves', [[...b], player, cycle, [...moves]]),
			poke: (b, cycle, positions) =>
				call('poke', [[...b], cycle, [...positions]]),
		};
		const reference: number[] = [];
		const measures: DecisionMeasure[] = [];
		const strategy = createStratagemsStrategy({
			readBoard: async (positions) =>
				positions.map(
					(position) =>
						board.get(position.toString()) ?? {
							position,
							owner: zeroAddress,
							cell: EMPTY,
							start: NO_START,
						},
				),
			simulator,
			config: {maxLife: MAX_LIFE, numTokensPerGems: GEM},
			colorOf: () => Color.Blue,
			onDecided: (m) => measures.push(m),
		});
		try {
			// the first call starts the Worker and deploys: not a decision's cost
			await simulator.poke([], 1, []);
			// THE REFERENCE: one move on an empty cell beside a coloured one, on its neighbourhood
			const centre = [...board.keys()]
				.flatMap((key) => within(BigInt(key), 1))
				.find((position) => !board.has(position.toString()))!;
			const context = within(centre, 1)
				.map((position) => board.get(position.toString()))
				.filter((cell): cell is StoredCell => cell !== undefined);
			for (let i = 0; i < 21; i++) {
				const start = performance.now();
				await simulator.resolveMoves(context, ALICE, 20, [
					{position: centre, color: Color.Blue},
				]);
				reference.push(performance.now() - start);
			}
			for (let i = 0; i < 5; i++) {
				await strategy({
					identity: BigInt(ALICE),
					cycleNumber: 20,
					level: 'greedy',
					random: seededRandom({
						chainId: 31337,
						contract: zeroAddress,
						identity: BigInt(i),
						cycleNumber: 20,
					}),
					budget: {actionsAtMost: 1},
				});
			}
		} finally {
			sandbox.dispose();
		}
		const ms = measures.map((m) => m.ms).sort((a, b) => a - b);
		const referenceMs = reference.sort((a, b) => a - b)[10];
		const ratio = ms[2] / referenceMs;
		console.log(
			`greedy in the browser on 30 moves, ${GREEDY_CANDIDATES} candidates: ${ms.join(', ')} ms; reference ${referenceMs.toFixed(1)} ms; median ${ratio.toFixed(1)} references`,
		);
		expect(measures.every((m) => m.candidates === GREEDY_CANDIDATES)).toBe(
			true,
		);
		expect(ratio).toBeLessThanOrEqual(DECISION_PER_REFERENCE);
	}, 120_000);
});
