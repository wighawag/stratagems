<!--
	PLAY OFFLINE: the same game, against a chain inside this tab.

	THE ROUTE IS THE CHOOSING AND NOTHING ELSE. Booting a chain, running this
	game's own deploy scripts on it, declaring the manual cycle policy and
	handing the player their stake all live in `#app-specific/offline`, which is in turn
	composition over `#lib/embedded/index.js`. Nothing world-building belongs in a route:
	a descendant of this template deletes the routes it inherits, and would throw
	it away.

	THE GAME COMPONENT IS IMPORTED RATHER THAN COPIED, and that is the whole
	claim a world makes: the same page, against a different chain, without
	knowing there is more than one. A second copy would prove nothing - and
	`routes/play/+page.svelte` must stay byte-identical across every branch of
	this template, so it could not have been edited to know about this anyway.

	THE LOBBY IS THE SAME STORY ONE STEP EARLIER. How many seats are at the
	table is a decision, and it has to be taken before the world boots, because
	what enrols a player is being given this game's stake while the world is
	being built. All of that reasoning is `#lib/game/lobby`'s, wired to this world
	by `#lib/offline-lobby.js`, and none of it is here: this file renders a number, a set of choices and two presses. It
	knows nothing about what a seat HOLDS, which is what keeps it one git object
	across every branch of this template.

	ARRIVING IS ASKED, RELOADING IS NOT. A visit to a browser that holds a game
	is offered continuing it or a new one; `?continue` resumes it without asking,
	and this route rewrites its URL to that, in place, once a table is settled.
	The rule is `#lib/game/lobby/arrival.js`'s; this reads the URL and rewrites it.

	AND SO IS THE CHROME, which is what `+page.ts` beside this file declares. The
	strip that used to be the first element below carried this world's facts and an
	apology for the navbar above it; both are now the CHROME of this surface
	(`#lib/offline-chrome.js`), rendered by the layout in the slots the app's navbar
	and bars occupy everywhere else. Two things follow, and the second is the point.
	The apology is gone because it is no longer true: what is above this page is
	this world's own bar, not the app's. And the board below is now the whole
	content region, because a bar is chrome and the shell shrinks the region by
	exactly its height - where a strip inside the region was a second thing
	computing the same pixels.
-->
<script lang="ts">
	import {onMount, untrack} from 'svelte';
	import {goto} from '$app/navigation';
	import {page} from '$app/state';
	import {isContinueRequested, withContinue} from '#lib/game/lobby/arrival.js';
	import DefaultHead from '../../lib/metadata/DefaultHead.svelte';
	import Context from '#lib/context/Context.svelte';
	import {Spinner} from '#lib/shadcn/ui/spinner/index.js';
	import {offlineWorld} from '#app-specific/offline';
	import {
		FEWEST_TABLE_CYCLES,
		MOST_TABLE_CYCLES,
	} from '#lib/game/lobby/table.js';
	import TableOptionFields from '#lib/game/lobby/ui/TableOptionFields.svelte';
	import {
		THE_KEY_THIS_BROWSER_PLAYS_WITH,
		offlineLobby,
		offlineWorldClaim,
		takeTheWorldOver,
	} from '#lib/offline-lobby.js';
	import {route} from '#lib';
	import WorldInAnotherTab from '#lib/ui/embedded-chain/WorldInAnotherTab.svelte';
	import {Button} from '#lib/shadcn/ui/button/index.js';
	import InWorld from '#lib/context/InWorld.svelte';
	import Play from '../play/+page.svelte';
	import {hotseat} from '#lib/game/lobby/hotseat.js';
	import Handover from '#lib/game/lobby/ui/Handover.svelte';
	import OfflineWorldFailed from '#lib/ui/offline-world/OfflineWorldFailed.svelte';
	import {offlineWorldExits, tryTheWorldAgain} from '#lib/offline-exits.js';

	// ARRIVING OR RELOADING, said by the URL: `?continue` resumes the world
	// here, any other visit to a browser that holds one is offered the choice.
	// The rule is `#lib/game/lobby/arrival.js`'s; this reads the URL and, once a
	// table is settled (continued, or sat down at), rewrites it IN PLACE to ask
	// to continue, so every reload after it resumes without asking.
	onMount(() => {
		void offlineLobby.enter({
			continueRequested: isContinueRequested(location.search),
		});
	});
	$effect(() => {
		if ($offlineLobby.step !== 'Sat') return;
		const next = withContinue(location.href);
		// Driven by the step only: the state is carried, not watched. Kit 3's
		// shallow `goto` (its deprecated `replaceState`'s replacement) awaits the
		// router before rewriting the entry, which nothing here waits for.
		if (next)
			void goto(next, {
				shallow: true,
				replace: true,
				state: untrack(() => page.state),
			});
	});

	/** Asking before a new game throws the saved one away: UI state only. */
	let confirmingNewGame = $state(false);

	/** A level's label, for the seat list: presentational only. */
	const levelLabel = (id: string) =>
		$offlineLobby.levelChoices.find((level) => level.id === id)?.label ?? id;
