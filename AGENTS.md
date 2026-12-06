# setup

`pnpm i`

# frontend

in ./web
for typescript checks: `pnpm check`
for tests: `pnpm test`

## Svelte conventions

- **`.svelte` files must be logic-less or logic-minimal.** They should only render UI and wire props/stores together. Small presentational conveniences are fine (a display formatter, a class toggle, a UI-only animation, local open/closed modal state). Anything else, business/domain logic, async calls, data fetching/derivation, non-trivial computation, filtering/sorting/aggregating domain data, network error handling, belongs in a plain `.ts` module (a helper, a store, or a service) that the component imports.

- **Never create `.svelte.ts` files.** Do not use Svelte runes (`$state`, `$derived`, `$effect`, ...) outside of `.svelte` components. Put reusable logic in plain `.ts` files and expose reactivity with Svelte stores (`writable`/`readable`/`derived` from `svelte/store`). Components consume those stores with the `$store` syntax and own any `$effect`/lifecycle wiring themselves.

- Logic lives in `.ts`, reactivity crosses the boundary as stores. Prefer factory functions that return `{subscribe, ...actions}`.

The second of these (no `.svelte.ts` file, no rune outside a `.svelte` component) is checked by `web/test/svelte-conventions-boundary.test.ts`. The first is deliberately left to review: it is about the KIND of code, not its size, and every mechanical proxy for it fires on the wrong things.

## The framework boundary

