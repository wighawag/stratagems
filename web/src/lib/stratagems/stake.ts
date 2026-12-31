/**
 * What stratagems puts at stake, how a player gets it, and the words for it.
 *
 * GEMS IN THE RESERVE: a commitment bonds them, a missed reveal forfeits them
 * (one gem per committed move when the chunks are shown, the whole bond when
 * not), and each placement puts one on its cell. The reserve is the base's
 * (`#lib/game/core/commit-reveal/reserve.js`); the stake is acquired through the
 * template's rail (`#lib/game/acquire/index.js`) with `addToReserveAndFund`.
 *
 * ONE TRANSACTION, as the template's: `addToReserveAndFund` moves the gems from
 * the paying wallet into the player's reserve AND forwards the stipend to the
 * key this browser plays with, which then registers itself out of it (the
 * template's `StakeSale.purchase` does the same for its game). The deploy gives
 * the WORLD a global approval on TestTokens, so no `approve` precedes it there.
 *
 * AT A TABLE, AN ORDINARY ALLOWANCE (step L2, PL2-1): a table is an address
 * created by anyone, which no admin approves, so the rail approves the table
 * for exactly the stake, from whoever pays, before the call
 * (`Acquisition.allowance`), and skips it when the allowance already covers it.
 * Two transactions, as any ERC20 would need; a table should later take any.
 *
 * ONE DIFFERENCE FROM THE TEMPLATE'S: the payer must already hold gems. The
 * template's sale mints them for a price; here they come from the wallet, and
 * getting gems in the first place is the TestTokens claim, step 6c's.
 */
import type {Abi} from 'viem';
import {formatUnits, zeroAddress} from 'viem';
import type {TypedDeployments} from '#lib/core/connection/types.js';
import {acquisitionTotal, type Acquisition} from '#lib/game/acquire/index.js';
import {onchainIdentity} from '#lib/game/identity.js';
import type {StratagemsConfig} from './game-config';

/**
 * Gas to keep back when asking whether a payer can afford the deposit: the
 * stake with its stipend (`addToReserveAndFund`) measured 191,660 on a fork of
 * Base (step D, `contracts/scripts/dry-run-alpha2.ts`), so about 30% over it,
 * as the rail asks ("generously rounded"). For the dearest chain, though: 757,608
 * on Sepolia, since Ethereum's Glamsterdam upgrade.
 */
const DEPOSIT_GAS = 900_000n;

/** Gas kept back for the approval at a table, rounded up: 128,087, likewise. */
const APPROVAL_GAS = 140_000n;

export function createStakeAcquisition(params: {
	config: StratagemsConfig;
	deployments: TypedDeployments;
	/** At a table, which is paid by an allowance (see the header). */
	atTable?: boolean;
	/**
	 * What a seat stakes at a table, EXACTLY (step L4, L4-23: the contract
	 * refuses any other amount), once its options are read; the world's
	 * `stakeAmount` until then and everywhere else.
	 */
	stakeAmount?: () => bigint | undefined;
}): Acquisition {
	const {config, deployments} = params;
	const Stratagems = deployments.contracts.Stratagems;
	const amount = () => params.stakeAmount?.() ?? config.stakeAmount;
	return {
		address: Stratagems.address,
		functionName: 'addToReserveAndFund',
		price: 0n,
		get stipend() {
			return config.stipend;
		},
		gas: params.atTable ? DEPOSIT_GAS + APPROVAL_GAS : DEPOSIT_GAS,
		...(params.atTable
			? {
					allowance: {
						token: config.tokenAddress,
						// read when the stake is taken, which is after the table's
						// options are
						get amount() {
							return amount();
						},
					},
				}
			: {}),
		// `stipendTo` and `stipend` move together (the rail's `stipendFor`): with
		// no key to register, nothing is sent and the contract forwards nothing.
		request: ({owner, stipendTo, stipend}) => ({
			abi: Stratagems.abi as Abi,
			args: [onchainIdentity(owner), amount(), stipendTo ?? zeroAddress],
			value: acquisitionTotal({price: 0n, stipend}),
		}),
	};
}

/**
 * What this game needs at stake before a first move: a reserve to bond from.
 * `Unloaded` is not "no stake", or the gate would cover a playable board on
 * every load until the read lands.
 */
export function stakeNeeded(reserve: {
	step: string;
	amount?: bigint;
}): {step: 'stake'} | undefined {
	return reserve.step === 'Loaded' && reserve.amount === 0n
		? {step: 'stake'}
		: undefined;
}

/**
 * Whether the wallet holds too few gems for a stake, and how many it holds when
 * it does: the stake moves gems FROM the wallet (`addToReserveAndFund`'s
 * `transferFrom`), so pressing it short of them only buys a revert
 * (`NotEnoughTokens`). Undefined while the balance is unread, so the button is
 * not held back by a read that has not landed.
 */
export function walletShortOfStake(
	reserve: {step: string; tokenBalance?: bigint},
	stakeAmount: bigint,
): bigint | undefined {
	return reserve.step === 'Loaded' &&
		reserve.tokenBalance !== undefined &&
		reserve.tokenBalance < stakeAmount
		? reserve.tokenBalance
		: undefined;
}

/**
 * The stake's vocabulary, for the HUD. `native` is the chain's currency,
 * in which the stipend is paid: the button states everything the wallet is
 * about to be asked for, gems AND gas, since one that understates the charge is
 * worse than one with no number on it.
 */
export function stakeWords(
	config: StratagemsConfig,
	native: {symbol: string; decimals: number},
	/** At a table, what a seat stakes, once read (step L4). */
	stakeAmount?: () => bigint | undefined,
) {
	const stake = () => stakeAmount?.() ?? config.stakeAmount;
	const amount = (value: bigint): string =>
		`${formatUnits(value, config.currency.decimals)} gems`;
	return {
		amount,
		/** What one stake moves into the reserve, here. */
		stakeAmount: stake,

		notEnough: 'Not enough in your reserve to bond this turn.',

		walletShort(balance: bigint): string {
			return `Your wallet holds ${amount(balance)} and a stake takes ${amount(stake())}.`;
		},

		setup: {
			headline: 'Stake gems before you play',
			detail:
				'A commitment bonds gems from your reserve, and they are forfeit if you never reveal: that is what makes a commitment worth anything. One transaction moves gems from your wallet into a reserve in your name, which only you can withdraw, and funds the key this browser plays with.',
			action(): string {
				return config.stipend > 0n
					? `Stake ${amount(stake())} + ${formatUnits(config.stipend, native.decimals)} ${native.symbol} of gas`
					: `Stake ${amount(stake())}`;
			},
		},

		forfeited(forfeit: bigint): string {
			return `${amount(forfeit)} of your bond is forfeit, and you cannot commit again until you acknowledge it.`;
		},

		acquireExplanation:
			'One transaction moves gems into your reserve and funds the key this browser plays with. Whoever pays, the reserve belongs to your account, and only your account can ever withdraw it.',
	};
}
