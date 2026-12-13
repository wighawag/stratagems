import {describe, expect, it, vi, beforeEach} from 'vitest';
import {get, readable, writable} from 'svelte/store';

// The owner's side of the authorisation, which reads the connection: stated
// here as an account whose credential was minted at sign-in (a hosted one,
// signed in by email), the case this file is about.
vi.mock('#lib/ui/delegation/register-delegate.js', () => ({
	delegationAccountOf: () => ({canSignLive: false}),
	signsWithoutPrompt: () => false,
	fetchDelegation: vi.fn(async () => ({signature: '0x01', deadline: 1})),
	submitRegistration: vi.fn(async () => undefined),
}));

import {createAcquisition, stipendFor} from '#lib/game/acquire/index.js';
import {submitRegistration} from '#lib/ui/delegation/register-delegate.js';

const OWNER = '0x00000000000000000000000000000000000000aa' as const;
const KEY = '0x00000000000000000000000000000000000000bb' as const;
const SALE = '0x00000000000000000000000000000000000000cc' as const;
const PRICE = 10n;
const STIPEND = 3_000n;

/**
 * An email account in a browser with no wallet, on a chain with a faucet: it
 * cannot send, there is no wallet to pay with, and this browser holds a key of
 * the app's own. Found on conquest's demo: buying an avatar said "No way to pay
 * from this browser" while the faucet was right there.
 */
function hostedAccount(
	options: {
		keyBalance?: bigint;
		withdrawn?: boolean;
		fundSigner?: boolean;
	} = {},
) {
	let keyBalance = options.keyBalance ?? 0n;
	const sent: any[] = [];
	const client = {
		writeContract: vi.fn(async (request: any) => {
			sent.push(request);
			return '0xhash' as const;
		}),
	};
	const fundSigner = vi.fn(async (address: `0x${string}`) => {
		expect(address).toBe(KEY);
		keyBalance += 10n ** 16n;
		return {status: 'funded' as const, dispensed: 10n ** 16n};
	});
	const delegation = Object.assign(
		writable({
			step: 'Loaded' as const,
			allowed: false,
			withdrawn: options.withdrawn ?? false,
		}),
		{
			registry: {chainId: 1, address: SALE},
			update: vi.fn(async () => undefined),
		},
	);
	const paymentConnection = Object.assign(readable({wallets: []}), {
		disconnect: vi.fn(),
		ensureConnected: vi.fn(),
	});
	const deps = {
		accountData: {watchField: () => readable({})},
		connection: Object.assign(readable({step: 'SignedIn'}), {
			ensureConnected: vi.fn(async () => undefined),
		}),
		accountExecutor: readable({status: 'cannot-send' as const}),
		accountBalance: readable({step: 'Loaded', value: 0n}),
		gasFee: readable({step: 'Idle'}),
		balanceCheck: {
			ensureCanAfford: vi.fn(async (request: any) => request.contract),
		},
		deployments: readable({}),
		publicClient: {
			getBalance: vi.fn(async () => keyBalance),
			waitForTransactionReceipt: vi.fn(async () => ({status: 'success'})),
		},
		signerExecutor: readable({
			status: 'ready' as const,
			address: KEY,
			account: KEY,
			client,
		}),
		delegation,
		payment: {
			connection: paymentConnection,
			walletClient: {},
			publicClient: {},
		},
	};
	const acquisition = createAcquisition({
		deps: deps as never,
		acquisition: {
			address: SALE,
			functionName: 'purchase',
			price: PRICE,
			stipend: STIPEND,
			gas: 600_000n,
			request: ({owner, stipendTo, stipend}) => ({
				abi: [],
				args: [owner, stipendTo, stipend],
				value: PRICE + stipend,
			}),
		},
		owner: readable(OWNER),
		grant: {action: 'play your moves'},
		faucetCanFund: true,
		fundSigner: options.fundSigner === false ? undefined : fundSigner,
	});
	return {acquisition, sent, fundSigner, client};
}

