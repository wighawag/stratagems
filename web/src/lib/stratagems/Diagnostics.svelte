<script lang="ts">
	import {getAppContext, params} from '#lib';
	import {startDiagnostics} from './diagnostics';

	// A running commentary on the transitions that are over before they can be
	// described: a modal that flashes, a banner that comes and goes. One of the
	// game's overlays (`APP_OVERLAYS` of `./game.ts`), so `AcrossPages` mounts it
	// once for the whole session rather than per route, and renders nothing.
	//
	// Only with `?debug`. The subscriptions are cheap and `logs()` returns
	// no-ops for a namespace nobody enabled, but a subscription that exists only
	// to be thrown away is still a subscription. The logging switch itself is
	// the inline script in `src/app.html`, which runs before any module; see
	// #lib/game/core/diagnostics.js for the spelling and for why it watches from
	// outside instead of instrumenting `core/`.
	//
	// `./diagnostics` directly, never through `#app-specific`: this component is
	// listed BY that module, so importing it back would be a cycle.
	const context = getAppContext();
	$effect(() => (params.debug ? startDiagnostics(context) : undefined));
</script>
