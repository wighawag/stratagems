import {defineEnvVars} from '@sveltejs/kit/env';

/**
 * The fuzd service the reference game's context schedules a turn's reveal
 * with (`./context.ts`), gathered by `src/env.ts`. Empty is the layer's
 * absence (R2): nothing is scheduled and the browser reveals as the phase
 * opens.
 *
 * STATIC, like every variable of this app, though it was read dynamically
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
});
