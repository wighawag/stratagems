// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

import {UsingCommitReveal} from "../../commit-reveal/UsingCommitReveal.sol";
import {UsingCommitRevealLobby} from "../../commit-reveal/UsingCommitRevealLobby.sol";
import {CommitReveal} from "../../commit-reveal/CommitReveal.sol";
import {TABLE_START_TIME} from "./TableStartTime.sol";

/// @dev A TABLE'S LOBBY ROUTE: the base's ({UsingCommitRevealLobby}), with
///      the table's cycles counted from {TABLE_START_TIME} as every other
///      route of a table counts them, since it is the route that starts a
///      table and anchors its cycle number.
///
///      AND IT REFUSES A CLOCK WHOSE CYCLES WOULD NOT FIT: a cell stores its
///      cycle in 24 bits, so a timed table's cycle is at least
///      {MIN_TABLE_CYCLE} seconds (counted from {TABLE_START_TIME}, a minute
///      long they fit for 30 years). A faster one would start and then refuse
///      every commit, reveal and settlement (`CycleTooFar`), its stakes held
///      for good, so it is never made ({_checkTable}, at creation).
contract StratagemsTableLobby is UsingCommitRevealLobby {
    /// @notice the shortest cycle (commit and reveal phases) a timed table may have
    uint256 internal constant MIN_TABLE_CYCLE = 60;

    /// @notice a timed table's cycle is shorter than {MIN_TABLE_CYCLE}
    error TableClockTooFast(uint256 cycleDuration);

    constructor(CommitRevealConfig memory config) UsingCommitReveal(config) {}

    function _checkTable(CommitReveal.Clock memory clock, bytes32) internal view virtual override {
        if (clock.policy == CyclePolicy.Manual) {
            return;
        }
        uint256 cycleDuration = clock.commitPhaseDuration + clock.revealPhaseDuration;
        if (cycleDuration < MIN_TABLE_CYCLE) {
            revert TableClockTooFast(cycleDuration);
        }
    }

    function _clock() internal view virtual override returns (CommitReveal.Clock memory clock) {
        clock = super._clock();
        if (CLOCK_PER_TABLE) {
            clock.startTime = TABLE_START_TIME;
        }
    }
}
