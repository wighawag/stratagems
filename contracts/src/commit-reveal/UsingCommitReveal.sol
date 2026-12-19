// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

import {ITime} from "solidity-kit/solc_0_8/debug/time/interfaces/ITime.sol";
import {Delegation} from "@etherplay/delegation/contracts/Delegation.sol";
import {UsingCommitRevealEvents} from "./interfaces/UsingCommitRevealEvents.sol";
import {UsingCommitRevealErrors} from "./interfaces/UsingCommitRevealErrors.sol";
import {CommitReveal} from "./CommitReveal.sol";

/// @title UsingCommitReveal
/// @notice The {CommitReveal} library, wired to its configuration and to the
///         three seams a game varies at. What a game inherits to be a
///         commit-reveal game, and the reason it does not write one.
///
/// THE CONFIGURATION IS IMMUTABLE, so the hot path reads no storage for it:
/// the chunk size, the phase durations and the policy are compiled into each
/// route's bytecode by its constructor. Every route behind a router is built
/// with the same config, which is what the deploy script is for.
///
/// THE CLOCK HAS TWO SOURCES, ONE SOURCE FILE. A route built with
/// `clockPerTable` false (the persistent world's) reads the clock from its
/// immutables, as above. A route built with it true (a lobby
/// implementation's, cloned per table) reads the clock of the TABLE it runs
/// for, from the immutable args of the table's clone ({TableClock}): one
/// EXTCODECOPY of an account the call has already warmed. So one lobby
/// implementation and one factory serve tables of every speed, an offline
/// Manual table and an online timed one alike, and each table's creator
/// chooses its clock.
///
/// THREE SEAMS, AND NOTHING ELSE HERE IS VIRTUAL. {_playerOf} decides who the
/// caller acts for (an account through delegation by default, a token in a
/// custody game). {_forfeit} decides what a missed reveal costs (the bond out
/// of the reserve by default, custody of a token elsewhere). {_cycle} decides
/// where the cycle is (the three policies by default). A game overrides one
/// function per axis and touches no store and no other internal. Two more
/// are virtual for what a table adds: {_clock}, where the clock is read, and
/// {_checkTable}, whether the game can play a table it is asked to open.
///
/// AND THREE HOOKS, EMPTY HERE, for what a game does to ITS OWN state at the
/// three moments of a table only the base sees: {_onTableOpened} (the table
/// is made: a board, a puzzle's setup), {_onTableStarted} (its members are
/// fixed: a home each) and {_onMemberForfeited} (its creator declared a
/// member gone). A game overrides them in the lobby route it builds on
/// {UsingCommitRevealLobby}, which is the one route that reaches them. Each
/// runs once per table (or once per member forfeited), outside every reveal
/// phase of the cycle it writes for, so what it writes is the same for every
/// reveal of that cycle, in whatever order they land. A fourth,
/// {_onRevealMissed}, runs once per missed commitment, with the cycle it was
/// made in, for a penalty that is game state dated by that cycle.
///
/// A GAME'S ACTIONS NEVER COME IN. A game keeps its own typed routes, hashes
/// its own action type in the one encoding
/// `bytes24(keccak256(abi.encode(secret, actions, furtherActions)))`, and
/// calls {_openChunk} with the digest and the count, resolves its actions,
/// then calls {_closeChunk} with what they cost. The settlement of a missed
/// reveal shown the chunks is the same pair, opened with {_openMissedChunk}
/// and closed with the game's penalty.
abstract contract UsingCommitReveal is
    UsingCommitRevealEvents,
    UsingCommitRevealErrors
{
    /// @notice the timestamp (in seconds) at which the game starts, in its
    ///         commit phase
    uint256 internal immutable START_TIME;
    /// @notice the duration of the commit phase in seconds
    uint256 internal immutable COMMIT_PHASE_DURATION;
    /// @notice the duration of the reveal phase in seconds
    uint256 internal immutable REVEAL_PHASE_DURATION;
    /// @notice a time source for tests and local play, or zero for the chain's
    ITime internal immutable TIME;
    /// @notice THE CHUNK: how many actions one reveal transaction may carry.
    /// @dev It bounds the TRANSACTION and not the TURN. A turn arrives in as
    ///      many reveals as it takes; a cap on how many actions a turn may
    ///      contain is a game RULE, and the base takes no position on it.
    uint256 internal immutable ACTIONS_PER_REVEAL;
    /// @notice how the cycle advances: see {UsingCommitRevealTypes-CyclePolicy}
    CyclePolicy internal immutable CYCLE_POLICY;
    /// @notice whether the clock is the table's rather than these immutables'
    ///         (see {UsingCommitRevealTypes-CommitRevealConfig-clockPerTable})
    bool internal immutable CLOCK_PER_TABLE;

    /// @dev The EIP-1167 runtime OpenZeppelin's `Clones` deploys, around the
    ///      implementation's address (bytes 10 to 29): its first ten bytes and
    ///      its last fifteen, which a table's clone must carry for its args
    ///      (bytes 45 on) to be read as a clock.
    bytes10 private constant CLONE_PREFIX = 0x363d3d373d3d3d363d73;
    bytes15 private constant CLONE_SUFFIX = 0x5af43d82803e903d91602b57fd5bf3;

    constructor(CommitRevealConfig memory config) {
        // THE ARITHMETIC THE WHOLE CYCLE RESTS ON, checked once here rather
        // than trusted forever. A cycle is a commit phase followed by a reveal
        // phase and nothing else, so a commitment made in the CURRENT cycle is
        // always still openable. A zero phase punches a hole straight through
        // that - a zero reveal phase makes every commitment unopenable and a
        // zero commit phase makes every commitment impossible - and the hole
        // is silent, because it costs the first player their stake rather than
        // reverting anything. A manual game has no clock, so durations there
        // would describe a schedule that does not exist: refused too.
        //
        // A ROUTE READING THE TABLE'S CLOCK HAS NONE OF ITS OWN, so every
        // clock field is zero there (a value set would read as a clock that
        // plays, and none does); the rule is applied to each table's clock
        // where the table is opened instead ({_openRoster}).
        if (config.clockPerTable) {
            if (
                config.startTime != 0 ||
                config.commitPhaseDuration != 0 ||
                config.revealPhaseDuration != 0 ||
                config.cyclePolicy != CyclePolicy.Timed
            ) {
                revert InvalidCycleConfiguration();
            }
        } else {
            _requireValidClock(
                config.cyclePolicy,
                config.commitPhaseDuration,
                config.revealPhaseDuration
            );
        }

        // THE SAME CLASS OF HOLE, one level down. A chunk of zero actions makes
        // every reveal revert, so every turn is committed and none can ever be
        // opened, and the bond is taken by the settlement.
        if (config.actionsPerReveal == 0) {
            revert InvalidActionsPerReveal();
        }

        START_TIME = config.startTime;
        COMMIT_PHASE_DURATION = config.commitPhaseDuration;
        REVEAL_PHASE_DURATION = config.revealPhaseDuration;
        TIME = config.time;
        ACTIONS_PER_REVEAL = config.actionsPerReveal;
        CYCLE_POLICY = config.cyclePolicy;
        CLOCK_PER_TABLE = config.clockPerTable;
    }

    //-------------------------------------------------------------------------
    // RESERVE
    //-------------------------------------------------------------------------

    function _reserveOf(uint256 player) internal view returns (uint256) {
        return CommitReveal.reserveOf(player);
    }

    /// @notice Credit a reserve, and make its holder a member.
    /// @dev WHAT MAKES SOMEONE A MEMBER IS THE GAME'S ANSWER, and a reserve
    ///      game's is a funded reserve: holding one is exactly what lets an
    ///      account play, so it is what the cycle waits for. A game whose
    ///      entry is custody of a token calls {_takeSeat} from wherever
    ///      custody is taken instead, and never funds a reserve.
    ///
    ///      UNDER A CLOSED ROSTER a funded reserve is a SEAT ({_openRoster}):
    ///      refused once the game has started or when every seat is taken,
    ///      and waited for only from the start.
    function _addToReserve(uint256 player, uint256 amount) internal {
        uint256 newAmount = CommitReveal.deposit(player, amount);
        if (newAmount != 0) {
            _takeSeat(player);
        }
    }

    /// @notice Debit a reserve on its owner's request; emptying it is leaving.
    /// @dev Leaving settles nothing and costs nothing beyond the departure:
    ///      leaving the set the cycle waits for and being punished for going
    ///      silent are different questions, and only the first is the cycle's.
    function _withdrawFromReserve(uint256 player, uint256 amount) internal {
        uint256 newAmount = CommitReveal.withdraw(player, amount);
        if (newAmount == 0) {
            _leaveSeat(player);
        }
    }

    //-------------------------------------------------------------------------
    // A CLOSED ROSTER
    //-------------------------------------------------------------------------

    /// @notice Make this a game for a fixed set of members: `seats` of them,
    ///         seated by funding a reserve, started by `creator`, ending
    ///         `cycles` cycles after its start, with `options` for the game.
    /// @dev OPT-IN, AND ONCE. A game that never calls this (the persistent
    ///      world) has open entry, exactly as before rosters existed. A game
    ///      cloned per table calls it from its initialiser, in the same
    ///      transaction as the clone is made, so nobody can open it first.
    ///
    ///      The roster's rules, in one place: a seat is taken by funding a
    ///      reserve while the game has not started and a seat is free; a
    ///      seated member may top up at any time; emptying a reserve is
    ///      leaving (before the start the seat can be taken again, after it
    ///      nobody joins); the creator starts the game once two are seated
    ///      ({_startGame}), and may forfeit a member who has not acted
    ///      ({_forfeitMember}); after its last cycle nobody commits, advances
    ///      or is forfeited ({_hasEnded}), while that cycle's reveals and every
    ///      missed reveal's settlement still go through.
    ///
    ///      THE TABLE IS CHECKED HERE, BEFORE ANYTHING IS OPENED: its clock
    ///      against the constructor's rule (a table's clock is its creator's
    ///      choice, so this is where the rule meets it), then by the game
    ///      ({_checkTable}). The factory calls this in the transaction that
    ///      makes the clone, so a table the game cannot play is never made.
    ///      Once it is opened the game sets it up ({_onTableOpened}), in that
    ///      same transaction.
    function _openRoster(
        address creator,
        uint8 seats,
        uint16 cycles,
        bytes32 options
    ) internal {
        CommitReveal.Clock memory clock = _clock();
        _requireValidClock(
            clock.policy,
            clock.commitPhaseDuration,
            clock.revealPhaseDuration
        );
        _checkTable(clock, options);
        CommitReveal.openRoster(creator, seats, cycles, options);
        _onTableOpened(creator, seats, cycles, options);
    }

    /// @notice WHETHER THE GAME CAN PLAY THIS TABLE: its clock (already
    ///         lawful) and its options. Revert to refuse it.
    /// @dev The base accepts every lawful clock and reads no option. A game
    ///      that reads its options, or plays only some clocks, overrides this
    ///      in the lobby route it builds on {UsingCommitRevealLobby}, so a bad
    ///      option is refused at creation rather than met in a reveal, where
    ///      a game must not revert on what the table holds.
    function _checkTable(
        CommitReveal.Clock memory clock,
        bytes32 options
    ) internal view virtual {}

    /// @notice THE TABLE IS OPENED: what the game writes for it before anyone
    ///         is seated (a board, a puzzle's or a mission's initial state).
    /// @dev Called once per table, at the end of {_openRoster}, with what the
    ///      roster was opened with; the roster and the options are already
    ///      stored ({_roster}, {_gameOptions}) and the clock is {_clock}'s.
    ///      Nobody is seated yet.
    ///
    ///      IT MAY REVERT, and the table is then never made: the factory's
    ///      transaction, clone included, is undone, exactly as when
    ///      {_checkTable} refuses. This is also where a game refuses a number
    ///      of seats or of cycles it does not play, which {_checkTable} is
    ///      not shown.
    ///
    ///      WHO PAYS, AND WHAT BOUNDS IT: the table's creator, in the
    ///      transaction that creates it. Nothing here depends on who plays,
    ///      so its cost is a function of what the table is opened with (its
    ///      seats, its cycles, its options) and nothing else, and the game
    ///      must bound it there: a setup that grows with one of them needs a
    ///      limit on it, refused above it, or no transaction can create the
    ///      table.
    function _onTableOpened(
        address creator,
        uint8 seats,
        uint16 cycles,
        bytes32 options
    ) internal virtual {}

    /// @notice THE TABLE HAS STARTED: what the game writes for its members,
    ///         now that they are fixed (a home each, a starting hand).
    /// @param firstCycle The cycle whose commit phase has just opened.
    /// @dev Called once per table, at the end of {_startGame}: the members
    ///      are {_members} (nobody joins after the start), the roster says
    ///      started, the end is fixed ({_lastCycleNumber}) and nobody has
    ///      committed, so every commitment of the game is made against what
    ///      this wrote.
    ///
    ///      IT MAY REVERT, and the start is then refused: the roster stays
    ///      open, so members may still leave and take their stake with them.
    ///      A game whose start can never succeed for a table should have
    ///      refused that table in {_onTableOpened}.
    ///
    ///      WHO PAYS, AND WHAT BOUNDS IT: whoever starts the table (its
    ///      creator, or a delegate of theirs). A loop over the members is
    ///      bounded by the roster's seats, at most 255, and a game whose
    ///      per-member setup is dear lowers that bound by refusing more seats
    ///      in {_onTableOpened}.
    function _onTableStarted(uint64 firstCycle) internal virtual {}

    /// @notice A MEMBER WAS FORFEITED BY THE CREATOR: what that means in the
    ///         game's own state (what they held, whether they still score).
    /// @param cycleNumber The cycle in whose commit phase it happened.
    /// @dev Called at the end of {_forfeitMember}: the member's seat is
    ///      already gone and the cycle no longer waits for them.
    ///
    ///      NOT {_forfeit}, ON PURPOSE. {_forfeit} is what a MISSED REVEAL
    ///      costs, and a game whose stake is custody takes the whole stake
    ///      there whatever the amount. The creator's forfeit is bounded to
    ///      declaring the obvious ({CommitReveal-forfeitMember}): it must not
    ///      become a way for one member to cost another their stake for one
    ///      commit phase missed. What a game takes here is its own decision,
    ///      in its own state.
    ///
    ///      IT MUST NOT REVERT ON WHAT THE TABLE HOLDS, for the reason a
    ///      reveal must not: a member who cannot be forfeited is waited for
    ///      for good, and under the manual policy that is a table nobody can
    ///      move. It runs in a commit phase only, so no reveal of that cycle
    ///      can land before it.
    ///
    ///      TWO THINGS IT DOES NOT COME BEFORE. Commitments already made in
    ///      that commit phase were made against the board as it was (unlike
    ///      {_onTableStarted}, which precedes them all). And the member may
    ///      still hold a commitment of an EARLIER cycle that nobody settled:
    ///      its settlement lands before or after this, so the game's penalty
    ///      for a missed reveal must neither revert on nor branch on what
    ///      this wrote.
    function _onMemberForfeited(
        uint256 player,
        uint64 cycleNumber
    ) internal virtual {}

    /// @notice Seat a player, and wait for them if the game has started (or
    ///         has open entry). What a custody game calls where it takes
    ///         custody, in place of {_startWaitingFor}.
    function _takeSeat(uint256 player) internal {
        if (CommitReveal.seat(player)) {
            CommitReveal.startWaitingFor(player);
        }
    }

    /// @notice Leave: stop waiting for this player and free their seat.
    function _leaveSeat(uint256 player) internal {
        CommitReveal.releaseSeat(player);
        CommitReveal.stopWaitingFor(player);
    }

    /// @notice Start a game with a closed roster.
    /// @param sender Who is starting it, normally `msg.sender`: the creator,
    ///        or a delegate of theirs (their browser's key).
    function _startGame(address sender) internal returns (uint64 cycleNumber) {
        Delegation.requireAccountFor(sender, _requireRosterCreator());
        CommitReveal.Clock memory clock = _clock();
        cycleNumber = CommitReveal.start(clock, _cycle(), _timeFor(clock));
        _onTableStarted(cycleNumber);
    }

    /// @notice The creator's forfeit of a member who has not acted in the
    ///         current phase. See {CommitReveal-forfeitMember}. The game is
    ///         told ({_onMemberForfeited}).
    /// @param sender Who is forfeiting, normally `msg.sender`: the creator,
    ///        or a delegate of theirs.
    function _forfeitMember(address sender, uint256 player) internal {
        Delegation.requireAccountFor(sender, _requireRosterCreator());
        (uint64 cycleNumber, bool commiting) = _cycleNumber();
        CommitReveal.forfeitMember(player, cycleNumber, commiting);
        _onMemberForfeited(player, cycleNumber);
    }

    function _roster() internal view returns (Roster memory) {
        return CommitReveal.roster();
    }

    function _members() internal view returns (uint256[] memory) {
        return CommitReveal.members();
    }

    /// @notice WHAT THE GAME READS AT THIS TABLE, as its creator chose it.
    /// @dev Opaque to the base, and how a game's routes learn what was
    ///      chosen at creation: each route is its own contract behind the
    ///      router, so only the game's own lobby route is there when a table
    ///      is opened ({_onTableOpened}), and every other route reads this.
    ///      A game decodes it in its own routes (and refuses what it cannot
    ///      read, in {_checkTable}); zero under open entry, and wherever the
    ///      creator sent none.
    function _gameOptions() internal view returns (bytes32) {
        return CommitReveal.gameOptions();
    }

    /// @notice THE END'S HOOK: the last cycle this game plays, or zero if it
    ///         has none (open entry, or a roster not started yet).
    function _lastCycleNumber() internal view returns (uint64) {
        return CommitReveal.lastCycleNumber();
    }

    /// @notice THE END'S HOOK: whether the game has played its last cycle.
    /// @dev A comparison, never an event: nothing runs at the moment a game
    ///      ends, so a game's own routes (a settlement, a score) ask this.
    function _hasEnded() internal view returns (bool) {
        (uint64 cycleNumber, ) = _cycleNumber();
        return CommitReveal.isPastTheEnd(cycleNumber);
    }

    /// @dev The creator, or a revert: under open entry there is nobody to
    ///      ask, and `Delegation` would read a zero creator as "the sender".
    function _requireRosterCreator() private view returns (address) {
        Roster memory opened = CommitReveal.roster();
        if (opened.seats == 0) {
            revert NoRoster();
        }
        return opened.creator;
    }

    //-------------------------------------------------------------------------
    // WHO THE CYCLE WAITS FOR
    //-------------------------------------------------------------------------

    /// @notice Start blocking the cycle on this player. Idempotent.
    function _startWaitingFor(uint256 player) internal {
        CommitReveal.startWaitingFor(player);
    }

    /// @notice Stop blocking the cycle on this player. Idempotent.
    function _stopWaitingFor(uint256 player) internal {
        CommitReveal.stopWaitingFor(player);
    }

    function _isWaitedFor(uint256 player) internal view returns (bool) {
        return CommitReveal.isWaitedFor(player);
    }

    /// @notice The denominator, and how much of it has acted this cycle.
    function _attendance(
        uint64 cycleNumber
    ) internal view returns (Attendance memory) {
        return CommitReveal.attendance(cycleNumber);
    }

    //-------------------------------------------------------------------------
    // COMMIT / REVEAL
    //-------------------------------------------------------------------------

    function _commitmentOf(
        uint256 player
    ) internal view returns (Commitment memory) {
        return CommitReveal.commitmentOf(player);
    }

    /// @notice The cycle `player`'s open commitment was made in, zero for
    ///         none. ONE SLOT, where {_commitmentOf} loads the commitment's two:
    ///         for a game that reads only when a player committed (a penalty
    ///         dated by the missed cycle, read at every touch of what it owns).
    function _committedCycleOf(uint256 player) internal view returns (uint64) {
        return CommitReveal.committedCycleOf(player);
    }

    /// @notice Bond part of a reserve to a turn this cycle. `player` must
    ///         already be resolved by {_playerOf}.
    function _makeCommitment(
        uint256 player,
        bytes24 commitmentHash,
        uint256 bond
    ) internal {
        (uint64 cycleNumber, bool commiting) = _cycleNumber();
        CommitReveal.commit(
            player,
            commitmentHash,
            bond,
            cycleNumber,
            commiting
        );
    }

    /// @notice Take a commitment back while its commit phase is still open.
    ///         `player` must already be resolved by {_playerOf}.
    function _cancelCommitment(uint256 player) internal {
        (uint64 cycleNumber, bool commiting) = _cycleNumber();
        CommitReveal.cancel(player, cycleNumber, commiting);
    }

    /// @notice Check one chunk of a reveal, before the game resolves it.
    /// @param digest The game's hash of the chunk, in the one encoding:
    ///        `bytes24(keccak256(abi.encode(secret, actions, furtherActions)))`.
    /// @param numActions How many actions the chunk carries.
    /// @param furtherActions The hash of the next chunk, or zero for the last.
    /// @return chunk What {_closeChunk} needs once the game has resolved it.
    /// @dev ANYONE MAY REVEAL, which is why this takes no sender: a reveal is
    ///      validated by the hash, and accepting it from anyone is what stops
    ///      an offline player forfeiting.
    ///
    ///      ORDER INDEPENDENCE IS THE GAME'S TO KEEP between this call and the
    ///      next. Reveals arrive in whatever order the mempool delivers them,
    ///      and the board after a cycle must not depend on that: accumulate,
    ///      never branch on what another reveal of the same cycle could have
    ///      changed. See `AGENTS.md`, "Commit-reveal rules".
    function _openChunk(
        uint256 player,
        bytes24 digest,
        uint256 numActions,
        bytes24 furtherActions
    ) internal view returns (CommitReveal.Chunk memory chunk) {
        (uint64 cycleNumber, bool commiting) = _cycleNumber();
        return
            CommitReveal.openChunk(
                player,
                cycleNumber,
                commiting,
                digest,
                numActions,
                furtherActions,
                ACTIONS_PER_REVEAL
            );
    }

    /// @notice Check one chunk of a MISSED reveal: a commitment whose cycle is
    ///         over, settled by being shown what it committed to.
    /// @dev ANYONE MAY SETTLE THIS WAY, because nothing in it can hurt the
    ///      player more than their own silence already has: the chain checks
    ///      that the chunks are exactly what was committed, the game takes its
    ///      penalty for exactly those actions, and the surplus of the bond goes
    ///      back to the player. Nobody but the player receives anything, so a
    ///      stranger settling gains nothing either, which is what makes it safe
    ///      to leave open. Who can is whoever holds the chunks: the player's
    ///      own client, a reveal service, a world playing its own seats.
    ///
    ///      Why it exists at all: a bond may exceed what the turn costs, since a
    ///      bond equal to the exact cost tells everyone how many actions the
    ///      commitment hides. Without the chunks the contract cannot tell the
    ///      surplus from the stake, so forfeiting all of it would punish the
    ///      hiding rather than the silence. See {_forfeitMissedReveal} for the
    ///      settlement that is not shown the chunks.
    function _openMissedChunk(
        uint256 player,
        bytes24 digest,
        uint256 numActions,
        bytes24 furtherActions
    ) internal view returns (CommitReveal.Chunk memory chunk) {
        (uint64 cycleNumber, ) = _cycleNumber();
        return
            CommitReveal.openMissedChunk(
                player,
                cycleNumber,
                digest,
                numActions,
                furtherActions,
                ACTIONS_PER_REVEAL
            );
    }

    /// @notice Apply an opened chunk: charge its cost (a reveal) or forfeit
    ///         its penalty (a missed reveal), and move the chain on.
    /// @param amount For a reveal, what the game's resolution reports the
    ///        chunk cost, taken from the bond and the reserve; a chunk costing
    ///        more than the bond still holds is refused. For a missed reveal,
    ///        the game's penalty for the chunk's actions, capped at the bond
    ///        and handed to {_forfeit}.
    /// @return taken What was charged, or what {_forfeit} took.
    function _closeChunk(
        CommitReveal.Chunk memory chunk,
        uint256 amount
    ) internal returns (uint256 taken) {
        if (!chunk.missed) {
            CommitReveal.closeRevealedChunk(chunk, amount);
            return amount;
        }
        // The missed cycle, read while the commitment still holds it: the last
        // chunk closes it.
        uint64 missedCycle =
            chunk.furtherActions == bytes24(0)
                ? CommitReveal.committedCycleOf(chunk.player)
                : 0;
        uint256 charged = CommitReveal.closeMissedChunk(chunk, amount);
        taken = _forfeit(chunk.player, charged);
        emit CommitmentVoid(
            chunk.player,
            chunk.cycleNumber,
            chunk.commitmentHash,
            chunk.furtherActions,
            taken
        );
        if (missedCycle != 0) {
            _onRevealMissed(chunk.player, missedCycle);
        }
    }

    /// @notice Settle a missed reveal WITHOUT its chunks: the whole remaining
    ///         bond is forfeited.
    /// @param sender Who is settling, normally `msg.sender`.
    /// @param id The identity, as the client named it.
    /// @dev ONLY THE PLAYER OR THEIR DELEGATE, resolved here through
    ///      {_playerOf} so that no route can skip it. A stranger could
    ///      otherwise take a bond whose surplus the player could have
    ///      recovered by settling with the chunks. A player who has lost their
    ///      plan, or who simply wants to play again, still has this route, and
    ///      it is always available: it needs nothing but the identity.
    ///
    ///      LIVENESS IS UNCHANGED BY IT. A member whose past commitment nobody
    ///      settles cannot commit, so the cycle waits for them exactly as for a
    ///      member who does not commit: under a timed policy the clock moves on
    ///      and only early advance is lost.
    function _forfeitMissedReveal(address sender, uint256 id) internal {
        uint256 player = _playerOf(sender, id);
        (uint64 cycleNumber, ) = _cycleNumber();
        uint64 missedCycle = CommitReveal.committedCycleOf(player);
        (bytes24 head, uint256 bond) = CommitReveal.voidCommitment(
            player,
            cycleNumber
        );
        uint256 forfeited = _forfeit(player, bond);
        emit CommitmentVoid(player, cycleNumber, head, bytes24(0), forfeited);
        _onRevealMissed(player, missedCycle);
    }

    //-------------------------------------------------------------------------
    // ADVANCING THE CYCLE
    //-------------------------------------------------------------------------

    /// @notice Move the cycle on, if the rules already permit it.
    /// @dev ITS OWN TRANSACTION, NEVER A RIDER ON THE LAST REVEAL: advancing
    ///      inside a reveal would make that call mean something different
    ///      depending on whether you happened to be last, would make its gas
    ///      depend on winning a race, and would not be retriable. Permissionless
    ///      but strictly conditional, so letting anyone call it grants nothing.
    ///      See {CommitReveal-advance} for unanimity and for why it only ever
    ///      widens a window.
    function _advanceCycle()
        internal
        returns (uint64 cycleNumber, bool commiting)
    {
        CommitReveal.Clock memory clock = _clock();
        return CommitReveal.advance(clock, _cycle(), _timeFor(clock));
    }

    //-------------------------------------------------------------------------
    // THE SEAMS
    //-------------------------------------------------------------------------

    /// @notice WHO THE CALLER IS ACTING FOR, having checked that they may.
    /// @param sender The account or key that sent the transaction.
    /// @param id The identity, as the client named it.
    /// @return player The identity this action is filed under, which is what
    ///         every record in {CommitReveal} is keyed by.
    /// @dev THE DEFAULT IS AN ADDRESS GAME: the identity is the account, and
    ///      the only question is authority, answered by the delegation
    ///      library, so a local signer may act for the account that authorised
    ///      it. A token game overrides this to resolve a token and check that
    ///      the caller may act for its owner. RESOLUTION AND AUTHORITY ARE ONE
    ///      FUNCTION ON PURPOSE: splitting them would let a caller reach a
    ///      resolved identity without having passed the check.
    function _playerOf(
        address sender,
        uint256 id
    ) internal view virtual returns (uint256 player) {
        // An identity that is not an address CANNOT BE ONE HERE: two ids that
        // differ above the 160th bit would otherwise be the same player,
        // sharing one reserve and one commitment, with nothing raised anywhere.
        if (id > type(uint160).max) {
            revert InvalidPlayer(id);
        }
        // Zero means "whoever is calling", which the library resolves.
        return
            uint256(
                uint160(
                    Delegation.requireAccountFor(sender, address(uint160(id)))
                )
            );
    }

    /// @notice WHAT NOT REVEALING COSTS.
    /// @param amount What the settlement says is at stake: the game's penalty
    ///        for the chunks it was shown, or the whole remaining bond when it
    ///        was shown none.
    /// @return forfeited How much of it was taken, for the event.
    /// @dev The framework's only requirement is that SOMETHING is lost: a
    ///      player who dislikes what they committed to can always go quiet.
    ///      The default takes the amount out of the reserve and leaves it in
    ///      the contract. A game whose stake is custody of a token seizes the
    ///      token here instead and returns zero - on BOTH settlement routes,
    ///      since a custody game bonds nothing and "only the penalty for what
    ///      was committed" would otherwise cost a player nothing.
    ///
    ///      NOTHING FORFEITED GOES TO WHOEVER SETTLED. A settler that could
    ///      profit would race the player for their own surplus.
    function _forfeit(
        uint256 player,
        uint256 amount
    ) internal virtual returns (uint256 forfeited) {
        return CommitReveal.debit(player, amount);
    }

    /// @notice A missed commitment has closed: what the game does about the
    ///         cycle it missed. Empty by default.
    /// @param cycleNumber The cycle the commitment was made in, which it no
    ///        longer holds.
    /// @dev ONCE PER COMMITMENT, after its last {_forfeit}, on both settlement
    ///      routes: the last chunk shown ({_closeChunk}), or none
    ///      ({_forfeitMissedReveal}). {_forfeit} runs once per missed chunk and
    ///      is not told the cycle; a game whose penalty is game state dated by
    ///      the missed cycle (a miss counted, a system left unattended) folds it
    ///      here, once.
    function _onRevealMissed(
        uint256 player,
        uint64 cycleNumber
    ) internal virtual {}

    /// @notice WHERE THE CYCLE IS. The seam the cycle policy varies at.
    /// @dev A game with a fourth policy overrides this one function; a game
    ///      whose clock comes from elsewhere overrides {_clock} instead.
    ///      {_cycleNumber} is derived from it rather than the other way round.
    function _cycle() internal view virtual returns (Cycle memory) {
        CommitReveal.Clock memory clock = _clock();
        return CommitReveal.cycle(clock, _timeFor(clock));
    }

    /// @notice The cycle as everything inside this contract asks about it.
    /// @dev Deliberately NOT virtual: {_cycle} is the seam.
    function _cycleNumber()
        internal
        view
        returns (uint64 cycleNumber, bool commiting)
    {
        Cycle memory current = _cycle();
        return (current.cycleNumber, current.commiting);
    }

    //-------------------------------------------------------------------------
    // INTERNALS
    //-------------------------------------------------------------------------

    /// @notice THE CLOCK THIS ADDRESS PLAYS BY: the table's, read from its
    ///         clone, or this deployment's immutables.
    /// @dev VIRTUAL, so a game with a clock of yet another source overrides
    ///      this one function, and the cycle, its start and its advance all
    ///      read the same clock ({_cycle} alone would leave {_startGame} and
    ///      {_advanceCycle} anchoring on another).
    function _clock()
        internal
        view
        virtual
        returns (CommitReveal.Clock memory)
    {
        if (CLOCK_PER_TABLE) {
            return _tableClock();
        }
        return
            CommitReveal.Clock({
                policy: CYCLE_POLICY,
                startTime: START_TIME,
                commitPhaseDuration: COMMIT_PHASE_DURATION,
                revealPhaseDuration: REVEAL_PHASE_DURATION
            });
    }

    /// @notice The table's clock, from the immutable args of its clone
    ///         ({TableClock}).
    /// @dev Under the clone, router and route delegate calls `address()` is
    ///      the table's clone, already warm, so this is one EXTCODECOPY of its
    ///      first 64 bytes. The EIP-1167 prefix and suffix are checked first:
    ///      anything else at this address (the world's proxy, the route
    ///      itself, a router called directly) is refused rather than read as
    ///      a clock. A clone without args reads as a timed clock of zero
    ///      phases, which {_openRoster} refuses, so no such table opens.
    function _tableClock()
        internal
        view
        returns (CommitReveal.Clock memory clock)
    {
        bytes32 head;
        bytes32 tail;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            extcodecopy(address(), ptr, 0, 64)
            head := mload(ptr)
            tail := mload(add(ptr, 32))
        }
        // bytes 0..9 the prefix; bytes 30..44 the suffix, which straddles
        // the first word's last two bytes and the second word's first 13.
        if (
            bytes10(head) != CLONE_PREFIX ||
            bytes15((head << 240) | (tail >> 16)) != CLONE_SUFFIX
        ) {
            revert NotATableClone();
        }
        // bytes 45..53: [cyclePolicy:1][commit:4][reveal:4], from tail's 13th.
        uint256 args = uint256(tail << 104);
        uint8 policy = uint8(args >> 248);
        if (policy > uint8(type(CyclePolicy).max)) {
            revert InvalidCycleConfiguration();
        }
        clock.policy = CyclePolicy(policy);
        clock.commitPhaseDuration = uint32(args >> 216);
        clock.revealPhaseDuration = uint32(args >> 184);
    }

    /// @notice THE CONSTRUCTOR'S RULE for a clock: a Manual one has both
    ///         durations zero, a timed one both non-zero. Why, at the
    ///         constructor.
    function _requireValidClock(
        CyclePolicy policy,
        uint256 commitPhaseDuration,
        uint256 revealPhaseDuration
    ) internal pure {
        if (policy == CyclePolicy.Manual) {
            if (commitPhaseDuration != 0 || revealPhaseDuration != 0) {
                revert InvalidCycleConfiguration();
            }
        } else if (commitPhaseDuration == 0 || revealPhaseDuration == 0) {
            revert InvalidCycleConfiguration();
        }
    }

    /// @notice The time a clock is read at: none under the manual policy.
    function _timeFor(
        CommitReveal.Clock memory clock
    ) internal view returns (uint256) {
        return clock.policy == CyclePolicy.Manual ? 0 : _timestamp();
    }

    /// @notice The chain's time, or a test's.
    function _timestamp() internal view returns (uint256) {
        if (address(TIME) == address(0)) {
            return block.timestamp;
        }
        return TIME.timestamp();
    }
}
