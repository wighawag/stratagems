# setup

`pnpm i`

# frontend

in ./web
for typescript checks: `pnpm check`
for tests: `pnpm test`

## In stratagems, read the rest of this file with these corrections

Everything below this section arrived from `template-commit-reveal` when stratagems joined the template tree (2026-10-24, the merge 32635ebf), and it is kept byte-identical to the stem's on purpose, so every future cascade merges it cleanly. Where it is false for stratagems, the correction is HERE rather than at the paragraph, because each in-place edit is a conflict on every cascade. stratagems is a node of the tree under `template-commit-reveal@with/fuzd-pixi-indexer` since step X1 (2026-10-31; `with/fuzd` from step 8, `main` before; its `offshoot` branch holds the config). Its pre-template app was ported onto the framework, and the port has been on `main` since 2026-11-05 (the integration branch `join-template-commit-reveal` is history; the app as it was before the port is the tag `alpha1-final`); what is left of it (the LAN package, the live deployment) goes step by step by `work/plans/join-template-commit-reveal.md`, each step branching from `main` and landing on it. So where the sections below say `main` for the stem, read `with/fuzd-pixi-indexer`: `main` plus the `fuzd` layer (`#lib/fuzd`, `helper-services/fuzd`, the fuzd e2e stages), the pixi host and the indexer host.

