import {describe, expect, it} from 'vitest';
import {readable, writable} from 'svelte/store';
import {decodeFunctionData, encodeAbiParameters, keccak256} from 'viem';
import {
	buildChainedCommitment,
	buildCommitmentChain,
	chunkDueNext,
	NO_FURTHER_ACTIONS,
} from '#lib/game/core/commit-reveal/chain.js';
import {createCommitRevealContractAdapter} from '#lib/game/core/commit-reveal/adapter.js';
import {createMissedReveal} from '#lib/game/core/commit-reveal/missed-reveal.js';
import type {ActionEncoding} from '#lib/game/core/commit-reveal/contract.js';

/**
 * A CHUNK THAT IS NOT ONE LIST: a game whose reveal carries something beside
 * its counted actions (conquest: fleet actions, and messages in a turn's last
 * chunk that do not count against the chunk size; its ADR 0004).
 *
 * The turn is still ONE list of the game's actions everywhere in the framework
 * (the submission, its storage, the recovery check); the game's encoding says
 * which of them count toward a chunk and how a chunk's struct is assembled, and
 * the digest is `abi.encode(secret, thatStruct, furtherActions)`, computed here
 * by hand.
 */
type Fleet = {kind: 'fleet'; from: number; to: number; ships: bigint};
type Message = {kind: 'message'; recipient: bigint; text: string};
type Action = Fleet | Message;

const FLEET_COMPONENTS = [
	{name: 'from', type: 'uint32'},
	{name: 'to', type: 'uint32'},
	{name: 'ships', type: 'uint64'},
] as const;
const MESSAGE_COMPONENTS = [
	{name: 'recipient', type: 'uint256'},
	{name: 'text', type: 'string'},
] as const;
const CHUNK_COMPONENTS = [
	{name: 'actions', type: 'tuple[]', components: FLEET_COMPONENTS},
	{name: 'messages', type: 'tuple[]', components: MESSAGE_COMPONENTS},
] as const;

const asFleet = ({from, to, ships}: Fleet) => ({from, to, ships});
const asMessage = ({recipient, text}: Message) => ({recipient, text});

const TWO_LISTS: ActionEncoding<Action> = {
	chunk: {
		components: CHUNK_COMPONENTS,
		counts: (action) => action.kind === 'fleet',
		assemble: (counted, carried) => ({
			actions: (counted as Fleet[]).map(asFleet),
			messages: (carried as Message[]).map(asMessage),
		}),
	},
};

const SECRET =
	'0x00000000000000000000000000000000000000000000000000000000000000aa' as const;

const fleet = (n: number): Fleet => ({
	kind: 'fleet',
	from: n,
	to: n + 1,
	ships: BigInt(10 * n),
});
const message = (n: number): Message => ({
	kind: 'message',
	recipient: BigInt(n),
	text: `hello ${n}`,
});

/** The game's digest, written out by hand rather than through the module. */
function digest(
	fleets: readonly Fleet[],
	messages: readonly Message[],
	furtherActions: `0x${string}`,
): `0x${string}` {
	const encoded = encodeAbiParameters(
		[
			{type: 'bytes32'},
			{type: 'tuple', components: CHUNK_COMPONENTS},
			{type: 'bytes24'},
		],
		[
			SECRET,
			{actions: fleets.map(asFleet), messages: messages.map(asMessage)},
			furtherActions,
		],
	);
	return keccak256(encoded).slice(0, 50) as `0x${string}`;
}

