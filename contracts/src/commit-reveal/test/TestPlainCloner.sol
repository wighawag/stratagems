// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ICommitRevealLobby} from "../interfaces/ICommitRevealLobby.sol";

/// @dev TEST ONLY: a plain EIP-1167 clone of a lobby implementation, with no
///      clock appended, opened at once. What `Lobby.test.ts` shows a table's
///      routes refuse to open (its clock reads as timed with zero phases).
contract TestPlainCloner {
    function cloneAndOpen(
        address implementation
    ) external returns (address game) {
        game = Clones.clone(implementation);
        ICommitRevealLobby(game).initializeLobby(msg.sender, 2, 10, bytes32(0));
    }
}
