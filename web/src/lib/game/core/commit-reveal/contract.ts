/**
 * THE CLIENT OF THE COMMIT-REVEAL BASE: what a game hands this module.
 *
 * Every game on this template keeps the commit-reveal base
 * (`contracts/src/commit-reveal/`), and the base's surface is the same in all
 * of them: `getCycle`, `getCycleNumber`, `getAttendance`, `advanceCycle`,
 * `getReserve`, `withdrawFromReserve`, `getCommitment`, `makeCommitment`,
 * `reveal`, `acknowledgeMissedReveal` and `forfeitMissedReveal`, under those
 * names, with those signatures. ONE THING DIFFERS between games, and it is the
 * chunk a reveal opens: the game's typed routes take `Placement[]` in one game,
 * `Move[]` in another, and a struct of fleet actions and messages in a third
 * (Solidity has no generics, so the base hands each game the digest and a game
 * keeps its own typed `reveal`).
 *
 * So the module is generic over the identity and the action, the way the
 * skeleton beside it is, and a game tells it three things: which contract
 * (its address and ABI), how its identity is spelled as the contract's
 * `uint256 player`, and the ABI components of one action (or the shape of its
 * chunk), which is what the commitment hash is taken over.
 */
import type {Abi, AbiParameter} from 'viem';
import type {PlayerIdentity} from '../seams';

/** The game's contract: the one that inherits the base and routes to it. */
export type CommitRevealContract = {
	address: `0x${string}`;
	abi: Abi;
};

/**
 * What a game's ACTION is, to the contract, and what one CHUNK of a turn is.
 *
 * Most games reveal a chunk as one list of their action, and give only
 * `components`: the action struct's ABI, exactly as the game's `reveal`
 * declares it (`[{name: 'cellID', type: 'uint64'}]` for the reference game).
 * The action value itself is passed to viem as it is, so a game's action type
 * is the object viem encodes that struct from.
 *
 * A game whose chunk is NOT one list gives `chunk` instead (see
 * {@link ChunkShape}): conquest's chunk is its fleet actions and, in a turn's
 * last chunk, its messages.
 *
 * Either must match the game's Solidity digest exactly - same types, same
 * order. A mismatch is not a compile error and not a failed read: the commit
 * succeeds, and the reveal reverts with `CommitmentHashNotMatching` once the
 * player's stake is already bonded.
 */
export type ActionEncoding<TAction = any> =
	| {components: readonly AbiParameter[]; chunk?: undefined}
	| {components?: undefined; chunk: ChunkShape<TAction>};

/**
 * A CHUNK THAT IS A STRUCT, assembled from the turn's actions.
 *
 * THE TURN STAYS ONE LIST of the game's actions everywhere in the framework (the
 * submission, what is stored of it, the recovery check, the missed-reveal
 * settlement, a scheduler); only here is it shaped into what the contract
 * hashes and receives. The actions that `counts` are cut into chunks of
 * `actionsPerReveal`, exactly as a one-list chunk is; the others are CARRIED,
 * all of them in the turn's last chunk, and never change the cut. Each chunk is
 * then `assemble(counted, carried)` (carried empty for all but the last), hashed
 * as `abi.encode(secret, thatStruct, furtherActions)` and sent as the second
 * argument of `reveal` and `acknowledgeMissedReveal`.
 *
 * `components` is the chunk struct's ABI, as the game's `reveal` declares that
 * parameter, and `assemble` returns the object viem encodes it from.
 */
export type ChunkShape<TAction> = {
	components: readonly AbiParameter[];
	/** Whether this action counts toward `actionsPerReveal`. */
	counts: (action: TAction) => boolean;
	/** The struct one chunk is: its counted actions, and what it carries. */
	assemble: (
		counted: readonly TAction[],
		carried: readonly TAction[],
	) => unknown;
};

/**
 * How the game's identity is spelled as the base's `uint256 player`.
 *
 * Passed rather than imported, because this module is the framework and must
 * not name a game's identity (`test/identity-boundary.test.ts`). A game passes
 * `onchainIdentity` from `#lib/game/identity.js`, which is where its choice lives.
 */
export type OnchainIdentity<TIdentity extends PlayerIdentity> = (
	identity: TIdentity,
) => bigint;

/** What `getCommitment` returns: the head, its cycle, and what it bonds. */
export type CommitmentOnChain = {
	hash: `0x${string}`;
	cycleNumber: bigint;
	bond: bigint;
};
