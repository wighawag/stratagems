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
contract StratagemsTableLobby is UsingCommitRevealLobby {
    constructor(CommitRevealConfig memory config) UsingCommitReveal(config) {}

    function _clock() internal view virtual override returns (CommitReveal.Clock memory clock) {
        clock = super._clock();
        if (CLOCK_PER_TABLE) {
            clock.startTime = TABLE_START_TIME;
        }
    }
}