- **The plan is in the working tree, not on a `work` branch.** "Where the plan and the handoff live" below says every repo in this tree keeps its maintainer material on an orphan `work` branch. stratagems has no such branch: its plans are under `work/` in this tree (`work/plans/join-template-commit-reveal.md` is the port). The tree-wide plan it points at, on template-commit-reveal's `work` branch, is still the authority on the framework's seams.
- **One game on the framework, and nothing else.** Since step 6b (2026-10-26) the shell is the template's (`web/src/routes/+layout.*`, `+page.svelte` the game menu, `+error.svelte`, the explorer, contracts, transactions and debug routes, the template's service worker) and stratagems is composed on it: `web/src/lib/stratagems/game.ts` declares it to the framework through the `#app-specific` slot, and `context.ts` beside it calls the template's commit-reveal skeleton with stratagems' parts (its move, its etherfold processor as its board, hosted by the framework's `#lib/indexer` since step X1 (`with/indexer`), its planning rule, `common/`'s simulation as its view, gems in the reserve as its stake, its board drawn with pixi in a style reminiscent of Go since step 9 (`web/src/lib/stratagems/render/`, the template's pixi host from `with/fuzd-pixi-indexer` with smooth art; no second host, pixi's own Canvas renderer is the fallback when WebGL cannot start, so the look uses no filter)). The game is at `/play/`, and all of its own UI is its HUD there (`web/src/lib/stratagems/hud/`: the faction picker, the cell panel and land menu, winnings, test gems, the leaderboard, the indexer's progress), each panel a runes-mode component over a store in `web/src/lib/stratagems/*.ts`; `/offline/` is the offline world since step O (2026-10-26): the template's lobby and route at the stem's bytes, over stratagems' own `web/src/lib/offline.ts` and `offline-players.ts` at the template's paths (its contracts deployed on the in-tab chain under the `offline` environment, the Manual cycle with both durations zero, three seats or more, the world's two played by `offline-players.ts`), its board folded by a worker of its own (`web/src/lib/stratagems/board/indexer.embedded.worker.ts`, the framework's `hostWorldIndexer`: no tab election, an IndexedDB database per world kept across reloads). One tab plays a world at a time since step T1 (2026-10-27): the template's lobby claims a Web Lock named `offline-world` before it opens (`#lib/embedded/claim.ts`, jolly-roger's), and a second tab is shown the refusal with a way to take the world over. No local deploy has a `Time` contract since step O (the contract tests advance Hardhat's clock; `deploy/000_debug` deploys only on an environment tagged `time-contract`). The legacy app (`web3-connection`, its account data and remote sync, missiv, the twgl host, `$utils`, `src/css`, `src/data`) left in step 6c (2026-10-26); the twgl host and its sprite sheet are at that step's parent commit (deferred by step 9, which chose pixi). `web/src/lib/index.ts` is where the app is composed, as below. Do not edit framework files to make stratagems fit: what does not fit is a finding about the seam, and its fix belongs upstream.
- **A turn is revealed by fuzd when one is configured** (step 8, 2026-10-30, the `with/fuzd` layer). `context.ts` hands the skeleton the layer's scheduler (`createFuzdScheduler` from `#lib/fuzd`) when `PUBLIC_FUZD_URI` is set and the chain is not the offline world's, with `autoReveal: 'fallback'` at half the reveal phase; without one it reveals at once, as before. The first commit pays the player's fuzd remote account (`payee` and `value` on `makeCommitment`), which is why `commitGas` covers a paid first commit (`contracts/deploy/.config/gas.ts`, 170,000 from 147,123 measured). `FuzdExtensions` is in `StratagemsGame`, so the schedule is stored with the turn in the account data (`extensions.fuzd`), typed. The HUD's "who reveals" line is stratagems' own `describeRevealSchedule` (`hud/hud.ts`, the reference game's word for word, since that game's HUD is omitted here). `PUBLIC_FUZD_URI` is empty in `web/.env` (no scheduler) and `//:34002` in `web/.env.localhost`. The local service is the layer's `helper-services/fuzd` (the `fuzd` 0.12 CLI, flags only, no generated env file): `pnpm fuzd:dev`, a pane of `pnpm start`, on 34002 against the chain on 8545; `FUZD_PORT` and `FUZD_CHAIN_RPC` move both, which is what to do on a machine where 8545 is another project's. The hosted service for a live chain is step D's.
- **The conventions below hold for `web/src/lib/stratagems/`.** Since step 6c no file there imports `$app/*` (`KNOWN_LEAKS` in `web/test/framework-boundary.test.ts` is empty, as the stem's), its HUD components are in runes mode, and check reports no warning. Logic that has crept into a component is a defect to move into a `.ts` store, not a convention to relax.
- **stratagems says `cycle` everywhere.** The contracts were rebuilt on the commit-reveal base in step 10b (2026-10-25) and renamed with it, `common/` and the indexer followed in the same step (`grep -rni epoch contracts/src contracts/test common/src indexer/src` finds one comment, which names alpha1), and the web is the composition on the template's clock since step 6b, its legacy `epoch` files gone with step 6c. "The words" below reads an `epoch` as a game not yet ported: here one would be drift.
- **The template's reference game is omitted here, and its commit-reveal base is kept.** `.offshoot-omissions` lists every omitted path with its reason, so the reference game's files the sections below cite as examples (`contracts/src/game/internal/UsingGameInternal.sol`, `contracts/test/js/Game.test.ts`, `web/src/lib/placement/`) are not in this tree. stratagems' game (`contracts/src/game/`) is built on the base (`contracts/src/commit-reveal/`, byte-identical to the stem's, its suite in `contracts/test/js/` run by Hardhat's node test runner beside stratagems' own vitest suites) since step 10b: the board and its rules resolve between `_openChunk` and `_closeChunk`, and `contracts/test/Stratagems.order.test.ts` asserts that the order of a cycle's reveals changes nothing, payouts included.
- **A shared file stratagems modifies is listed in `.offshoot-divergences`, with its reason** (since step C2, 2026-11-15), and `web/test/offshoot-divergences.test.ts` fails on one that differs from the stem unlisted, or one listed that no longer differs. So when a cascade conflicts on a file, the list says whether stratagems means to differ there; a file not on it takes the stem's. After a cascade merge, `node scripts/check-stem-drift.mjs stem/with/fuzd-pixi-indexer` (run by `scripts/apply-omissions.sh` during a merge) refuses a file left at an older version of the stem's. stratagems is on the e2e script's interface (the contracts' `node:local` and `export <mode>`, `"e2e".linkBuilt` in the root `package.json`), so `scripts/run-e2e-tests.sh` is the stem's byte for byte and takes no game hunk.
- **alpha1 is history, and the next deployment's storage is a wire from its first commitment.** alpha1 (Base) has been dormant since about December 2024 (its last log is at block 23,303,136) and is not supported since step 10b: its records stay in `contracts/deployments/` as history, and the last commit that builds and verifies it is the tag `alpha1-final`. The contracts on the base are a new deployment, not deployed live yet. A commitment's secret lives in the account data, through the template's submission storage (`createAccountDataSubmissionStorage`: its `submissions` and `committedTurns` fields, keyed by chain, game address and player), in stratagems' format (`web/src/lib/stratagems/submission-storage.ts`, a move written as `[position, color]`), with the layer's `extensions.fuzd` beside it since step 8; it moved there from localStorage in step 8 (2026-10-29), when nothing could be in flight: once that deployment has players, the framework's keys and records and that encoding are a wire. The player's faction is a local preference, not a wire (`web/src/lib/stratagems/faction.ts`, `__stratagems_faction__<address>`): nothing on chain depends on it. The legacy `_account_*` records and their remote sync left with step 6c.
- **More is generated than `web/src/lib/deployments.ts`.** `indexer/src/contracts.ts`, `common/dist` and `indexer/dist` are generated too, from a throwaway deploy of the current contracts (`contracts/scripts/deploy-ephemeral.ts`), by `scripts/stratagems-generated.mjs`, which the root `prepare` runs before `ensure-deployments.mjs` (and which therefore finds its file and does nothing; on its own it would export alpha1's committed records). `web/src/lib/deployments.ts` is the web's ONE deployment file since step 6b (`web/src/data/contracts.ts` is no longer written). A fresh worktree's `pnpm install` does both; a `check` failure about one of them means it did not run. The script does nothing when every file exists, so after changing `common/` or the indexer, rebuild them (`pnpm --filter ./common build`, `pnpm --filter ./indexer build`), and after changing the contracts' ABI or the deploy's `linkedData`, delete the two exports and rerun it (`helper-services/fuzd/contracts.json` is no longer written since step 8: the layer's fuzd reads no contracts; delete a leftover one, and a leftover `helper-services/fuzd/.env`, which the `fuzd` CLI would read).
- **The node's verify** (`pnpm install && pnpm --filter ./web check && pnpm --filter ./web run test:unit && pnpm --filter ./contracts typescript`, the contracts type-check since step K4c) is the tree's. stratagems' own heavier checks stay its own to run: `CI=1 pnpm --filter ./contracts test` (the base's suite on the node test runner, then stratagems' on vitest; `REPLAY_TRIALS=10000` sizes the order replay; `Stratagems.gas.test.ts` pins the gas the client is told), `pnpm format:check`, and since step 6b the e2e, `pnpm --filter ./web test:e2e` (the template's harness, `scripts/run-e2e-tests.sh`, and its framework suites, with `e2e/tests/stratagems.e2e.ts` playing on a local chain through the HUD: test gems, the stake, a faction, a cycle, a rival's cell refused, and a full-life cell removed, which takes about five minutes because a cell needs five cycles to grow, and since step O `e2e/tests/stratagems-offline.e2e.ts`, a world of three in the tab played for a cycle and reloaded, in seconds; since step T1 the template's `e2e/tests/offline-one-tab.e2e.ts` runs here unchanged; since step 8 the harness picks a free port for fuzd (never 8545 or 8546) and builds the app against it, every suite above runs first against that configured and absent fuzd (the layer's absence), then the layer's `fuzd` stage starts the `fuzd` CLI and runs `e2e/tests/stratagems-fuzd.e2e.ts` (a turn committed, the page closed before the reveal phase, and a new page after the cycle finding it revealed by the remote account, its cells on the board), and its `fuzd-fallback` stage `e2e/tests/stratagems-fuzd-fallback.e2e.ts` (fuzd frozen after scheduling, the open browser revealing at half the reveal phase); `E2E_FUZD_ONLY=1 pnpm --filter ./web test:e2e --project fuzd --project fuzd-fallback` runs those two alone, in about three minutes; the harness builds the contracts package, which the offline world imports; set `E2E_RPC_PORT` and `E2E_PORT` off 8545 and 4173 when those are taken). alpha1's `compare:alpha1` and real-Chromium `verify:alpha1` left with step 10b; they are at `alpha1-final`.

