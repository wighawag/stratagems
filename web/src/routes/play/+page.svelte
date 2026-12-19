<!--
	THE GAME'S PAGE, at `/play/`: the world's game, and a table's at
	`/play/?game=<address>` (where the lobby sends one). The route is the
	framework's and what it shows is the game's, through `#app-specific/play`
	(the `imports` of web/package.json; the reference game's is
	`#lib/placement/ui/Play.svelte`), so a game names its own page there and
	edits no route. The offline world renders this page inside itself
	(`routes/offline/+page.svelte`), against its own chain.
-->
<script lang="ts">
	import DefaultHead from '#lib/metadata/DefaultHead.svelte';
	import Play from '#app-specific/play';
</script>

<DefaultHead />

<Play />
