/**
 * THE WORKER ENTRY FOR AN OFFLINE WORLD: the stratagems indexer folding the
 * chain that lives in this tab (`#lib/embedded/index.js`), hosted by the framework
 * (`#lib/indexer/host.js`): no tab election (nobody else can read this tab's
 * chain), no publication (nobody snapshots a world), so the processor is
 * imported as a module, and its database is the world's, named by this worker's
 * own name (`stratagems-world-<chainId>`), kept across reloads and deleted with
 * the world (`deleteWorldIndex` in `#lib/stratagems/offline.js`).
 */
import {hostWorldIndexer} from '#lib/indexer/host.js';
import {stratagemsProcessor} from 'stratagems-indexer';

hostWorldIndexer({processor: stratagemsProcessor});
