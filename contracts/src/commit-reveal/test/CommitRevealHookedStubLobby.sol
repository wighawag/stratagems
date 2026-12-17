// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

import {UsingCommitReveal} from "../UsingCommitReveal.sol";
import {UsingCommitRevealLobby} from "../UsingCommitRevealLobby.sol";

/// @title A lobby route that sets its tables up, for the hooks' tests
/// @notice NOT DEPLOYED BY ANYTHING. What a game's own lobby route looks
///         like when it overrides the base's three hooks
///         ({UsingCommitReveal-_onTableOpened}, {_onTableStarted},
///         {_onMemberForfeited}), reduced to what shows each was called, with
///         what, and with the table in which state. Cloned directly by
///         {CommitRevealGameFactory} (no router: one route is the whole of
///         it). `test/js/CommitRevealHooks.test.ts` drives it.
contract CommitRevealHookedStubLobby is UsingCommitRevealLobby {
    /// @notice the most seats this stub's tables have, as a game bounds what
    ///         its start pays for
    uint8 public constant MAX_SEATS = 4;
    /// @notice the options a test sends for a table whose start is refused
    bytes32 public constant UNSTARTABLE_OPTIONS = bytes32(uint256(0x57a11));

    error TooManySeats(uint8 seats);
    error StartRefused();

    /// @notice What the opening hook was given, and what the table held then.
    event TableSetUp(
        address creator,
        uint8 seats,
        uint16 cycles,
        bytes32 options,
        uint8 storedSeats,
        bytes32 storedOptions,
        uint256 seated
    );
    /// @notice What the start hook was given, and what the table held then.
    event MembersSetUp(
        uint64 firstCycle,
        uint256[] members,
        bool started,
        uint64 lastCycleNumber
    );
    /// @notice What the forfeit hook was given, and what the table held then.
    event MemberWrittenOff(
        uint256 player,
        uint64 cycleNumber,
        uint256 membersLeft,
        bool stillWaitedFor
    );

    /// @notice how many times each hook ran at this table
    uint256 public opened;
    uint256 public started;
    uint256 public forfeited;
    /// @notice the board the opening hook wrote, from the options
    bytes32 public board;
    /// @notice the home the start hook gave each member (its seat, from 1)
    mapping(uint256 => uint256) public homeOf;

    constructor(CommitRevealConfig memory config) UsingCommitReveal(config) {}

    function _onTableOpened(
        address creator,
        uint8 seats,
        uint16 cycles,
        bytes32 options
    ) internal override {
        if (seats > MAX_SEATS) {
            revert TooManySeats(seats);
        }
        opened++;
        board = keccak256(abi.encode(options));
        emit TableSetUp(
            creator,
            seats,
            cycles,
            options,
            _roster().seats,
            _gameOptions(),
            _members().length
        );
    }

    function _onTableStarted(uint64 firstCycle) internal override {
        if (_gameOptions() == UNSTARTABLE_OPTIONS) {
            revert StartRefused();
        }
        started++;
        uint256[] memory members = _members();
        for (uint256 i = 0; i < members.length; i++) {
            homeOf[members[i]] = i + 1;
        }
        emit MembersSetUp(
            firstCycle,
            members,
            _roster().started,
            _lastCycleNumber()
        );
    }

    function _onMemberForfeited(
        uint256 player,
        uint64 cycleNumber
    ) internal override {
        forfeited++;
        homeOf[player] = 0;
        emit MemberWrittenOff(
            player,
            cycleNumber,
            _members().length,
            _isWaitedFor(player)
        );
    }

    /// @notice A stub has no token: a deposit is credited for nothing.
    function deposit(uint256 player, uint256 amount) external {
        _addToReserve(player, amount);
    }

    function withdraw(uint256 amount) external {
        _withdrawFromReserve(uint256(uint160(msg.sender)), amount);
    }

    function getReserve(uint256 player) external view returns (uint256) {
        return _reserveOf(player);
    }
}
