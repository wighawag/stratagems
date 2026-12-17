// SPDX-License-Identifier: AGPL-3.0
pragma solidity ^0.8.21;

// WHERE A TABLE'S CYCLES ARE COUNTED FROM: 2025-01-01.
// A TABLE'S CLOCK IS ITS OWN, read off its clone (the base's
// `clockPerTable`), and has no start time: the base would count its
// cycles from 1970 until the table starts and anchors there. A CELL
// STORES ITS CYCLE IN 24 BITS (`_currentCycle`), and minute-long cycles
// counted from 1970 are about 29 million, past them; counted from this
// date they fit for 30 years at a minute, and longer at the `lan`
// durations. So every route of a table counts from here
// ({UsingStratagemsTable-_clock}), the lobby route included
// ({StratagemsTableLobby}: it is the one that starts a table and anchors
// its cycle number): the date the table implementation used to be built
// with, so a table plays the cycle numbers it always did. The world
// never reads it.
uint256 constant TABLE_START_TIME = 1_735_689_600;