- **Only `web/src/lib/kit` may import `$app/*`.** Everything under `web/src/lib/core` takes what it needs from the framework as a parameter (`PathResolver`, `ServiceWorkerEnvironment`), and `web/src/routes/**` and the worker's entry `web/src/service-worker/index.ts` are exempt because they are the framework's own surface (SvelteKit designates the worker's entry and hands it its manifest there). The public environment comes through one module, `web/src/lib/kit/env.ts` (the only importer of `$app/env/public`), which nothing under `core/` imports. `web/test/framework-boundary.test.ts` enforces this, and `web/src/lib/kit/README.md` explains the scope, including what the rule deliberately does not cover.

- **`web/src/lib/index.ts` is where the app is composed**, which is why it may import `./kit/*` (the framework's adapters and the public environment). Anything that composes THIS app belongs there rather than in `core/`.

## Code inherited from the template

`template-svelte` is the root of a tree of templates, and a project made from any of them inherits `web/src/lib/core`, `web/src/lib/kit` and the two boundary tests above, in most cases byte-identical. Do not edit them for one project's convenience: every local edit is a conflict in each later update. A change that any project made from the same template would want belongs in that template (the highest one where it still makes sense), and comes back to the project as an update (`TEMPLATE-TREE.md` says how a project takes one).

## Ethereum

- **Onchain logic is logic.** Blockchain calls, transaction building and balance checks are among what "Svelte conventions" above keeps out of `.svelte` files: they live in plain `.ts` modules and reach components as stores (see the existing stores under `web/src/lib/**` and `web/src/routes/**/lib/stores/`).
- **`web/src/lib/deployments.ts` is generated and gitignored.** The root `prepare` script writes it on `pnpm i` when it is missing (`scripts/ensure-deployments.mjs` says from what). A `check` or test failure that names it means it is missing: run `pnpm i` again before suspecting shared code.

## Contracts

- **Deploy every contract with `deterministic: true`, and give every other transaction of a deploy script a `guard`** (`execute(..., {guard: {kind: 'call', functionName, args, equals}})`). The LAN package (`nix build .#lan`, see "On a LAN box, with no internet" in README.md) replays the deploy on a box's chain: it needs addresses that depend only on the init code, and a guard to know whether a setup call already happened. The LAN build fails otherwise (no contract test checks it any more, so run `nix build git+file://$PWD#lan` after changing a deploy script). Under CREATE2 a constructor's `msg.sender` is the factory, so never use it as the deployer.
- **The LAN package is built by ethereum-lan-node** (`lib.mkRockethGame`, called from `flake.nix`): change how it builds THERE, not here. A game's specifics go in the `"lan"` field of the root `package.json` (`pnpmDepsHash`, and optionally `preBuild`, `deployBin`, `solc`, `name`, `title`, `description`), never in `flake.nix`, which is the same in every repo. Recompute `pnpmDepsHash` after any `pnpm-lock.yaml` change, including one merged from the template (see that README section). Keep the two hooks it needs from this repo: `path: process.env.SOLC_PATH` in `contracts/hardhat.config.ts`, and `withGuardRecording` in `contracts/rocketh/deploy.ts`. Build with `nix build git+file://$PWD#lan` (git add new files first), never a `path:` flake reference.

## The words

**`CONTEXT.md` at the root is the glossary, and it is opinionated on purpose.** It says what a cycle is, what a submission is, and which words the framework deliberately does NOT take so that your game can have them: `round` and `turn` are yours, and the framework never uses either. Read it before naming anything new, and extend it when your game settles a word of its own.

- **The interval is a `cycle`, its index a `cycleNumber`, and one player's pass through a cycle a `submission`.** `epoch` names the interval nowhere in `web/src` or `contracts/src`: one found there is drift, and worth fixing (a comment that records a past name is history, not drift). A game must not use `cycle` for something that is not the framework's interval.
- **A commitment is the head of a hash chain**, each link holding one **chunk** and the hash of the next, because a turn may be bigger than a transaction. The framework owns that on both sides: the commit-reveal base (`contracts/src/commit-reveal/`) is the chain, the bond and both settlements, and it is what a game keeps from the template's contracts (the rest of a game's contracts are its own); on the client, `reveal` on the adapter is one call that may be several transactions. What a game must not do is chain the commitment in its contracts and leave its client sending the whole turn, which fails only in the reveal phase and costs the stake.
- **Two files keep an old word on purpose; leave both.** `web/src/lib/core/transaction/in-flight.ts` says `ms since epoch`: that is the UNIX epoch, a wall-clock origin, not the interval. `web/test/svelte-conventions-boundary.test.ts` cites `game/core/round.ts` and `RoundState`: a record of what another project called its file at the time.
- **An ADR number is only meaningful with a repo attached.** A bare citation in the code (`ADR-0002`, `ADR-0004`) means jolly-roger's; template-commit-reveal's own sequence starts again at 0001 and is always cited with its name, as "ADR-0001 (template-commit-reveal `work`)", which is where the reasoning behind these words is. `web/README.md` says where both are read.

## Commit-reveal rules

This template exists to build simultaneous-turn games. Three rules follow from that, and every one of them is easy to break by accident.

- **A reveal must not branch on state another reveal in the same cycle could have changed.** Reveals arrive in whatever order the mempool delivers them, so the board after a set of commitments must not depend on that order. If it does, whoever pays the most gas decides the outcome, and committing bought nothing. Accumulate (`+=`); do not compare against another player's state.

  Rules like "the first to reveal takes the cell" or "reject a cell that is already taken" look reasonable and violate this. `contracts/test/js/Game.test.ts` asserts the property directly by replaying the same commitments in two different orders; keep that test working when you change resolution rules.

  The test is whether the ORDER can change what a player GETS, not whether shared state is read at all. In template-commit-reveal's own reference game there is exactly one place that reads it on purpose: `_place` checks whether a cell has ever been claimed so it can add it to a per-zone index once, and the indexed set, every stake and every player's position come out identical either way (only the array order and which reveal pays for the append differ). That argument is written next to the code and pinned by a test that compares the zone listing as a SET in both orders. If you need the same exemption, do both of those things; if you cannot make the argument, you are looking at the rule, not at an exception to it.

- **Something must be at stake, or nobody has to reveal.** A player who dislikes what they committed to can simply go quiet. The template makes this concrete with a token reserve bonded at commit time and forfeited when a missed reveal is settled (`_forfeit` in the commit-reveal base). A game may gate differently (custody of an NFT, for instance); what the framework needs is only that _something_ is lost by not revealing.

- **Renaming a persisted key or field forfeits the stake of every player who has one in flight, and every suite stays green while it happens.** The secret that opens a commitment lives in the browser, in your game's own submission storage (`placement/storage.ts` in template-commit-reveal's reference game, `world/storage.ts` in reveal-or-die and bomber-world), and nowhere else. `load()` discards any record it cannot read, so a record written by the previous build under the old name is not a migration problem, it is a player who can no longer reveal: the commitment stands, the reveal never comes, and the settlement takes what was bonded (all of it, since nothing can show the chunks).

  **Nothing catches this.** The tests are renamed alongside the code, no test reads a record written by an older build, and the type checker sees a rename rather than a break. It is found by a player, at their own expense, and only after you ship.

  So once your game has users, the storage key and every field name in the record are a WIRE, not an identifier: treat a change to either the way you would treat a change to the ABI. If you must, read both shapes for a release and write the new one, and delete the tolerance once no in-flight record can predate it. Before your first deploy this costs nothing, which is exactly when to get the names right, and "nothing is deployed yet" is a claim to check (`git ls-files contracts/deployments`) rather than assume.

## After taking an update from the template

**Run `pnpm exec offshoot tree check imports`.** It takes about a second and needs no build. A hunk that merges cleanly can still import a file your game deleted: every game deletes the template's reference game (`#lib/placement`) and writes its own, so a template file that arrives or changes may import a directory that is no longer there, and no conflict reports it. In a repository that merges from the template directly, `pnpm exec offshoot tree apply-omissions` runs the check for you when it resolves a modify/delete conflict, and `pnpm verify` runs it too. A project made with `npm create offshoot` has no `tree` section for it to read (the command says so and checks nothing): there `pnpm --filter ./web check` reports the same imports, file by file.