describe('a chunk of two lists', () => {
	it('cuts by the counted actions only and carries the rest in the last chunk', () => {
		const turn: Action[] = [
			fleet(1),
			message(1),
			fleet(2),
			fleet(3),
			message(2),
		];
		const chain = buildCommitmentChain({
			actions: turn,
			secret: SECRET,
			actionsPerReveal: 2,
			encoding: TWO_LISTS,
		});
		expect(chain.map((chunk) => chunk.actions)).toEqual([
			[fleet(1), fleet(2)],
			[fleet(3)],
		]);
		expect(chain.map((chunk) => chunk.carried)).toEqual([
			[],
			[message(1), message(2)],
		]);

		const last = digest(
			[fleet(3)],
			[message(1), message(2)],
			NO_FURTHER_ACTIONS,
		);
		const first = digest([fleet(1), fleet(2)], [], last);
		expect(chain[1].hash).toBe(last);
		expect(chain[0].hash).toBe(first);
		expect(chain[0].furtherActions).toBe(last);
		expect(chain[1].value).toEqual({
			actions: [asFleet(fleet(3))],
			messages: [asMessage(message(1)), asMessage(message(2))],
		});
	});

	it('never lets the carried actions change the cut', () => {
		const turn: Action[] = [
			message(1),
			fleet(1),
			message(2),
			message(3),
			fleet(2),
			message(4),
			message(5),
		];
		const chain = buildCommitmentChain({
			actions: turn,
			secret: SECRET,
			actionsPerReveal: 2,
			encoding: TWO_LISTS,
		});
		expect(chain).toHaveLength(1);
		expect(chain[0].hash).toBe(
			digest(
				[fleet(1), fleet(2)],
				[1, 2, 3, 4, 5].map(message),
				NO_FURTHER_ACTIONS,
			),
		);
	});

	it('commits a turn of carried actions alone as one chunk with no counted action', () => {
		const {hash} = buildChainedCommitment({
			actions: [message(7)],
			secret: SECRET,
			actionsPerReveal: 2,
			encoding: TWO_LISTS,
		});
		expect(hash).toBe(digest([], [message(7)], NO_FURTHER_ACTIONS));
	});

	it('knows every head of its chain', () => {
		const chain = buildCommitmentChain({
			actions: [fleet(1), fleet(2), fleet(3), message(1)],
			secret: SECRET,
			actionsPerReveal: 1,
			encoding: TWO_LISTS,
		});
		expect(chain).toHaveLength(3);
		chain.forEach((chunk, i) =>
			expect(chunkDueNext(chain, chunk.hash)).toBe(i),
		);
	});
});

describe('a chunk of one list, as before', () => {
	it('sends the actions themselves and carries nothing', () => {
		const move: ActionEncoding = {
			components: [{name: 'position', type: 'uint64'}],
		};
		const actions = [{position: 1n}, {position: 2n}, {position: 3n}];
		const chain = buildCommitmentChain({
			actions,
			secret: SECRET,
			actionsPerReveal: 2,
			encoding: move,
		});
		expect(chain.map((chunk) => chunk.value)).toEqual([
			actions.slice(0, 2),
			actions.slice(2),
		]);
		expect(chain.map((chunk) => chunk.carried)).toEqual([[], []]);
	});
});

const TOKEN = 7n;
const SIGNER = '0x2222222222222222222222222222222222222222' as const;
const CHUNK_PARAM = {
	name: 'chunk',
	type: 'tuple',
	components: CHUNK_COMPONENTS,
} as const;
const ABI = [
	{
		type: 'function',
		name: 'reveal',
		stateMutability: 'payable',
		inputs: [
			{name: 'player', type: 'uint256'},
			CHUNK_PARAM,
			{name: 'secret', type: 'bytes32'},
			{name: 'furtherActions', type: 'bytes24'},
			{name: 'payee', type: 'address'},
		],
		outputs: [],
	},
	{
		type: 'function',
		name: 'acknowledgeMissedReveal',
		stateMutability: 'nonpayable',
		inputs: [
			{name: 'player', type: 'uint256'},
			CHUNK_PARAM,
			{name: 'secret', type: 'bytes32'},
			{name: 'furtherActions', type: 'bytes24'},
		],
		outputs: [],
	},
] as const;
const contract = {
	address: '0x00000000000000000000000000000000000000c0',
	abi: ABI,
} as never;

