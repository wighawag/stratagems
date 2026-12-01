import {defineEnvVars} from '@sveltejs/kit/env';

/**
 * The two services stratagems' context reads (`./context.ts`), gathered by
 * `src/env.ts`: the fuzd service that reveals a turn (empty: the browser
 * reveals, the layer's absence) and where the indexer's published snapshots
 * are (empty: the board indexes from the chain).
 *
 * STATIC, like every variable of this app, though they were read dynamically
 * before SvelteKit 3. A static build fixes a dynamic public variable at build
 * time anyway (prerendered into `_app/env.js`), and Kit 3 makes the built
 * service worker `import` that file once any public variable is dynamic, which
 * a worker registered as a classic script (`core/service-worker`) cannot do.
 */
export const variables = defineEnvVars({
	PUBLIC_FUZD_URI: {
		public: true,
		static: true,
		description:
			"The fuzd service's URI (`//:<port>` for this page's host); empty schedules nothing.",
	},
	PUBLIC_SNAPSHOT_URI: {
		public: true,
		static: true,
		description:
			"Where the indexer's published snapshots are; empty indexes from the chain.",
	},
});