## Svelte conventions

- **`.svelte` files must be logic-less or logic-minimal.** They should only
  render UI and wire props/stores together. Small presentational conveniences
  are fine (a display formatter, a class toggle, a UI-only animation, local
  open/closed modal state). Anything else, business/domain logic, async
  blockchain calls, transaction building, balance checks, data
  fetching/derivation, non-trivial computation, filtering/sorting/aggregating
  domain data, network error handling, belongs in a plain `.ts` module (a
  helper, a store, or a service) that the component imports.

- **Never create `.svelte.ts` files.** Do not use Svelte runes
  (`$state`, `$derived`, `$effect`, ...) outside of `.svelte` components. Put
  reusable logic in plain `.ts` files and expose reactivity with Svelte stores
  (`writable`/`readable`/`derived` from `svelte/store`). Components consume
  those stores with the `$store` syntax and own any `$effect`/lifecycle wiring
  themselves.

- Logic lives in `.ts`, reactivity crosses the boundary as stores. Prefer
  factory functions that return `{subscribe, ...actions}` (see the existing
  stores under `src/lib/**` and `src/routes/**/lib/stores/`).

## The framework boundary

- **Only `web/src/lib/kit` may import `$app/*`.** Everything under `web/src/lib/core` takes what it needs from the framework as a parameter (`PathResolver`, `ServiceWorkerEnvironment`), and `web/src/routes/**` and the worker's entry `web/src/service-worker/index.ts` are exempt because they are the framework's own surface (SvelteKit designates the worker's entry and hands it its manifest there). The public environment comes through one module, `web/src/lib/kit/env.ts` (the only importer of `$app/env/public`), which nothing under `core/` imports. `web/test/framework-boundary.test.ts` enforces this, and `web/src/lib/kit/README.md` explains the scope, including what the rule deliberately does not cover.

- **`web/src/lib/index.ts` is where the app is composed**, which is why it may import both `./kit/*` and the environment. Anything that composes THIS app belongs there rather than in `core/`.

- The two boundary tests and this section are INHERITED from `template-svelte`, the root of this template tree, where they are also enforced. A change to either that is meaningful for a sibling belongs there rather than here, or every sibling silently misses it.

## Contracts

- **Deploy every contract with `deterministic: true`, and give every other transaction of a deploy script a `guard`** (`execute(..., {guard: {kind: 'call', functionName, args, equals}})`). The LAN package (`nix build .#lan`, see "On a LAN box, with no internet" in README.md) replays the deploy on a box's chain: it needs addresses that depend only on the init code, and a guard to know whether a setup call already happened. The LAN build fails otherwise (no contract test checks it any more, so run `nix build git+file://$PWD#lan` after changing a deploy script). Under CREATE2 a constructor's `msg.sender` is the factory, so never use it as the deployer.
- **The LAN package is built by ethereum-lan-node** (`lib.mkRockethGame`, called from `flake.nix`): change how it builds THERE, not here. A game's specifics go in the `"lan"` field of the root `package.json` (`pnpmDepsHash`, and optionally `preBuild`, `deployBin`, `solc`, `name`, `title`, `description`), never in `flake.nix`, which is the same in every repo. Recompute `pnpmDepsHash` after any `pnpm-lock.yaml` change, including one merged from the template (see that README section). Keep the two hooks it needs from this repo: `path: process.env.SOLC_PATH` in `contracts/hardhat.config.ts`, and `withGuardRecording` in `contracts/rocketh/deploy.ts`. Build with `nix build git+file://$PWD#lan` (git add new files first), never a `path:` flake reference.

## The words

**`CONTEXT.md` at the root is the glossary, and it is opinionated on purpose.**
It says what a cycle is, what a submission is, and which words the framework
deliberately does NOT take so that your game can have them: `round` and `turn`
are yours, and the framework never uses either. Read it before naming anything
new, and extend it when your game settles a word of its own.

**The template says `cycle`, and so do reveal-or-die and bomber-world; the
other games still say `epoch`.** That split is deliberate and it is how you
should read a grep.

In the template (`template-commit-reveal`) the rename has landed: `cycle` is the
interval, `cycleNumber` is its index, one player's pass through a cycle is a
`submission`, and apart from the one exception below `epoch` appears nowhere in
`web/src` or `contracts/src`. If you find another one there, it is drift and it
is worth fixing.

In a GAME repo built from this template, `epoch` is expected and means the game
has not been ported yet. A game's contracts are its own (what it keeps from the
template is the commit-reveal base, `contracts/src/commit-reveal/`, and only once
it builds on it), so each game is ported one at a time; a descendant full of `epoch` is a schedule,
not a stale glossary. reveal-or-die was ported on 2026-09-26, taking the
template's names wherever the concept is the same (`getCycleNumber`,
`_cycleNumber`, `InvalidCycle`, `lastCycleNumber`), and bomber-world follows it
by cascade. What a game must not do is use `cycle` for something that
is not the framework's interval.