function fakeDeps(commitment?: {
	hash: `0x${string}`;
	cycleNumber: bigint;
	bond: bigint;
}) {
	const sends: {functionName: string; args: readonly unknown[]}[] = [];
	const deps = {
		connection: {ensureConnected: async () => {}} as never,
		signerExecutor: writable({
			status: 'ready',
			address: SIGNER,
			account: SIGNER,
			client: {
				writeContract: async (request: never) => {
					sends.push(request);
					return '0xtx' as `0x${string}`;
				},
			},
		}) as unknown as never,
		deployments: readable({}) as never,
		signerBalance: writable({step: 'Loaded', value: 10n ** 18n}) as never,
		publicClient: {
			readContract: async (request: {functionName: string}) => {
				if (request.functionName === 'getCommitment') return commitment;
				if (request.functionName === 'getCycleNumber') return [6n, false];
				throw new Error(`unexpected read ${request.functionName}`);
			},
			waitForTransactionReceipt: async () => ({status: 'success'}),
		} as never,
	};
	return {deps, sends};
}

const turn: Action[] = [fleet(1), message(1), fleet(2), fleet(3)];

function chainOf(actions: readonly Action[]) {
	return buildCommitmentChain({
		actions,
		secret: SECRET,
		actionsPerReveal: 2,
		encoding: TWO_LISTS,
	});
}

describe("the base's adapter, for a chunk of two lists", () => {
	function adapterFor(deps: ReturnType<typeof fakeDeps>['deps']) {
		return createCommitRevealContractAdapter<bigint, Action>({
			deps,
			contract,
			encoding: TWO_LISTS,
			onchainIdentity: (token) => token,
			actionsPerReveal: 2,
			gas: {commit: 11n, reveal: 22n},
			revealPhaseDuration: 10,
			bondFor: () => 1n,
		});
	}

	it("hands a scheduler each chunk's struct", () => {
		const chain = chainOf(turn);
		const transactions = adapterFor(fakeDeps().deps).revealTransactions!({
			identity: TOKEN,
			actions: turn,
			secret: SECRET,
		});
		expect(transactions).toHaveLength(2);
		transactions.forEach((transaction, i) => {
			const call = decodeFunctionData({abi: ABI, data: transaction.data});
			expect(call.functionName).toBe('reveal');
			expect(call.args?.[1]).toEqual(chain[i].value);
		});
		expect(
			decodeFunctionData({abi: ABI, data: transactions[1].data}).args?.[1],
		).toEqual({
			actions: [asFleet(fleet(3))],
			messages: [asMessage(message(1))],
		});
	});

	it("reveals each chunk's struct from the head the contract holds", async () => {
		const chain = chainOf(turn);
		const {deps, sends} = fakeDeps({
			hash: chain[0].hash,
			cycleNumber: 1n,
			bond: 1n,
		});
		await adapterFor(deps).reveal({
			identity: TOKEN,
			actions: turn,
			secret: SECRET,
			cycleNumber: 1,
		} as never);
		expect(sends.map((send) => send.args[1])).toEqual(
			chain.map((chunk) => chunk.value),
		);
	});
});

describe("the base's missed-reveal settlement, for a chunk of two lists", () => {
	it('shows each chunk as its struct and counts only the counted actions', async () => {
		const chain = chainOf(turn);
		const {deps, sends} = fakeDeps({
			hash: chain[0].hash,
			cycleNumber: 4n,
			bond: 100n,
		});
		const store = createMissedReveal<bigint, Action>({
			deps,
			contract,
			encoding: TWO_LISTS,
			onchainIdentity: (token) => token,
			actionsPerReveal: 2,
			penaltyFor: (count) => 5n * BigInt(count),
			identity: writable<bigint | undefined>(TOKEN),
			committedTurn: () => ({
				cycleNumber: 4,
				actions: turn,
				secret: SECRET,
				committed: true,
			}),
		});
		await store.check();
		// Three fleet actions, the message not counted.
		expect(store.value).toMatchObject({step: 'Blocked', forfeit: 15n});

		await store.acknowledge();
		expect(sends.map((send) => send.functionName)).toEqual([
			'acknowledgeMissedReveal',
			'acknowledgeMissedReveal',
		]);
		expect(sends.map((send) => send.args[1])).toEqual(
			chain.map((chunk) => chunk.value),
		);
	});
});