describe('paying through the faucet, for an account that cannot send', () => {
	beforeEach(() => vi.mocked(submitRegistration).mockClear());

	it('offers the faucet instead of "no way to pay"', async () => {
		const {acquisition} = hostedAccount();
		await acquisition.buy();
		const state = get(acquisition);
		expect(state.step).toBe('ChoosingPayer');
		if (state.step !== 'ChoosingPayer') return;
		const faucet = state.methods.find((m) => m.id === 'faucet');
		expect(faucet?.available).toBe(true);
	});

	it('still has no way to pay when the app cannot fund its key', async () => {
		const {acquisition} = hostedAccount({fundSigner: false});
		await acquisition.buy();
		expect(get(acquisition).step).toBe('NoPaymentMethod');
	});

	it('closes the faucet route once the account withdrew this browser', async () => {
		// Only an owner-sent registration clears a withdrawal, so the key could
		// buy but never play: the same rule as the top-up flow's.
		const {acquisition} = hostedAccount({withdrawn: true});
		await acquisition.buy();
		const state = get(acquisition);
		const faucet =
			state.step === 'ChoosingPayer'
				? state.methods.find((m) => m.id === 'faucet')
				: undefined;
		expect(faucet?.available ?? false).toBe(false);
	});

	it('takes the credential, then asks for funds on a click, then the key buys and registers', async () => {
		const {acquisition, sent, fundSigner} = hostedAccount();
		await acquisition.buy();
		await acquisition.choose('faucet');

		// Consent first: the key is the payer, and the credential comes before
		// any claim, so one that is missing costs no faucet claim.
		const consent = get(acquisition);
		expect(consent.step).toBe('Consent');
		if (consent.step === 'Consent') {
			expect(consent.payer).toBe(KEY);
			// What the key pays: the price, with no stipend to itself.
			expect(consent.total).toBe(PRICE);
			expect(consent.viaFaucet).toBe(true);
		}
		await acquisition.confirmConsent();

		// The key holds nothing: the faucet is asked on a button of its own, so
		// its popup opens on a click.
		const funding = get(acquisition);
		expect(funding.step).toBe('Funding');
		expect(fundSigner).not.toHaveBeenCalled();
		expect(sent).toEqual([]);

		await acquisition.claim();
		expect(fundSigner).toHaveBeenCalledTimes(1);
		expect(sent).toHaveLength(1);
		// Bought FOR the owner, by the key, with no stipend to itself.
		expect(sent[0].account).toBe(KEY);
		expect(sent[0].args).toEqual([OWNER, undefined, 0n]);
		expect(sent[0].value).toBe(PRICE);
		expect(submitRegistration).toHaveBeenCalledTimes(1);
		expect(get(acquisition).step).toBe('Idle');
	});

	it('claims nothing when the key already holds enough', async () => {
		const {acquisition, sent, fundSigner} = hostedAccount({
			keyBalance: 10n ** 16n,
		});
		await acquisition.buy();
		await acquisition.choose('faucet');
		await acquisition.confirmConsent();
		expect(fundSigner).not.toHaveBeenCalled();
		expect(sent).toHaveLength(1);
	});

	it('stays on the funding step when the faucet is closed or refuses', async () => {
		const {acquisition, sent, fundSigner} = hostedAccount();
		await acquisition.buy();
		await acquisition.choose('faucet');
		await acquisition.confirmConsent();

		fundSigner.mockResolvedValueOnce({status: 'cancelled'} as never);
		await acquisition.claim();
		expect(get(acquisition).step).toBe('Funding');

		fundSigner.mockResolvedValueOnce({
			status: 'error',
			message: 'one claim a day',
			details: '',
		} as never);
		await acquisition.claim();
		const state = get(acquisition);
		expect(state.step).toBe('Funding');
		if (state.step === 'Funding')
			expect(state.error).toMatch(/one claim a day/);
		expect(sent).toEqual([]);
	});
});

describe('what the one transaction forwards, when the payer is the delegate', () => {
	it('forwards nothing to the payer itself', () => {
		expect(stipendFor({delegate: KEY, stipend: STIPEND, payer: KEY})).toEqual({
			stipendTo: undefined,
			stipend: 0n,
		});
		expect(stipendFor({delegate: KEY, stipend: STIPEND, payer: OWNER})).toEqual(
			{stipendTo: KEY, stipend: STIPEND},
		);
	});
});