**AND THE SAME READING APPLIES TO A MECHANISM, NOT ONLY TO A WORD.** `CONTEXT.md`
says a **commitment** is the head of a hash chain, each link holding one **chunk**
and the hash of the next, because a turn may be bigger than a transaction and the
framework owns that, in its contracts too since 2026-10-25: the commit-reveal
base (`contracts/src/commit-reveal/`) is the chain, the bond and both
settlements, and a game keeps it. A descendant's contracts may not be built on it
yet: its `reveal` takes one array and resolves all of it, and there is no
`furtherActions` anywhere, while the base arrives beside them and compiles
unused. That is the same schedule as `epoch`, for the same reason, and it is
visible in the same way - grep the contracts, not the glossary. Nothing breaks
while the two disagree, because the client half is a SEAM: `reveal` on the
adapter is one call that may be several transactions, and an adapter that needs
only one never reports progress. What a game must not do is chain the
commitment in its contracts and leave its client sending the whole turn, which
fails only in the reveal phase and costs the stake.

Two files keep an old word on purpose, and they are different cases. One keeps
`epoch`; the other keeps `round`, which is the other word this rename
moved (the shared interval became `cycle`, one player's pass became a
`submission`, and `round` and `turn` went back to being a game's own words).

**There used to be a third**, and what happened to it is worth a sentence,
because the reasoning was wrong rather than merely spent.
`web/src/lib/placement/storage.ts` kept an `epoch` field under
`__placement_round__` on the grounds that a serialised shape is a compatibility
surface with a stake behind it. The hazard is real (see the storage rule below)
and there was nothing for it to act on: template-commit-reveal had no committed
deployment records when this rename landed, so nothing was deployed and no
record could be in flight, and a game built FROM this template starts at its own
first deploy and cannot hold a record written by a previous build of the
template. The key and the field were renamed outright. **The general lesson is
that "nothing is deployed yet" is a claim you can CHECK, in one command, per
repo** - check it before building compatibility for it.

`web/src/lib/core/transaction/in-flight.ts` says `ms since epoch`, and that is
the UNIX epoch - a wall-clock origin, not this project's interval, so it was
never the word being renamed. It is also jolly-roger's file and byte-identical
to the stem's, which is the second reason to leave it: editing `lib/core` to
satisfy a grep buys a conflict in every future merge. A sweep that rewrites it
to `cycle` has made the comment false; that happened once already.

**There used to be one more, and it is the lesson about citations.**
`contracts/src/game/internal/UsingGameInternal.sol` cited bomber-world's cycle
function as the precedent for its identity seam. That is a DESCENDANT'S symbol,
so the citation is only correct while it spells the name that repo actually
uses. It said `_epoch()` until 2026-09-26, and a sweep once rewrote it to
`_cycleNumber()` early, naming a function that then existed in no repo. It said
`_cycleNumber()` from the day bomber-world was ported: the citation followed the
descendant, not the glossary. It left with the seam on 2026-10-25, when
`_playerOf` moved into the commit-reveal base, which every game keeps and which
therefore names no game.

`web/test/svelte-conventions-boundary.test.ts` cites `game/core/round.ts` and
`RoundState` as a DESCENDANT'S file that failed a rune check. Same shape as the
bomber-world citation above: it is a record of what that repo called it at the
time, so the citation is only correct while it spells that name. It is also
byte-identical to jolly-roger's, and it is INHERITED from `template-svelte`
where the same rule is enforced - so it is catalogued here rather than annotated
at the line, because a comment in the file would diverge something every sibling
shares in order to record something only this repo knows. If it ever needs
saying in the code, it gets said upstream and comes back down.

That is also the general answer for this whole list: **a file identical to the
stem's does not get a local comment explaining why it is identical.** Write it
here, where a sweeper is told to look and where it cascades to the games.

The reasoning, the rejected alternatives and the migration order are in ADR-0001
(template-commit-reveal `work`).

## Commit-reveal rules

This template exists to build simultaneous-turn games. Three rules follow from
that, and every one of them is easy to break by accident.

- **A reveal must not branch on state another reveal in the same cycle could
  have changed.** Reveals arrive in whatever order the mempool delivers them,
  so the board after a set of commitments must not depend on that order. If it
  does, whoever pays the most gas decides the outcome, and committing bought
  nothing. Accumulate (`+=`); do not compare against another player's state.

  Rules like "the first to reveal takes the cell" or "reject a cell that is
  already taken" look reasonable and violate this.
  `contracts/test/js/Game.test.ts` asserts the property directly by replaying the same commitments in two
  different orders; keep that test working when you change resolution rules.

  The test is whether the ORDER can change what a player GETS, not whether
  shared state is read at all. In template-commit-reveal's own reference game
  there is exactly one place that reads it on purpose: `_place` checks whether a cell has ever been claimed so it can add it
  to a per-zone index once, and the indexed set, every stake and every player's
  position come out identical either way (only the array order and which reveal
  pays for the append differ). That argument is written next to the code and
  pinned by a test that compares the zone listing as a SET in both orders. If
  you need the same exemption, do both of those things; if you cannot make the
  argument, you are looking at the rule, not at an exception to it.

- **Something must be at stake, or nobody has to reveal.** A player who dislikes
  what they committed to can simply go quiet. The template makes this concrete
  with a token reserve bonded at commit time and forfeited when a missed reveal
  is settled (`_forfeit` in the commit-reveal base). A game may gate differently (custody of an NFT, for
  instance); what the framework needs is only that _something_ is lost by not
  revealing.

- **Renaming a persisted key or field forfeits the stake of every player who
  has one in flight, and every suite stays green while it happens.** The secret
  that opens a commitment lives in the browser, in your game's own submission
  storage (`placement/storage.ts` in template-commit-reveal's reference game,
  `world/storage.ts` in reveal-or-die and bomber-world), and nowhere else. `load()` discards
  any record it cannot read, so a record written by the previous build under
  the old name is not a migration problem, it is a player who can no longer
  reveal: the commitment stands, the reveal never comes, and the settlement
  takes what was bonded (all of it, since nothing can show the chunks).

  **Nothing catches this.** The tests are renamed alongside the code, no test
  reads a record written by an older build, and the type checker sees a rename
  rather than a break. It is found by a player, at their own expense, and only
  after you ship.

  So once your game has users, the storage key and every field name in the
  record are a WIRE, not an identifier: treat a change to either the way you
  would treat a change to the ABI. If you must, read both shapes for a release
  and write the new one, and delete the tolerance once no in-flight record can
  predate it. Before your first deploy this costs nothing, which is exactly when
  to get the names right - and "nothing is deployed yet" is a claim to check
  (`git ls-files contracts/deployments`) rather than assume.

## Where the plan and the handoff live: the `work` branch

**They are not in this working tree, so `ls` and `find` will not show them.** Every repo in this tree keeps its maintainer material on an orphan branch called `work`, which has no merge base with anything and therefore never cascades into a descendant. Nothing checks it out. Start by asking what this repo's branch holds, rather than assuming a path:

```bash
git ls-tree -r --name-only work        # what THIS repo keeps there
git show work:<path>                   # read one
git worktree add ../<repo>-work work   # or check it out beside the repo
```

**The plan for the whole template tree lives on `template-commit-reveal`'s `work` branch**, at `work/specs/proposed/games-on-this-foundation.md`. It is the source of truth for intent: the phase order, the decisions with their reasoning, the measured baselines for the template and its descendants, and what each phase deliberately does NOT do. A game built from this template does not carry a copy, by design, so read it there. Alongside it are `HANDOFF.md` (repo state and environment gotchas) and `work/tasks/` (staged work items).

If reality contradicts the plan, change the document in the same commit as the code that proved it wrong, and say which claim was wrong.

The README's ADR section points at `work:docs/adr/`. That is **jolly-roger's** branch layout, and a repo further down this tree may hold nothing at that path; the listing command above is the reliable route. template-commit-reveal's README is byte-identical to jolly-roger's and is deliberately left that way; a game's README is its own, and says nothing about this.

**AN ADR NUMBER IS ONLY MEANINGFUL WITH A REPO ATTACHED, now that template-commit-reveal has ADRs of its own.** Every bare citation in the code (`ADR-0002`, `ADR-0004`) means **jolly-roger's**, which holds 0001 to 0008 and will keep adding to them; template-commit-reveal's own sequence starts again at 0001 and is unrelated. Read a bare number as jolly-roger's, and write new citations as "ADR-0001 (template-commit-reveal `work`)". The existing bare ones are left alone deliberately: most are in files byte-identical to the stem's, where editing them would be the divergence-by-copy this tree keeps paying for.

## Before you commit a cascade, in this repo or in a descendant

**Run `node scripts/check-dangling-imports.mjs`.** It takes about a second, needs no install and no `svelte-kit sync`, and it is the one check that fires at the moment the mistake is made rather than one step after it. `scripts/apply-omissions.sh` already runs it for you, so this only needs remembering when the merge had no modify/delete conflict to resolve.

**The reason is measured, twice, and both times in a descendant.** Two cascades out of `template-commit-reveal` have broken `reveal-or-die`, and both were broken by a hunk that merged CLEANLY and reported no conflict at all: in 2026-09-09 the template deleted `game/render/pixi/PixiCanvas.svelte` and reveal-or-die's own `world/render/index.ts` went on importing it; in 2026-09-23 five files arrived there as clean ADDS carrying nine imports of `#lib/placement`, which is the TEMPLATE's game and a directory reveal-or-die had deleted long ago (its own game is `#lib/world`). Four routine-looking conflicts invite resolve-and-move-on, and `--verify` catches both one step late. **The check lives at the template rather than only in the repo that got burnt, because the defect is the tree's**: every game deletes the template's game and writes its own, so every one of them is one clean hunk away from the same failure, and a check only the burnt repo carries is a check the next repo has to get burnt to acquire. `scripts/dangling-imports.mjs` holds the reasoning and why it is repo-local rather than in `offshoot-fanout`, where it belongs.

NAMING BOTH REPOS IS DELIBERATE, because this paragraph is inherited: written as "this repo" it is true at whichever level it was written and false one level down, which is the same defect as a game directory arriving in the wrong repo. The third cascade proved the point twice over - it carried this section into reveal-or-die reading as though `#lib/placement` were that repo's game, and the check it carried alongside caught an import the same merge had stranded.

Two environment facts worth having before the first command, because both have cost real time: **check how `pnpm` is reached before assuming** (`pnpm --version`; on some hosts here it is not on PATH and lives at `~/.volta/bin/pnpm`, on others it is on PATH and volta is not installed at all - an absolute path written down as a project fact has already cost a session its first command), and **`web/src/lib/deployments.ts` is generated and gitignored**, so a `check` failure inside `#lib/core` that the stem does not have means regenerate it before touching anything shared. The rest are in the handoff.
