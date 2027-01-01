# `#lib/indexer`: a game's indexed state, hosted

**What this is for.** A game whose state is best built from its events (a long cycle, a board too big to poll by camera, history the contract does not keep) writes an etherfold `EntityProcessor`, and this module runs it in the three places a game needs it: a live chain's worker, an offline world's worker, and a Node process. The processor, its entities and its GraphQL questions are the GAME's (a game's indexer logic is its own); what every game would otherwise repeat is here. It needs no backend and no signer: the worker folds the chain through the provider the app already reads with.

**One switch, off here.** `PUBLIC_INDEXER_ENABLED` (declared in `./indexer.env.ts`, read by `indexerEnabled` in `./switch.ts`): `true` runs the indexer; anything else (unset, empty, `false`) and the game composes nothing indexed, no worker starts, and every read is the direct one (eth_call). The composing module reads it through `#lib/kit/env.js` and passes the value on: in the reference game, `#lib/placement/board.ts` (the board) and `#lib/placement/offline.ts` (the offline world's index). This template turns it OFF in `web/.env`, so a new game starts on eth_call; a game that indexes turns it on in its own `web/.env`.

## Two halves, two homes

**The framework half is jolly-roger `main`'s**, and arrives here through jolly-roger `integration`, this repo's stem: `./host.ts`, `./follower.ts`, `./worker-choice.ts`, `./indexed.ts`, `./switch.ts` and `contracts/utils/` (`indexer.ts`, `in-process-chain.ts`). None of them names a game, a cycle or a chain in the tab, so any app built on jolly-roger can index, not only a game. A change to them is made at jolly-roger, never here. jolly-roger's own worked example (the greetings' counts) is omitted here with GreetingsRegistry.

**The commit-reveal half is this repo's**: `./indexed-state.ts` (the `OnchainStateStore` the skeleton reads, `#lib/game/core/seams`, built on `./indexed.ts`), `./optimistic.ts` (the board shown from the tab's own blocks before the fold), `./cycle-stamp.ts` (the cycle a read is stamped with, from the block's timestamp or the game's folded `CycleAdvanced`), `./index.ts` (what a game imports), the offline world's index forgotten with the world (`#lib/game/offline/world-index.ts`), and the reference game's `#lib/placement/indexer/`.

## What a game writes

1. **Its processor** (`declareEntities` and an `on<Event>` handler per event it folds), and its **source**: its contracts and, of each ABI, only the events a handler folds. The source is part of the stream's digest, so it is built in one place.
2. **Its questions**: the PARTS of its state, which part each entity's move invalidates, and a `read(execute, parts, {account, at, into})` that asks some parts as of one block and writes them into a copy of the state (see `./follower.ts`, `StateFollowerSpec`). If it folds the base's re-anchoring `CycleAdvanced` (`commiting` true) with its block's timestamp, an offline world (Manual policy) and a table (`TimedWithEarlyAdvance`) are stamped from it.
3. **Two worker entries**, about ten lines each, because the bundler has to see the processor's import and a literal `new Worker(new URL(...))` in the game's code:

```ts
// indexer.worker.ts (a live chain)
import {hostLiveIndexer} from '#lib/indexer/host.js';
import {myProcessor} from './processor';
hostLiveIndexer({
	processor: myProcessor,
	databasePrefix: 'mygame',
	finality: 12,
});

// indexer.world.worker.ts (an offline world)
import {hostWorldIndexer} from '#lib/indexer/host.js';
import {myProcessor} from './processor';
hostWorldIndexer({processor: myProcessor});
```

4. **The board**, handed to `createCommitRevealGame` as `board`, behind the switch (the skeleton offers `poll` for the other side):

```ts
board: ({poll}) =>
	indexerEnabled(PUBLIC_INDEXER_ENABLED)
		? createIndexedState({
				provider: core.connection.provider,
				publicClient: core.publicClient,
				cycle: config.cycle,
				worker: indexerWorkerFor('mygame', deployments, gameAddress, {isWorld: isEmbeddedChainId}),
				startWorker: (worker) =>
					worker.kind === 'world'
						? new Worker(new URL('./indexer.world.worker.ts', import.meta.url), {type: 'module', name: worker.name})
						: new Worker(new URL('./indexer.worker.ts', import.meta.url), {type: 'module', name: worker.name}),
				source: indexingSource(deployments),
				finality: 12,
				follower: myFollower,
				cycleOf: (data) => data.advancedCycle,
				present: (data, cycleNumber) => ({...data, cycleNumber}),
				wake: 'on-demand', // the default: folded where the cycle ends
				optimistic: {processor: myProcessor, apply: myOverlay}, // shown from the chain's own blocks first
			})
		: poll({zonesForCamera, read: myReader, emptyState: myEmptyBoard}),
```

A game whose board only exists indexed drops the `poll` side and keeps the switch on.

The reference game is the worked example: `#lib/placement/indexer/` (processor, source, questions, the two entries, `board.ts`), chosen against the poller in `#lib/placement/board.ts`, with `test/lib/placement/indexer.test.ts` holding the fold to the contract's storage and `test/lib/placement/board.test.ts` the switch.

## What the framework does

