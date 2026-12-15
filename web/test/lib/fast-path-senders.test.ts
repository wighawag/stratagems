import {describe, it, expect, afterEach} from 'vitest';
import {readable} from 'svelte/store';
import {
	createPublicClient,
	createWalletClient,
	custom,
	parseAbi,
	parseEther,
	type Chain,
} from 'viem';
import {privateKeyToAccount} from 'viem/accounts';
import {createNode} from 'webevm';
import {createTrackedWalletClient} from '@etherkit/viem-tx-tracker';
import {startEmbeddedNode, type EmbeddedNode} from '#lib/embedded/node.js';
import {createPlayedKeys} from '#lib/game/core/played.js';
import {createReserve} from '#lib/game/core/commit-reveal/reserve.js';

/**
 * THE REQUESTS A SEND COSTS ON THE CHAIN IN THE TAB, per sender of this
 * template, from the send until the sender holds the receipt, counted where
 * they reach webevm (the node factory is wrapped, under the provider every
 * sender is handed).
 *
 * The fast path (jolly-roger `main`'s `#lib/core/connection/fast-path.js`, which
 * the embedded node takes by default) makes each one the fill and the sync send,
 * and the sender's own wait for the receipt free. No sender was edited for it:
 * the seats (`played.ts`), the revealer, the offline table and the executor's
 * callers (`reserve.ts` here) all send and wait through the world's provider,
 * which is where it lives. Without it a send is three requests (fill, send,
 * receipt), each a round trip to the node's Worker in the app (8 to 14 ms on a
 * phone, conquest spike 11).
 *
 * NO GAME IN IT, on purpose: a plain node and one contract that answers every
 * call with a zero word, so a game below this template (its own contracts, its
 * own seats) inherits this file unchanged. What is counted is the senders'
 * plumbing, which is this template's; what a call does is the game's.
 */

const CHAIN_ID = 31337;
const SEAT_KEYS = [
	'0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
	'0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
] as const;
/** hardhat's account #1. */
const PLAYER_KEY =
	'0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d' as const;

/** Runtime code `PUSH1 32 PUSH1 0 RETURN`: every call answers a zero word. */
const ANSWERS_ZERO = '0x60206000f3';
/** Its init code: copy the five runtime bytes to memory and return them. */
const DEPLOY_ANSWERS_ZERO =
	`0x6005600c60003960056000f3${ANSWERS_ZERO.slice(2)}` as const;

const ABI = parseAbi([
	'function approve(address spender, uint256 amount) returns (bool)',
	'function withdrawFromReserve(uint256 amount)',
	'function getReserve(uint256 identity) view returns (uint256)',
	'function balanceOf(address owner) view returns (uint256)',
]);

let node: EmbeddedNode | undefined;
afterEach(async () => {
	await node?.dispose();
	node = undefined;
});

/** A node whose every request is logged where it reaches webevm, and the contract. */
async function countedNode(options: {fastPath?: boolean} = {}) {
	const log: string[] = [];
	const funded = [...SEAT_KEYS, PLAYER_KEY].map(
		(key) => privateKeyToAccount(key).address,
	);
	const started = await startEmbeddedNode({
		chainId: CHAIN_ID,
		initialBalances: Object.fromEntries(
			funded.map((address) => [address, parseEther('10')]),
		),
		...(options.fastPath === undefined ? {} : {fastPath: options.fastPath}),
		createNode: (async (nodeOptions) => {
			const inner = await createNode(nodeOptions);
			return new Proxy(inner, {
				get(target, property, receiver) {
					if (property === 'request') {
						return (args: {method: string}) => {
							log.push(args.method);
							return target.request(args as never);
						};
					}
					const value = Reflect.get(target, property, receiver);
					return typeof value === 'function' ? value.bind(target) : value;
				},
			});
		}) as typeof createNode,
	});
	node = started;
	const chain: Chain = {
		id: CHAIN_ID,
		name: 'test',
		nativeCurrency: {name: 'Ether', symbol: 'ETH', decimals: 18},
		rpcUrls: {default: {http: []}},
	};
	const transport = custom(started.provider as never);
	const reader = createPublicClient({chain, transport});
	// From a seat's key, so the player's first send below is a first send.
	const deployer = createWalletClient({
		account: privateKeyToAccount(SEAT_KEYS[0]),
		chain,
		transport,
	});
	const deployed = await reader.waitForTransactionReceipt({
		hash: await deployer.sendTransaction({data: DEPLOY_ANSWERS_ZERO}),
	});
	const address = deployed.contractAddress as `0x${string}`;
	return {node: started, log, chain, reader, contract: {address, abi: ABI}};
}

