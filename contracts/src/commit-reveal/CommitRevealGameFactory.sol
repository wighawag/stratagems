// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ICommitRevealLobby} from "./interfaces/ICommitRevealLobby.sol";
import {UsingCommitRevealTypes} from "./interfaces/UsingCommitRevealTypes.sol";

/// @title Games for a fixed set of players, created by anyone
/// @notice Each game is an ADDRESS of its own: an EIP-1167 clone of one lobby
///         implementation (a game's router, deployed once with the lobby's
///         config), carrying the clock its creator chose as immutable args,
///         given its roster in the same transaction.
/// @dev WHY A CLONE, AND NOT A GAME ID INSIDE ONE CONTRACT. Everything a
///      client keys by is the game contract's address already (the stored
///      submission, the delegation, the indexer, a reveal service's slot), so
///      a game at an address of its own needs nothing new of any of them. A
///      game id would rewrite every one, the stored secret of a commitment
///      among them, which is a wire. A full deployment per game would work too,
///      and costs every route's code again.
///
///      THE CLOCK IS THE TABLE'S, THE REST IS THE IMPLEMENTATION'S. A game's
///      rules (its chunk, its costs) are immutables baked into its routes, so
///      every clone of one implementation plays by the same ones. Its clock
///      is not: the implementation's routes are built with `clockPerTable`
///      and read each table's from the nine bytes this factory appends to its
///      clone ({UsingCommitRevealTypes-TableClock}), so ONE implementation and
///      ONE factory make Manual tables and timed tables of any speed.
///
///      A TABLE THE GAME CANNOT PLAY IS NEVER MADE: `initializeLobby`, in the
///      same transaction, applies the constructor's rule to the clock (a
///      Manual clock with durations, or a timed one with a zero phase, is
///      refused), asks the game ({UsingCommitReveal-_checkTable}) and lets
///      it set the table up ({UsingCommitReveal-_onTableOpened}), and its
///      revert undoes the clone. The creator pays for that setup here.
contract CommitRevealGameFactory is UsingCommitRevealTypes {
    /// @notice A game was created, with `seats` seats, by `creator`, to play
    ///         `cycles` cycles on `clock` with the game's own `gameOptions`.
    event GameCreated(
        address indexed game,
        address indexed creator,
        uint8 seats,
        uint16 cycles,
        bytes32 gameOptions,
        TableClock clock
    );

    /// @notice the lobby implementation every game here is a clone of
    address public immutable IMPLEMENTATION;

    address[] internal _games;

    constructor(address implementation) {
        IMPLEMENTATION = implementation;
    }

    /// @notice Create a game of `seats` seats playing `cycles` cycles on
    ///         `clock`, with the caller as its creator.
    /// @param gameOptions What the game's own rules read at this table (zero
    ///        for none), checked by the game when the table is opened.
    /// @param clock How its cycle advances, and how long each phase lasts:
    ///        a Manual clock has both durations zero, a timed one neither.
    /// @dev The creator is the CALLER, never a parameter: naming somebody else
    ///      would hand them a game they did not ask for.
    function createGame(
        uint8 seats,
        uint16 cycles,
        bytes32 gameOptions,
        TableClock calldata clock
    ) external returns (address game) {
        game = Clones.cloneWithImmutableArgs(
            IMPLEMENTATION,
            abi.encodePacked(
                uint8(clock.cyclePolicy),
                clock.commitPhaseDuration,
                clock.revealPhaseDuration
            )
        );
        ICommitRevealLobby(game).initializeLobby(
            msg.sender,
            seats,
            cycles,
            gameOptions
        );
        _games.push(game);
        emit GameCreated(game, msg.sender, seats, cycles, gameOptions, clock);
    }

    /// @notice How many games this factory has created.
    function numGames() external view returns (uint256) {
        return _games.length;
    }

    /// @notice The games created, from `start`, at most `limit` of them.
    /// @dev A list rather than only the event, so a client discovers games
    ///      with one call on any node, without a log range.
    function getGames(
        uint256 start,
        uint256 limit
    ) external view returns (address[] memory games) {
        uint256 total = _games.length;
        if (start >= total) {
            return games;
        }
        uint256 end = start + limit > total ? total : start + limit;
        games = new address[](end - start);
        for (uint256 i = start; i < end; i++) {
            games[i - start] = _games[i];
        }
    }
}
