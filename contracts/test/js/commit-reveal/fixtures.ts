import {encodeAbiParameters, keccak256, zeroAddress} from 'viem';
import {EthereumProvider} from 'hardhat/types/providers';
import {
	artifacts,
	loadAndExecuteDeploymentsFromFiles,
} from '../../../rocketh/environment.js';

/**
 * THE BASE'S OWN FIXTURES: what a suite of the commit-reveal base plays
 * through, on the base's stub game for cycles and tables
 * (`src/commit-reveal/test/CommitRevealTableStubGame.sol`), with no game's
 * contracts, deploy scripts or test utilities in it.
 *
 * So a game that replaces the reference game keeps the base's suites
 * (`CommitReveal*.test.ts`, `CyclePolicy.test.ts`) while omitting the
 * reference game's (`utils/index.ts` and the suites that play through it).
 * `commit-reveal-boundary.test.ts` holds that line.
 */

type DeploymentEnvironment = Awaited<
	ReturnType<typeof loadAndExecuteDeploymentsFromFiles>
>;

/** The stub's action: an order for some quantity of a kind. */
export type Order = {kind: number; quantity: bigint};

/** One reveal transaction's worth of a turn, and what it promises after it. */
export type OrderChunk = {orders: Order[]; furtherActions: `0x${string}`};

/** `bytes24(0)`: what a chunk carries when there is nothing after it. */
export const NO_FURTHER_ACTIONS =
	'0x000000000000000000000000000000000000000000000000' as const;

/**
 * The stub's hash chain, written out rather than asked of the contract: the
 * base's one encoding, `bytes24(keccak256(abi.encode(secret, orders,
 * furtherActions)))`, computed from the last chunk backwards.
 */
export function orderChain(
	orders: readonly Order[],
	secret: `0x${string}`,
	actionsPerReveal: number,
): {head: `0x${string}`; chunks: OrderChunk[]} {
	const split: Order[][] = [];
	for (let i = 0; i < orders.length; i += actionsPerReveal) {
		split.push(orders.slice(i, i + actionsPerReveal));
	}
	if (split.length === 0) split.push([]);
	const chunks: OrderChunk[] = [];
	let next: `0x${string}` = NO_FURTHER_ACTIONS;
	for (let i = split.length - 1; i >= 0; i--) {
		chunks.unshift({orders: split[i], furtherActions: next});
		const encoded = encodeAbiParameters(
			[
				{type: 'bytes32'},
				{
					type: 'tuple[]',
					components: [
						{name: 'kind', type: 'uint8'},
						{name: 'quantity', type: 'uint64'},
					],
				},
				{type: 'bytes24'},
			],
			[secret, split[i], next],
		);
		next = keccak256(encoded).slice(0, 50) as `0x${string}`;
	}
	return {head: next, chunks};
}

/** How the cycle advances: the base's enum, by value. */
export const CYCLE_POLICY = {
	Timed: 0,
	Manual: 1,
	TimedWithEarlyAdvance: 2,
} as const;

export type CyclePolicy = (typeof CYCLE_POLICY)[keyof typeof CYCLE_POLICY];

/**
 * The cycle arithmetic, in the client's terms, for a clock whose anchor has
 * not moved. It exists twice on purpose: a test that agreed with the contract
 * by asking it would assert nothing.
 */
export function cycleClock(config: {
	startTime: number;
	commitPhaseDuration: number;
	revealPhaseDuration: number;
}) {
	const cycleDuration = config.commitPhaseDuration + config.revealPhaseDuration;
	return {
		cycleDuration,
		getCycleNumber(time: number): {cycleNumber: number; commiting: boolean} {
			const timePassed = time - config.startTime;
			const cycleNumber = Math.floor(timePassed / cycleDuration) + 2;
			return {
				cycleNumber,
				commiting:
					timePassed - (cycleNumber - 2) * cycleDuration <
					config.commitPhaseDuration,
			};
		},
		cycleStartTime(cycleNumber: number): number {
			return config.startTime + (cycleNumber - 2) * cycleDuration;
		},
		revealStartTime(cycleNumber: number): number {
			return (
				config.startTime +
				(cycleNumber - 2) * cycleDuration +
				config.commitPhaseDuration
			);
		},
	};
}

/** The identity an account plays as on the stub: the account itself. */
export function idOf(account: `0x${string}`): bigint {
	return BigInt(account);
}

/**
 * Every deployment gets a name of its own: the fixture is memoised by
 * `loadFixture` and the chain rolled back between tests, so a repeated name
 * would find the record of a contract that no longer exists.
 */
let deploymentSequence = 0;

/** The stub game's constructor config, as `CommitRevealConfig`. */
export type StubConfig = {
	cyclePolicy: CyclePolicy;
	commitPhaseDuration: bigint;
	revealPhaseDuration: bigint;
	startTime?: bigint;
	actionsPerReveal?: bigint;
	clockPerTable?: boolean;
};

function configOf(options: StubConfig) {
	return {
		startTime: options.startTime ?? 0n,
		commitPhaseDuration: options.commitPhaseDuration,
		revealPhaseDuration: options.revealPhaseDuration,
		time: zeroAddress,
		actionsPerReveal: options.actionsPerReveal ?? 4n,
		cyclePolicy: options.cyclePolicy,
		clockPerTable: options.clockPerTable ?? false,
	};
}

/** Deploy the stub game, with open entry, on the clock `options` names. */
export async function deployStubGame(
	env: DeploymentEnvironment,
	options: StubConfig,
) {
	deploymentSequence++;
	return env.deploy(`CommitRevealTableStubGame_${deploymentSequence}`, {
		account: env.namedAccounts.deployer,
		artifact: artifacts.CommitRevealTableStubGame,
		args: [configOf(options)],
	});
}

/**
 * Deploy the stub's lobby implementation (`clockPerTable`, every clock field
 * zero: the clock is each table's) and a factory that clones it per table.
 */
export async function deployStubTables(env: DeploymentEnvironment) {
	deploymentSequence++;
	const Implementation = await env.deploy(
		`CommitRevealTableStubImplementation_${deploymentSequence}`,
		{
			account: env.namedAccounts.deployer,
			artifact: artifacts.CommitRevealTableStubGame,
			args: [
				configOf({
					cyclePolicy: CYCLE_POLICY.Timed,
					commitPhaseDuration: 0n,
					revealPhaseDuration: 0n,
					clockPerTable: true,
				}),
			],
		},
	);
	const Factory = await env.deploy(
		`CommitRevealTableStubFactory_${deploymentSequence}`,
		{
			account: env.namedAccounts.deployer,
			artifact: artifacts.CommitRevealGameFactory,
			args: [Implementation.address],
		},
	);
	return {Implementation, Factory};
}

/** An environment, and the chain's clock to move it by. */
export function setupBaseFixtures(provider: EthereumProvider) {
	return {
		async deployBase() {
			const env = await loadAndExecuteDeploymentsFromFiles({provider});

			async function advanceToTime(time: number, mine?: boolean) {
				await provider.request({
					method: 'evm_setNextBlockTimestamp',
					params: [time],
				});
				if (mine) {
					await provider.request({method: 'evm_mine'});
				}
			}

			async function getTimestamp(): Promise<number> {
				const block = (await provider.request({
					method: 'eth_getBlockByNumber',
					params: ['latest', false],
				})) as {timestamp: string};
				return Number(block.timestamp);
			}

			return {
				env,
				advanceToTime,
				getTimestamp,
				namedAccounts: env.namedAccounts,
				unnamedAccounts: env.unnamedAccounts as `0x${string}`[],
			};
		},
	};
}
