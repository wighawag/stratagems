import deployToken from 'template-commit-reveal-contracts/deploy/001_deploy_token.js';
import deployGame from 'template-commit-reveal-contracts/deploy/010_deploy_game.js';
import deployStakeSale from 'template-commit-reveal-contracts/deploy/020_deploy_stake_sale.js';
import deployLobby from 'template-commit-reveal-contracts/deploy/030_deploy_lobby.js';

/**
 * WHAT AN EMBEDDED WORLD MUST DEPLOY for the app's context to work, and the
 * rocketh setup it deploys with, in ONE place, reached through
 * `#app-specific/test-world` (web/package.json) by every suite that boots a
 * world (`test/test-world-boundary.test.ts` holds that). A descendant that
 * replaces the app's contracts (its own contracts package, its own deploy
 * scripts) writes a module of its own with these three exports and points the
 * alias at it, so it edits no stem file. Its e2e twin is `MAIN_PAGE` of
 * `#app-specific/e2e`, whose `contract` names the same contract.
 *
 * HERE, THIS GAME'S CONTRACTS, at their default data (every contract the
 * app's records name, so the world's own check passes): the stem's
 * `embedded/world.test.ts` and `offline-world.test.ts` boot them and check the
 * world and its opener, not the game. The reference game's offline world
 * (`OFFLINE_DEPLOYMENT` of `#lib/placement/offline.js`, its scripts with the
 * data and accounts they need) is booted by its own
 * `test/lib/placement/embedded-world.test.ts`. A game below writes its own
 * module (its contracts package, its scripts, its contract the `Game`) and
 * points `#app-specific/test-world` at it.
 */
export {
	config,
	extensions,
} from 'template-commit-reveal-contracts/rocketh/config.js';

/** The deploy scripts a world runs, in order. */
export const APP_SCRIPTS = [
	{id: '001_deploy_token', module: deployToken},
	{id: '010_deploy_game', module: deployGame},
	{id: '020_deploy_stake_sale', module: deployStakeSale},
	{id: '030_deploy_lobby', module: deployLobby},
];

/** The deployment name of the contract the app's context reads. */
export const APP_CONTRACT = 'Game' as const;
