// ----------------------------------------------------------------------------
// Typed Config
// ----------------------------------------------------------------------------
import type {
	EnhancedEnvironment,
	UnknownDeployments,
	UserConfig,
} from 'rocketh/types';

import {parseEther} from 'viem';
import {CLIENT_GAS} from '../deploy/.config/gas.js';

/**
 * What a credit stands for, a commit and a reveal step, on either side of the
 * Glamsterdam upgrade (see `.config/gas.ts`).
 */
const CREDITS_GAS = {
	creditsGasMultiplier: CLIENT_GAS.commitGas + CLIENT_GAS.revealGas,
	creditsGasMultiplierAfterGlamsterdam:
		CLIENT_GAS.commitGasAfterGlamsterdam + CLIENT_GAS.revealGasAfterGlamsterdam,
} as const;

export const config = {
	accounts: {
		deployer: {
			default: 0,
		},
		tokensBeneficiary: {
			default: 1,
		},
		timeOwner: {
			default: 0,
		},
	},
	// the deploy scripts branch on these tags (`deploy/.config`)
	environments: {
		// the local dev node (`pnpm node:local`)
		localhost: {
			chain: 31337,
		},
		alpha1: {
			chain: 8453,
			overrides: {tags: ['mainnet']},
		},
		base: {
			chain: 8453,
			overrides: {tags: ['mainnet']},
		},
		// THE NEW DEPLOYMENT (step D of work/plans/join-template-commit-reveal.md):
		// the contracts on the commit-reveal base, on Base, beside alpha1's
		// records, with fresh tokens, a test-gems distributor and alpha1's day-long
		// cycle. `alpha1` and `base` above are history.
		alpha2: {
			chain: 8453,
			overrides: {tags: ['mainnet']},
		},
		// A BOX ON THE LAN (step L2, PL2-8): the user's `ethereum-lan-node`, geth
		// in dev mode with a block every 2 s, chain 19216801. Deployed from the
		// user's machine with `ETH_NODE_URI_lan` and `MNEMONIC_lan` (the box's
		// genesis funds the `test ... junk` mnemonic). DETERMINISTIC, through the
		// CREATE2 proxy the box predeploys, so a static build's addresses hold on
		// every box and after every reset of its chain.
		lan: {
			chain: 19216801,
			overrides: {tags: ['deterministic']},
		},
	},
	chains: {
		// The local chain (`pnpm node:local`, the e2e), with the two properties the
		// template's client prices the browser's key with, exported with the
		// deployments and read by the web app (as the template's config declares
		// them): `expectedWorstGasPrice` sizes the gas stipend the stake forwards
		// to the key (`addToReserveAndFund`), and `creditsGasMultiplier`, the gas of
		// one commit plus one reveal step, shows the key's balance as moves left
		// rather than as ether. A live chain declares its own at step D.
		31337: {
			properties: {
				expectedWorstGasPrice: parseEther('1', 'gwei'),
				...CREDITS_GAS,
				supportsSendRawTransactionSync: false,
			},
		},
		// THE LAN BOX (`lan` above). The app reaches its node same-host
		// (`web/.env.lan`); this url is what a laptop on the box's hotspot names it.
		// A reset of the box keeps its genesis, so the records on disk outlive the
		// chain and must be deleted by hand (README, "On an ethereum-lan-node box").
		19216801: {
			info: {
				id: 19216801,
				name: 'Ethereum LAN node',
				nativeCurrency: {name: 'Ether', symbol: 'ETH', decimals: 18},
				rpcUrls: {default: {http: ['http://ethereum.lan:8545']}},
			},
			deleteDeploymentsIfDifferentGenesisHash: true,
			properties: {
				// The box's genesis starts the base fee at 1 gwei
				// (`baseFeePerGas` 0x3b9aca00 in ethereum-lan-node's
				// nix/genesis.json), and on a quiet dev chain it only falls from
				// there, so 1 gwei is the worst it charges. WITHOUT IT the chain
				// falls back on `defaultChainProperties`, a thousandth of a gwei:
				// credits were priced a million times too cheap and a purchase's
				// stipend for the playing key came to almost nothing, so the key
				// could not even authorise itself (measured in reveal-or-die's
				// LAN rehearsal, 2026-11-04).
				//
				// stratagems had 0.01 gwei here from step L2, where a geth dev chain
				// that had run a while showed a base fee of a few wei; a fresh box
				// starts at 1 gwei (step L3, L3-17 of
				// work/plans/join-template-commit-reveal.md). At 1 gwei the stake's
				// stipend is about 0.717 ETH, inside the box faucet's 1 ETH claim. On a
				// box that has taken the Glamsterdam upgrade it is about 1.93 ETH, which
				// is more than one claim.
				expectedWorstGasPrice: parseEther('1', 'gwei'),
				...CREDITS_GAS,
				supportsSendRawTransactionSync: false,
			},
		},
		// Base (step D, PD6): the base fee sat at 0.005 gwei in every one of 1,024
		// blocks measured on 2026-10-30, the 99th-percentile tip reaching 3.2 gwei
		// in a spike. 0.02 gwei is four times the base fee: it sizes the stake's
		// stipend (`signerStipend`: this price x (commitGas + revealGas) x 100 turns,
		// 0.0143 ETH, and 0.0386 once Base takes the Glamsterdam upgrade) and is the most fuzd is authorised to pay per gas for a
		// scheduled reveal. A spike above it leaves fuzd's reveal waiting, which the
		// browser's fallback at half the reveal phase covers.
		8453: {
			properties: {
				expectedWorstGasPrice: parseEther('0.02', 'gwei'),
				...CREDITS_GAS,
				supportsSendRawTransactionSync: false,
			},
		},
	},
	data: {},
} as const satisfies UserConfig;

// ----------------------------------------------------------------------------
// Imports and configure the extensions the deploy scripts use
// ----------------------------------------------------------------------------
// deploy
import * as deployExtension from '@rocketh/deploy';
// read, execute
import * as readExecuteExtension from '@rocketh/read-execute';
// deployViaProxy
import * as deployProxyExtension from '@rocketh/proxy';
// deployViaRouter
import * as deployRouterExtension from '@rocketh/router';
// viem clients and contracts
import * as viemExtension from '@rocketh/viem';

const extensions = {
	...deployExtension,
	...readExecuteExtension,
	...deployProxyExtension,
	...deployRouterExtension,
	...viemExtension,
};
export {extensions};

type Extensions = typeof extensions;
type Accounts = typeof config.accounts;
type Data = typeof config.data;
type Environment = EnhancedEnvironment<
	Accounts,
	Data,
	UnknownDeployments,
	Extensions
>;

export type {Extensions, Accounts, Data, Environment};
