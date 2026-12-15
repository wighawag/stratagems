/**
 * A GAME'S INDEXED STATE: what the tab imports. The worker side is `./host.ts`,
 * imported by the game's two worker entries only. See `./README.md`.
 */
export {
	createIndexedState,
	type BlockTimestamps,
	type IndexedStateOptions,
	type IndexedStateStore,
	type IndexerHost,
} from './indexed-state';
export {DEFAULT_WAKE_BACKSTOP, type WakeBackstop, type WakeMode} from './wake';
export {
	createOptimisticOverlay,
	DEFAULT_MAX_AHEAD,
	type OptimisticMismatch,
	type OptimisticOptions,
	type OptimisticOverlay,
	type OptimisticRow,
} from './optimistic';
export {
	BLOCK_NOT_RECORDED,
	createStateFollower,
	partsMovedBy,
	StateQueryError,
	type BlockRef,
	type Execute,
	type Moved,
	type QueryAnswer,
	type StateFollower,
	type StateFollowerSpec,
	type StateRead,
} from './follower';
export {
	FIRST_CYCLE_NUMBER,
	stampedCycleNumber,
	stampNeedsTimestamp,
	type CycleAnchor,
} from './cycle-stamp';
export {
	deleteWorldIndex,
	indexerWorkerFor,
	worldIndexDatabasePrefix,
	type IndexerWorker,
} from './worker-choice';
