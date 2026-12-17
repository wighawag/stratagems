// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

import {UsingCommitReveal} from "./UsingCommitReveal.sol";
import {UsingCommitRevealLobby} from "./UsingCommitRevealLobby.sol";

/// @dev The lobby route of a game that checks nothing of its tables beyond
///      their clock and writes nothing of its own when one is opened,
///      started or loses a member: {UsingCommitRevealLobby}, built with the
///      base's config.
contract CommitRevealLobby is UsingCommitRevealLobby {
    constructor(CommitRevealConfig memory config) UsingCommitReveal(config) {}
}