- **`./host.ts`**: the two worker bodies. A live chain's: ONE TAB INDEXES and the others read (etherfold ADR-0097) under an election named per deployment, a database per stream, a published snapshot installed when the tab names a publication (the processor may then be the PUBLISHED BUNDLE, whose bytes are its identity: `processorBundle: {url: new URL('processor.bundle.js', appRoot())}`). An offline world's: no election, no publication, every database named by the world and kept across reloads, and its state where the game says (`stateStore`, one line of its world worker entry): `'memory'` by default (etherfold's memory store, which answers GraphQL, with the stream on disk and a snapshot every `snapshotEveryBlocks` blocks, so a fold writes no state and a reload re-folds from the last snapshot), or `'indexeddb'` (every block's state on disk).
- **`./worker-choice.ts`**: which worker a deployment runs and its name (`<prefix>-<chainId>-<game>` for a live chain, `<prefix>-world-<chainId>` for a world), and `deleteWorldIndex` for a forgotten world. Which chains are a world is the game's to say: pass `{isWorld: isEmbeddedChainId}` (from `#lib/embedded/chain-id.js`), or every chain is taken for a live one, the offline world's included.
- **`./heads.ts`**: the heads a chain this tab runs announces (`announceHead(chainId)`, the offline world's node), which wake every indexed store folding that chain: its host folds the new block at once instead of after its rest at the tip (four seconds). A chain nobody announces, any remote one, is polled as before.
- **`./wake.ts`**: when an announced head wakes the host, the game's switch, `createIndexed`'s `wake` option: `'each-head'` (the default), `'on-demand'` (the app calls the store's `wake()` where its unit of play ends; a backstop still wakes it once the chain is quiet for half a second, two seconds at the latest), or `false` (the host polls with its rest).
- **`./follower.ts`**: one full read, then only the parts whose entities moved, pinned by block HASH so a reorg between the signal and the read is refused and read again rather than composed, serialised so an older answer never lands after a newer one.
- **`./indexed.ts`**: `createIndexed`, jolly-roger's store of an app's indexed read (the follower's last read, the worker's progress, why the read is not to be trusted: `refused`, `stopped`, a `chain` whose node refuses what is asked, a failed `query`, which keeps the last good read), started again when the index stopped (`./stopped.ts`: three times, then the bar `#lib/ui/index-stopped` tells the player; a page without the app's bars tells it itself, from `status.error`), started by its first subscriber in the browser and only while its gate (the app's `chainFetchGate`) is open, and woken by this tab's announced heads of the chain its source names. For state that is not a game's board.
- **`./indexed-state.ts`**: a game's board, built on `./indexed.ts`, adding the CYCLE STAMP (`./cycle-stamp.ts`: the block's timestamp under the timed policy, the game's folded `CycleAdvanced` under Manual, both under the hybrid policy), and WOKEN WHERE THE CYCLE ENDS: its `wake` is `'on-demand'` by default (not `createIndexed`'s `'each-head'`), and the commit-reveal skeleton calls its `wake()` at each cycle's end (`onEachCycleEnd` in `#lib/game/core/commit-reveal-game.js`, through the state seam's optional `wake`), so the host folds a whole cycle's blocks in one go, the backstop covering what the cycle's end does not; its `update()` wakes the host too, in any mode, so the player's own reveal does not wait for the cycle's end. One line of the game's board switches it: `wake: 'each-head'` or `false`.
- **`./optimistic.ts`**: the board SHOWN FROM THE CHAIN'S OWN BLOCKS before the indexer folds them, `createIndexedState`'s `optimistic` option (the game's processor, the one its worker entries run, and `apply`, how the processor's rows lay over the game's data; the reference game's is `overlayBoard` in `#lib/placement/indexer/queries.ts`). On each head a chain in this tab announces (`./heads.ts`), the head's logs of the indexed contracts are fetched (`eth_blockNumber` and `eth_getLogs`, the tab's own chain), decoded as the indexer decodes them (`createLogDecoder`, `@etherfold/core`) and folded by the same processor as an overlay that writes nothing (`createOptimisticFold`, `@etherfold/processor-entities`), over the indexed state AS OF the read the store last published (pinned by its hash, through the follower's own GraphQL executor). Each read that lands (the follower re-reads on every `applied` state-moved notification) rebases it, so the board is always that read plus the blocks above it, never a block counted twice; once the read holds every block it folded, the overlay is checked row by row against the fold (`onMismatch`, a log by default). A chain nobody announces, any remote one, gets no overlay (a reorg there can move a transaction to another block); a head more than 256 blocks above the read (an indexer catching up at boot) is left to the indexer; a refused read or a throwing handler drops the overlay and the next head folds again from the read (the store keeps the board it published until a read reaches that block, so a board never steps back); a processor that lists is answered in GraphQL's order. The stamp is the overlay's last block, so under Manual the advance's `CycleAdvanced` releases the held board as soon as its receipt is in.
- **`contracts/utils/indexer.ts`**: `indexInProcess`, the same processor in Node over SQLite (libSQL), for contracts tests, unit tests and scripts. **`contracts/utils/in-process-chain.ts`**: `deployInProcess`, this repo's contracts deployed by `deploy/` into hardhat's in-process chain, for tests outside the contracts package.

## What stays the game's

The processor and its entities, the source's contract list, the questions, the two worker entries, the database prefix, the switch's value in its `web/.env`, and a snapshot job if it publishes one (`etherfold build --publish`, with the bundle the live worker then fetches). stratagems is the first game that does all of it, including the publication.

Tests: `test/lib/indexer/` (the follower, the host, the worker choice, the heads, the wake policy, the switch, the indexed state, which covers the store it is built on, the optimistic overlay, the cycle stamp), `test/lib/placement/` (the reference game's fold, its optimistic board held to the indexed one at every step of three played cycles, its worker entries, the board's switch), `test/lib/game/offline/world-index.test.ts` (a forgotten world's index, and nothing with the switch off).
