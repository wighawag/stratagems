// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

import {UsingCommitReveal} from "../UsingCommitReveal.sol";
import {UsingCommitRevealLobby} from "../UsingCommitRevealLobby.sol";
import {CommitReveal} from "../CommitReveal.sol";

/// @title A game for the cycle policies and the tables, for their tests
/// @notice NOT DEPLOYED BY ANYTHING. The smallest game that plays a cycle: a
///         reserve with no token (funding it is entering, emptying it is
///         leaving), an order as its action, nothing charged, and the lobby
///         route. Deployed with a clock of its own it is a persistent world
///         with open entry, on any of the three policies
///         (`test/js/CyclePolicy.test.ts`); deployed with `clockPerTable` it
///         is a lobby implementation that {CommitRevealGameFactory} clones per
///         table, each on the clock its creator chose
///         (`test/js/CommitRevealTableClock.test.ts`). So the base's cycle and
///         its tables are tested with no game's contracts in them.
///
///         A contract of its own rather than more routes on
///         {CommitRevealStubGame} or {CommitRevealRosterStubGame}: both are
///         compiled unoptimised, at the code size limit.
contract CommitRevealTableStubGame is UsingCommitRevealLobby {
    struct Order {
        uint8 kind;
        uint64 quantity;
    }

    constructor(CommitRevealConfig memory config) UsingCommitReveal(config) {}

    function deposit(uint256 player, uint256 amount) external {
        _addToReserve(player, amount);
    }

    function withdraw(uint256 amount) external {
        _withdrawFromReserve(uint256(uint160(msg.sender)), amount);
    }

    function makeCommitment(
        uint256 player,
        bytes24 commitmentHash,
        uint256 bond
    ) external {
        _makeCommitment(_playerOf(msg.sender, player), commitmentHash, bond);
    }

    function cancelCommitment(uint256 player) external {
        _cancelCommitment(_playerOf(msg.sender, player));
    }

    function reveal(
        uint256 player,
        Order[] calldata orders,
        bytes32 secret,
        bytes24 furtherActions
    ) external {
        CommitReveal.Chunk memory chunk = _openChunk(
            player,
            bytes24(keccak256(abi.encode(secret, orders, furtherActions))),
            orders.length,
            furtherActions
        );
        _closeChunk(chunk, 0);
    }

    function forfeitMissedReveal(uint256 player) external {
        _forfeitMissedReveal(msg.sender, player);
    }

    function advanceCycle()
        external
        returns (uint64 cycleNumber, bool commiting)
    {
        return _advanceCycle();
    }

    function getReserve(uint256 player) external view returns (uint256) {
        return _reserveOf(player);
    }

    function getCommitment(
        uint256 player
    ) external view returns (Commitment memory) {
        return _commitmentOf(player);
    }

    function getCycle() external view returns (Cycle memory) {
        return _cycle();
    }

    /// @notice The clock this address plays by, as the base reads it.
    function getClock() external view returns (CommitReveal.Clock memory) {
        return _clock();
    }

    function getAttendance() external view returns (Attendance memory) {
        (uint64 cycleNumber, ) = _cycleNumber();
        return _attendance(cycleNumber);
    }
}
