/**
 * The faucet, aimed at THIS BROWSER'S KEY: what the acquisition and the
 * tables lobby take as `fundSigner`.
 *
 * For an account that cannot send (a hosted one, signed in by email, in a
 * browser with no wallet) on a chain with a faucet: the faucet funds the key
 * the app holds for it, and the key pays for itself (`paymentMethods`'
 * `faucet` method, demo-fixes DF3). Undefined when the app has no faucet, so
 * neither caller offers the route.
 *
 * One function, so both callers aim the faucet the same way. Whether there
 * is a faucet is decided when this is called (the build's configuration); its
 * API and link are read at each claim, as `core/ui/faucet` does.
 */
import {faucetConfigured, type Faucet} from '#lib/core/ui/faucet/index.js';
import type {FaucetClaimDeps} from '#lib/core/ui/faucet/faucet-actions.js';
import {
	fundAddress,
	type FundPayerResult,
} from '#lib/ui/credits/get-credits.js';

export function signerFaucet(
	deps: FaucetClaimDeps,
	faucet: Faucet | undefined,
): ((address: `0x${string}`) => Promise<FundPayerResult>) | undefined {
	if (!faucet || !faucetConfigured(faucet)) return undefined;
	return (address) =>
		fundAddress(
			deps,
			{faucetApi: faucet.api(), faucetLink: faucet.link() ?? ''},
			address,
		);
}