</script>

<DefaultHead title={'Play Offline - a chain in this tab'} />

<!-- Who is at the table: the setup's and the saved game's. -->
{#snippet seatList()}
	<ul
		class="mx-auto mt-4 flex max-w-md flex-wrap justify-center gap-2 text-xs text-muted-foreground"
	>
		{#each $offlineLobby.table as seat, index (index)}
			<li class="rounded-md border border-muted-foreground/30 px-2 py-1">
				{seat.occupant.kind === 'you'
					? 'You'
					: seat.occupant.kind === 'local-human'
						? `Player ${seat.occupant.account + 1}`
						: 'level' in seat.occupant && seat.occupant.level
							? `The world (${levelLabel(seat.occupant.level)})`
							: 'The world'}
			</li>
		{/each}
	</ul>
{/snippet}

<!-- ONE TAB PER WORLD, AND IT IS DECIDED ABOVE THE WORLD. While another tab has
     this world, or while this tab is handing it to one, the world's branch must
     not render: unmounting it is what stops its context and its seats before the
     world is let go of. The rule is `#lib/embedded/claim.js`'s and the lobby takes
     the claim (`#lib/offline-lobby.js`); this renders the answer, in this game's
     word: a player knows it as a world, where the component's default, "test
     chain", is a demo's (jolly-roger QA F8). -->
{#if $offlineWorldClaim.step === 'Refused' || $offlineWorldClaim.step === 'Waiting' || $offlineWorldClaim.step === 'LettingGo'}
	<WorldInAnotherTab
		claim={offlineWorldClaim}
		onTakeOver={() => void takeTheWorldOver()}
		home={route('/')}
		name="world"
	/>
{:else if $offlineWorld.step === 'Ready'}
	<!-- A NESTED PROVIDER, which is the whole mechanism in one element.
	     `setAppContext` is svelte's `setContext`, so this shadows the app's context
	     for THIS SUBTREE only: the game below runs against the chain in the tab,
	     while the app's own context goes on describing the remote chain everywhere
	     else.

	     THE CHROME USED TO BE A KNOWN GAP AND IS NOW A DECLARED CHOICE. It is
	     rendered by `+layout.svelte`, outside every route subtree, so it cannot see
	     the context provided here - which is why this surface supplies its own
	     instead of asking the app's to describe a world it cannot reach. What goes
	     up there, and why an account, a connection state and a credits figure are
	     ABSENT rather than blank, is `#lib/offline-chrome.js`; the mechanism and the
	     test that decides which case a surface is in are jolly-roger's
	     `#lib/ui/chrome.js` and its ADR-0009.

	     NO CONNECTION FLOW, AND THAT IS THE POINT RATHER THAN AN OMISSION. A
	     flow exists to relay a wallet's questions - which wallet, which account,
	     approve this - and a wallet this world GENERATED has none: one wallet,
	     one account, and it signs without asking. Mounting one produces modals
	     that flash past describing decisions nobody is making. The rule the two
	     states give between them: a nested world using the PLAYER's wallet needs
	     its own flow, and one that brings its own must not have it. -->
	<!-- THE WHOLE REGION IS THE GAME. This world's own bar took the strip's place
	     and is CHROME now, so there is nothing to subtract here: the shell's content
	     region is already the viewport minus this world's navbar and bar, and `Play`
	     asks for `h-full` and means it, exactly as it does online. That is what
	     ADR-0007 (jolly-roger) exists for, and the reason this route spells no
	     height of its own. -->
	<!-- THE WORLD IS UP, said by the route rather than by its chrome: a game
	     may declare no chrome at all (`OFFLINE_CHROME`), and the suites still
	     need to know the world booted and which one it is. `contents`, so the
	     handle adds no box and the game below keeps the whole region. -->
	<div
		class="contents"
		data-offline-world
		data-chain-id={String($offlineWorld.world.chainId)}
	>
		<Context context={$offlineWorld.context}>
			<!-- HOTSEAT: while the device changes hands the handover REPLACES the
		     game rather than covering it, so nothing of the previous person's
		     turn stays mounted. The context stays, because the world keeps
		     running underneath (its seats, its advance, the revealer). A world
		     with one person at it never sets a hotseat, and this is `Play`. -->
			{#if $hotseat.step === 'Inactive' || $hotseat.step === 'Playing'}
				<Play />
			{:else}
				<Handover current={$hotseat} onBegin={() => void hotseat.begin()} />
			{/if}
			<!-- The app's own overlays, bound to THIS world. Without them the flows this
		     game opens (authorising the browser's key, topping it up) drive stores
		     nothing on screen is reading, and the button appears to do nothing. See
		     the file for what is deliberately not in it. -->
			<InWorld />
		</Context>
	</div>
{:else if $offlineLobby.step === 'Saved'}
	<!-- AN ARRIVAL AT A BROWSER THAT HOLDS A GAME: continue it, or start a new
	     one. Continuing is the primary action; a new game throws the saved one
	     away, so it asks first. The lobby's state describes the saved game. -->
	<div class="container mx-auto max-w-2xl px-4 py-24 text-center">
		<h1 class="text-lg font-semibold">You have a game in this browser</h1>
		<p
			class="mx-auto mt-2 max-w-md text-sm text-muted-foreground"
			data-testid="saved-game"
		>
			{$offlineLobby.mode === 'table'
				? `A table of ${$offlineLobby.seats} seats, playing ${$offlineLobby.cycles} cycles.`
				: `The world, with ${$offlineLobby.seats} seats.`}
		</p>
		{@render seatList()}
		{#if confirmingNewGame}
			<p class="mx-auto mt-6 max-w-md text-sm" data-testid="confirm-new-game">
				A new game throws this one away, and it cannot be got back.
			</p>
			<div class="mt-4 flex flex-wrap justify-center gap-2">
				<Button
					variant="destructive"
					data-testid="discard-saved-game"
					onclick={() => offlineLobby.startANewGame()}
					>Throw it away and start a new game</Button
				>
				<Button
					variant="outline"
					data-testid="keep-saved-game"
					onclick={() => (confirmingNewGame = false)}>Keep it</Button
				>
			</div>
		{:else}
			<div class="mt-6 flex flex-wrap justify-center gap-2">
				<Button
					data-testid="continue-saved-game"
					onclick={() => offlineLobby.continueTheSavedGame()}>Continue</Button
				>
				<Button
					variant="outline"
					data-testid="new-game"
					onclick={() => (confirmingNewGame = true)}>New game</Button
				>
			</div>
		{/if}
	</div>
{:else if $offlineLobby.step === 'Choosing'}
	<!-- THE CHOICE, AND IT IS THE ONLY ONE. A seat has an occupant, and today an
	     occupant is you or the world; how many there are is the whole of what a
	     player decides here. Which is why this renders a count and a table and
	     asks the lobby for both. -->
	<div class="container mx-auto max-w-2xl px-4 py-24 text-center">
		{#if $offlineLobby.modeChoices.length > 1}
			<!-- A TABLE OR THE WORLD, when this game's world can play its tables:
			     a table first. Asked only when there is a choice. -->
			<h1 class="text-lg font-semibold">A table or the world?</h1>
			<div class="mt-4 flex flex-wrap justify-center gap-2">
				{#each $offlineLobby.modeChoices as mode (mode)}
					<Button
						size="sm"
						variant={mode === $offlineLobby.mode ? 'default' : 'outline'}
						data-testid={`mode-${mode}`}
						onclick={() => offlineLobby.chooseMode(mode)}
						>{mode === 'table' ? 'A table' : 'The world'}</Button
					>
				{/each}
			</div>
			<p class="mx-auto mt-2 max-w-md text-xs text-muted-foreground">
				{$offlineLobby.mode === 'table'
					? 'A table plays the number of cycles you choose, then ends.'
					: 'The world never ends: play it for as long as you like.'}
			</p>
		{/if}
		<h1
			class={$offlineLobby.modeChoices.length > 1
				? 'mt-8 text-lg font-semibold'
				: 'text-lg font-semibold'}
		>
			How many at the table?
		</h1>
		<p class="mx-auto mt-2 max-w-md text-sm text-muted-foreground">
			A chain will be created in this browser and this game's own deploy scripts
			run against it. Every seat is given a stake, which is what makes the cycle
			wait for them. Nothing leaves the tab.
		</p>
		<div class="mt-6 flex flex-wrap justify-center gap-2">
			{#each $offlineLobby.seatChoices as choice (choice)}
				<Button
					size="sm"
					variant={choice === $offlineLobby.seats ? 'default' : 'outline'}
					data-testid={`seats-${choice}`}
					onclick={() => offlineLobby.chooseSeats(choice)}>{choice}</Button
				>
			{/each}
		</div>
		{#if $offlineLobby.mode === 'table'}
			<!-- A TABLE'S OWN CHOICES: how many cycles it plays, and the game's
			     options, asked as the online lobby asks them. -->
			<label class="mt-6 block text-sm font-medium" for="table-cycles"
				>How many cycles? <span class="font-normal text-muted-foreground"
					>({FEWEST_TABLE_CYCLES} to {MOST_TABLE_CYCLES}; the game ends after
					the last)</span
				></label
			>
			<input
				id="table-cycles"
				class="mt-2 w-24 rounded-md border bg-background px-2 py-1 text-center text-base md:text-sm"
				type="number"
				min={FEWEST_TABLE_CYCLES}
				max={MOST_TABLE_CYCLES}
				data-testid="table-cycles"
				value={$offlineLobby.cycles}
				oninput={(event) =>
					offlineLobby.chooseCycles(event.currentTarget.valueAsNumber)}
			/>
			<TableOptionFields
				fields={$offlineLobby.optionFields}
				values={$offlineLobby.optionValues}
				onchange={(id, value) => offlineLobby.chooseOption(id, value)}
			/>
		{/if}
		{#if $offlineLobby.humansAtMost > 1}
			<!-- HOTSEAT, when this game's world can play it: how many of the seats
			     are people at this device, passing it between them. -->
			<p class="mt-6 text-sm font-medium">How many of you, at this device?</p>
			<div class="mt-2 flex flex-wrap justify-center gap-2">
				{#each $offlineLobby.humanChoices as choice (choice)}
					<Button
						size="sm"
						variant={choice === $offlineLobby.humans ? 'default' : 'outline'}
						data-testid={`humans-${choice}`}
						onclick={() => offlineLobby.chooseHumans(choice)}>{choice}</Button
					>
				{/each}
			</div>
		{/if}
		{#if $offlineLobby.levelChoices.length > 0 && $offlineLobby.levels.length > 0}
			<!-- A LEVEL PER WORLD SEAT, when this game's world offers levels: how each
			     seat the world plays plays, fixed for this world once it is built. -->
			<p class="mt-6 text-sm font-medium">How does each world seat play?</p>
			<div class="mt-2 flex flex-col items-center gap-2">
				{#each $offlineLobby.levels as level, worldSeat (worldSeat)}
					<div class="flex flex-wrap items-center justify-center gap-2">
						<span class="text-xs text-muted-foreground"
							>World seat {worldSeat + 1}</span
						>
						{#each $offlineLobby.levelChoices as choice (choice.id)}
							<Button
								size="sm"
								variant={choice.id === level ? 'default' : 'outline'}
								data-testid={`level-${worldSeat}-${choice.id}`}
								onclick={() => offlineLobby.chooseLevel(worldSeat, choice.id)}
								>{choice.label}</Button
							>
						{/each}
					</div>
				{/each}
			</div>
		{/if}
		{@render seatList()}
		<Button
			class="mt-6"
			data-testid="sit-down"
			onclick={() =>
				offlineLobby.sitDown(
					$offlineLobby.seats,
					$offlineLobby.humans,
					$offlineLobby.levels,
				)}>Sit down and play</Button
		>
		<p class="mx-auto mt-4 max-w-md text-xs text-muted-foreground">
			{THE_KEY_THIS_BROWSER_PLAYS_WITH}
		</p>
	</div>
{:else if $offlineWorld.step === 'Failed'}
	<!-- A FAILED BOOT OFFERS THE WAYS OUT: trying the same world again, and
	     leaving the table for a new one. Which of them is `#lib/offline-exits.js`'s
	     decision; Home alone would only boot the same failing world again. -->
	<OfflineWorldFailed
		error={$offlineWorld.error}
		exits={offlineWorldExits($offlineWorld, $offlineLobby)}
		onTryAgain={tryTheWorldAgain}
		onLeave={() => offlineLobby.leaveTheTable()}
	/>
{:else}
	<div
		class="container mx-auto flex max-w-2xl flex-col items-center gap-3 px-4 py-24 text-center"
	>
		<Spinner class="size-6" />
		<p class="text-sm text-muted-foreground">
			{$offlineWorld.step === 'Booting'
				? $offlineWorld.what
				: 'starting a chain in this tab'}&hellip;
		</p>
		<p class="max-w-md text-xs text-muted-foreground">
			A chain is being created in this browser and this game's own deploy
			scripts are being run against it. Nothing leaves the tab.
		</p>
	</div>
{/if}