/** What each seat's send costs: `played.ts`'s `send`, counted. */
async function seatSends(options: {fastPath?: boolean} = {}) {
	const {node, log, chain, contract} = await countedNode(options);
	const keys = createPlayedKeys({provider: node.provider, chain, contract});
	const costs: string[][] = [];
	for (const key of [...SEAT_KEYS, ...SEAT_KEYS]) {
		const before = log.length;
		await keys.send(key, {
			functionName: 'approve',
			args: [contract.address, 1n],
		});
		costs.push(log.slice(before));
	}
	return costs;
}

describe('the fast path, per sender, on the chain in the tab', () => {
	it("a played seat's send: the fill and the sync send, its wait free", async () => {
		for (const requests of await seatSends()) {
			expect(requests).toEqual([
				'eth_fillTransaction',
				'eth_sendRawTransactionSync',
			]);
		}
	});

	it('the same sends without the fast path: three requests each', async () => {
		for (const requests of await seatSends({fastPath: false})) {
			expect(requests).toEqual([
				'eth_fillTransaction',
				'eth_sendRawTransaction',
				'eth_getTransactionReceipt',
			]);
		}
	});

	it("reserve.ts's withdraw, through a tracked client like the executor's", async () => {
		const {log, chain, reader, contract} = await countedNode();
		const account = privateKeyToAccount(PLAYER_KEY);
		const tracked = createTrackedWalletClient({populateMetadata: false}).using(
			createWalletClient({
				account,
				chain,
				transport: custom(node!.provider as never),
			}),
			reader,
		);

		// The window this counts: from the send to the receipt in hand.
		let start = -1;
		const windows: string[][] = [];
		const client = {
			writeContract: (request: never) => {
				start = log.length;
				return tracked.writeContract(request);
			},
		};
		const publicClient = new Proxy(reader, {
			get(target, property, receiver) {
				if (property === 'waitForTransactionReceipt') {
					return async (args: never) => {
						const receipt = await target.waitForTransactionReceipt(args);
						windows.push(log.slice(start));
						return receipt;
					};
				}
				return Reflect.get(target, property, receiver);
			},
		});

		const reserve = createReserve({
			deps: {
				connection: {ensureConnected: async () => {}},
				accountExecutor: readable({
					status: 'ready',
					address: account.address,
					account,
					client,
				}),
				// Hands the request on as it is: the fill is then the chain's.
				balanceCheck: {
					ensureCanAfford: async (options: {contract: unknown}) =>
						options.contract,
				},
				publicClient,
				account: readable(account.address),
				accountBalance: readable(undefined),
			} as never,
			contract,
			tokenAddress: contract.address,
			onchainIdentity: (identity: `0x${string}`) => BigInt(identity),
			identity: readable(account.address),
		});

		await reserve.withdraw(1n);
		await reserve.withdraw(1n);
		// The tracked client's first send reads the account's nonce once
		// (viem-tx-tracker asks for it before each send); from then on the
		// provider knows it.
		expect(windows).toEqual([
			[
				'eth_getTransactionCount',
				'eth_fillTransaction',
				'eth_sendRawTransactionSync',
			],
			['eth_fillTransaction', 'eth_sendRawTransactionSync'],
		]);
	});
});
