/**
 * NO TABLE THERE, OR NONE THERE YET.
 *
 * A public RPC is many nodes, some of them a block behind. A player who creates a
 * table is sent to it at once, and the node asked then may not have the block it
 * is in: it answers as for an address where nothing ever was. So nothing at an
 * address is asked again for a while before it is final.
 *
 * ONLY NOTHING IS ASKED AGAIN. Code that is no table's is an answer about the
 * address and final at once, as is a clone nobody opened: a factory clones and
 * opens in one transaction, so no node has the one without the other.
 */
import {ContractFunctionZeroDataError} from 'viem';
import {
	blockTimeMsOf,
	type ChainWithBlockTime,
} from '#lib/core/connection/block-time.js';
import {causeChain} from '#lib/core/transaction/error-chain.js';
import type {TableResolution} from './table';

/** The least time, whatever the chain: nodes lag behind a fast one too. */
const LEAST_MS = 5_000;

/**
 * How long a table may not be seen: a block and a half, which a node one block
 * behind has caught up within, and no more, for a wrong link waits it in full.
 */
export function tableNotSeenMs(chain: ChainWithBlockTime | undefined): number {
	return Math.max(1.5 * blockTimeMsOf(chain), LEAST_MS);
}

/** Between two looks. Another node may answer each, so it need not be a block. */
export const TABLE_NOT_SEEN_PAUSE_MS = 1_000;

/** Whether a contract was read where the node asked has none: the answer is empty. */
export function isNothingThere(error: unknown): boolean {
	return causeChain(error).some(
		(level) => level instanceof ContractFunctionZeroDataError,
	);
}

/**
 * `look`, again while it finds nothing at the address, for `within` at the most;
 * `onWaiting` is called once, when the first look found nothing.
 */
export async function onceTableSeen(
	look: () => Promise<TableResolution>,
	within: number,
	onWaiting?: () => void,
): Promise<TableResolution> {
	const start = performance.now();
	for (let first = true; ; first = false) {
		const resolution = await look();
		if (resolution.kind === 'table' || !resolution.nothingThere) {
			return resolution;
		}
		// a first look may itself have lasted that long, on a node slow to answer
		if (!first && performance.now() - start >= within) return resolution;
		if (first) onWaiting?.();
		await new Promise((resolve) =>
			setTimeout(resolve, TABLE_NOT_SEEN_PAUSE_MS),
		);
	}
}
