/**
 * STRATAGEMS, AS THE FRAMEWORK SEES IT: the module the `#app-specific` import
 * points at (the `imports` of web/package.json), exporting the names the template's own game
 * module (`src/lib/placement/game.ts`, omitted here) exports. The framework
 * reaches the game only through this file.
 *
 * The composition is `./context.ts` (step 6b of
 * work/plans/join-template-commit-reveal.md): stratagems on the template's
 * commit-reveal skeleton and its base's client.
 */
import type {Component} from 'svelte';
import type {TypedDeployments} from '#lib/deployments-store.js';
import type {ConnectionFlowViews} from '#lib/core/connection/connection-flow-state.js';
import type {GameContext} from './context';
import Diagnostics from './Diagnostics.svelte';

export {createGameContext as createAppContext, SIGNER_GRANT} from './context';

/**
 * What this game adds to the app context: every member of `GameContext` except
 * its lifecycle. `#lib/context/types.js` adds this to `Context`.
 */
export type AppMembers = Omit<GameContext, 'start'>;

/**
 * STRATAGEMS' TABLES (step L2): one game for a fixed set of players at an
 * address of its own, beside the persistent world. See `./table.ts`.
 */
export {stratagemsLobby as lobby} from './table';

/**
 * The game's app-wide components, mounted once for the session by
 * `context/AcrossPages.svelte` (jolly-roger's seam): here only the trace
 * `?debug` turns on (`./Diagnostics.svelte`, which renders nothing).
 */
export const APP_OVERLAYS: Component[] = [Diagnostics];

/**
 * The game's own views for the connection flow's modals (jolly-roger's seam,
 * the `views` of `ConnectionFlow`). None here: every modal is core's.
 */
export const CONNECTION_FLOW_VIEWS: ConnectionFlowViews = {};

/**
 * The contract that records who may act for whom (`UsingDelegation`): the
 * Stratagems router, through its `StratagemsDelegation` route.
 */
export function delegationRegistry(
	deployments: TypedDeployments,
): `0x${string}` {
	return deployments.contracts.Stratagems.address;
}

/**
 * The contract whose address scopes this browser's local operation records: the
 * Stratagems proxy, whose address is stable for the deployment's lifetime.
 */
export function operationScope(deployments: TypedDeployments): `0x${string}` {
	return deployments.contracts.Stratagems.address;
}

/**
 * The game's page, as the inherited chrome links to it: the navbar's link
 * (`name`) and the home page's link to the online game (`homeLink`), both to
 * `route`. jolly-roger's seam (`MAIN_PAGE` of its `context/app.ts`), so a
 * game that moves or renames its page does it here and edits no shared file.
 * The e2e suites name the same page in `MAIN_PAGE` of `web/e2e/routes.ts`.
 */
export const MAIN_PAGE = {
	name: 'Play',
	route: '/play/',
	homeLink: 'Online',
} as const;
