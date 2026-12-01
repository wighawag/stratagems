import {describe, it, expect} from 'vitest';
import {
	BEZEL_PX,
	DIAL_PX,
	HOVER_GRACE_MS,
	cellKeyAt,
	gemColour,
	hoverStep,
	isGhost,
	isRemoval,
	isLit,
	dimmingFocusOf,
	drawnTrend,
	focusOwnerOf,
	linksOf,
	marksFilled,
	pendingMark,
	pulse,
	startsDying,
	startsMaterialising,
	stoneColour,
	materialisingFrame,
	GHOST_ALPHA,
	stoneScale,
	zoomOf,
	type HoverState,
} from '#lib/stratagems/render/look.js';
import type {CellView} from '#lib/stratagems/view.js';
import {EVIL_OWNER_ADDRESS, xyToBigIntID} from 'stratagems-common';

const MAX = 7;
const ALICE = '0x00000000000000000000000000000000000a11ce' as const;
const BOB = '0x0000000000000000000000000000000000000b0b' as const;
const EVIL = EVIL_OWNER_ADDRESS.toLowerCase() as `0x${string}`;

function cell(x: number, y: number, over: Partial<CellView> = {}): CellView {
	return {
		position: xyToBigIntID(x, y),
		x,
		y,
		color: 1,
		life: 3,
		stake: 1,
		trend: 'grow',
		friends: 0,
		enemies: 0,
		owner: ALICE,
		mine: false,
		...over,
	};
}

function board(...cells: CellView[]): Map<string, CellView> {
	return new Map(cells.map((c) => [c.position.toString(), c]));
}

describe('the zoom classes', () => {
	it('shows the dial from 34 pixels an intersection, size below', () => {
		expect(DIAL_PX).toBe(34);
		expect(zoomOf(34).dial).toBe(true);
		expect(zoomOf(33.9).dial).toBe(false);
	});

	it('shows the bezel from 48 pixels, the ivory wash at every zoom', () => {
		expect(BEZEL_PX).toBe(48);
		expect(zoomOf(48).bezel).toBe(true);
		expect(zoomOf(47.9).bezel).toBe(false);
	});
});

describe('the stone, its marks and its pending mark', () => {
	it('is full size with the dial, and sized by life without it', () => {
		const near = zoomOf(100);
		const far = zoomOf(14);
		expect(stoneScale(cell(0, 0, {life: 1}), near, MAX)).toBe(1);
		const sizes = [1, 2, 3, 4, 5, 6, 7].map((life) =>
			stoneScale(cell(0, 0, {life}), far, MAX),
		);
		for (let i = 1; i < sizes.length; i++)
			expect(sizes[i]).toBeGreaterThan(sizes[i - 1]);
		expect(sizes[6]).toBe(1);
	});

	it('draws a dead husk smaller than a living gem, at every zoom', () => {
		for (const px of [14, 100]) {
			const zoom = zoomOf(px);
			expect(
				stoneScale(cell(0, 0, {life: 0, trend: 'dead'}), zoom, MAX),
			).toBeLessThan(
				stoneScale(cell(0, 0, {life: MAX, trend: 'full'}), zoom, MAX),
			);
		}
	});

	it('fills the marks of the life a shrinking gem keeps, and all of a growing one', () => {
		expect(marksFilled(cell(0, 0, {life: 3, trend: 'grow'}))).toBe(3);
		expect(marksFilled(cell(0, 0, {life: 3, trend: 'shrink'}))).toBe(2);
		expect(marksFilled(cell(0, 0, {life: 7, trend: 'full'}))).toBe(7);
		expect(marksFilled(cell(0, 0, {life: 0, trend: 'dead'}))).toBe(0);
	});

	it('pulses the mark life is coming to, or the one it is leaving', () => {
		expect(pendingMark(cell(0, 0, {life: 3, trend: 'grow'}), MAX)).toEqual({
			index: 3,
			kind: 'grow',
		});
		expect(pendingMark(cell(0, 0, {life: 3, trend: 'shrink'}), MAX)).toEqual({
			index: 2,
			kind: 'shrink',
		});
		expect(
			pendingMark(cell(0, 0, {life: 7, trend: 'full'}), MAX),
		).toBeUndefined();
		expect(
			pendingMark(cell(0, 0, {life: 0, trend: 'dead'}), MAX),
		).toBeUndefined();
		expect(
			pendingMark(cell(0, 0, {life: 3, trend: 'grow', planned: 1}), MAX),
		).toBeUndefined();
	});

	it('pulses every gem in step, between faint and full', () => {
		const values = Array.from({length: 200}, (_, i) => pulse(i * 10));
		expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
		expect(Math.max(...values)).toBeLessThanOrEqual(1);
		expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(0.9);
		expect(pulse(1234)).toBe(pulse(1234));
	});
});

describe('planned moves', () => {
	it('is a ghost when a colour is planned, a removal when none is', () => {
		expect(isGhost(cell(0, 0, {planned: 2}))).toBe(true);
		expect(isRemoval(cell(0, 0, {planned: 0}))).toBe(true);
		expect(isGhost(cell(0, 0, {planned: 0}))).toBe(false);
		expect(isGhost(cell(0, 0))).toBe(false);
		expect(isRemoval(cell(0, 0))).toBe(false);
	});
});

describe('bridges and notches', () => {
	it('bridges two same-colour neighbours and notches two of different colours, each pair once', () => {
		const links = linksOf(
			board(cell(0, 0), cell(1, 0), cell(0, 1, {color: 2}), cell(5, 5)),
		);
		expect(links).toHaveLength(2);
		expect(links).toContainEqual(
			expect.objectContaining({
				ax: 0,
				ay: 0,
				bx: 1,
				by: 0,
				kind: 'bridge',
				color: 1,
			}),
		);
		expect(links).toContainEqual(
			expect.objectContaining({ax: 0, ay: 0, bx: 0, by: 1, kind: 'notch'}),
		);
	});

	it('counts dead neighbours, which the contract counts too', () => {
		const links = linksOf(
			board(
				cell(0, 0),
				cell(1, 0, {life: 0, trend: 'dead'}),
				cell(-1, 0, {color: 2, life: 0, trend: 'dead'}),
			),
		);
		expect(links.map((l) => l.kind).sort()).toEqual(['bridge', 'notch']);
	});

	it('marks a link to a planned placement as planned', () => {
		const [link] = linksOf(board(cell(0, 0), cell(1, 0, {planned: 1})));
		expect(link).toMatchObject({kind: 'bridge', planned: true});
	});

	it('ignores empty cells (a removed cell, colour none)', () => {
		expect(
			linksOf(
				board(cell(0, 0), cell(1, 0, {color: 0, life: 0, trend: 'dead'})),
			),
		).toEqual([]);
	});
});

describe('the gems colours', () => {
	it('keeps each faction a distinct, deeper jewel tone, and Evil charcoal', () => {
		const tones = [1, 2, 3, 4, 5].map(gemColour);
		expect(new Set(tones).size).toBe(5);
		for (const tone of tones) expect(tone).toMatch(/^#[0-9a-f]{6}$/);
		expect(gemColour(6)).toBe('#2a2a2a');
	});
});

describe("a ghost's trend", () => {
	it('shows whether the planned gem will grow or lose life, once the preview has said', () => {
		expect(
			drawnTrend(cell(0, 0, {planned: 1, color: 1, life: 1, trend: 'shrink'})),
		).toBe('shrink');
		expect(
			drawnTrend(cell(0, 0, {planned: 1, color: 1, life: 1, trend: 'grow'})),
		).toBe('grow');
		// not answered yet: the cell has no colour of its own, and no trend to show
		expect(
			drawnTrend(cell(0, 0, {planned: 1, color: 0, life: 0, trend: 'dead'})),
		).toBeUndefined();
		// a planned gem on a dead cell, before the preview: the dead cell's trend is not the gem's
		expect(
			drawnTrend(cell(0, 0, {planned: 1, color: 2, life: 0, trend: 'dead'})),
		).toBeUndefined();
		expect(drawnTrend(cell(0, 0, {trend: 'shrink'}))).toBe('shrink');
	});
});

describe('a ghost the preview has not answered for', () => {
	it('is drawn in the colour planned on a cell of no colour, and in the cell colour otherwise', () => {
		expect(stoneColour(cell(0, 0, {color: 0, life: 0, planned: 2}))).toBe(2);
		// planned on a dead gem of another colour, before the preview
		expect(stoneColour(cell(0, 0, {color: 3, life: 0, planned: 2}))).toBe(2);
		// the preview's colour wins, a collision's Evil included
		expect(stoneColour(cell(0, 0, {color: 6, planned: 2}))).toBe(6);
		expect(stoneColour(cell(0, 0, {color: 1}))).toBe(1);
		// a removal is a cross over the gem, which keeps its colour
		expect(stoneColour(cell(0, 0, {color: 1, planned: 0}))).toBe(1);
		expect(stoneColour(cell(0, 0, {color: 0, life: 0}))).toBe(0);
	});

	it('is the size of a gem at life 1 when the cell has no life yet', () => {
		const far = zoomOf(0);
		expect(
			stoneScale(cell(0, 0, {color: 0, life: 0, planned: 2}), far, MAX),
		).toBe(stoneScale(cell(0, 0, {life: 1}), far, MAX));
	});
});

describe('the planned gem becoming real', () => {
	const ghost = cell(0, 0, {planned: 2, color: 2, life: 2});

	it('materialises at the release, when the ghost the cycle resolved is found a living gem', () => {
		expect(
			startsMaterialising(ghost, cell(0, 0, {color: 2, life: 2}), true),
		).toBe(true);
		// a collision makes it Evil: it still came into existence
		expect(
			startsMaterialising(ghost, cell(0, 0, {color: 6, life: 2}), true),
		).toBe(true);
		// a ghost drawn in the colour planned, with no preview behind it
		expect(
			startsMaterialising(
				cell(0, 0, {planned: 2, color: 0, life: 0}),
				cell(0, 0, {color: 2, life: 1}),
				true,
			),
		).toBe(true);
	});

	it('does not when the player takes a move back in play, a re-placement of a gem already there included', () => {
		expect(
			startsMaterialising(ghost, cell(0, 0, {color: 2, life: 2}), false),
		).toBe(false);
	});

	it('does not for a removal, a gem that was already real, or a ghost still planned', () => {
		expect(
			startsMaterialising(
				cell(0, 0, {planned: 0}),
				cell(0, 0, {color: 0}),
				true,
			),
		).toBe(false);
		expect(startsMaterialising(cell(0, 0), cell(0, 0, {life: 4}), true)).toBe(
			false,
		);
		expect(startsMaterialising(ghost, ghost, true)).toBe(false);
		expect(
			startsMaterialising(ghost, cell(0, 0, {color: 0, life: 0}), true),
		).toBe(false);
	});

	it('fills in from the ghost to a whole gem, and settles at its own size', () => {
		expect(materialisingFrame(0)).toEqual({alpha: GHOST_ALPHA, scale: 1});
		expect(materialisingFrame(0.5).scale).toBeGreaterThan(1);
		expect(materialisingFrame(1).alpha).toBe(1);
		expect(materialisingFrame(1).scale).toBeCloseTo(1);
	});
});

describe('the dying gem', () => {
	it('starts dying when a living gem is found dead, never when it was already', () => {
		expect(
			startsDying(
				cell(0, 0, {life: 1, trend: 'shrink'}),
				cell(0, 0, {life: 0, trend: 'dead'}),
			),
		).toBe(true);
		expect(
			startsDying(
				cell(0, 0, {life: 0, trend: 'dead'}),
				cell(0, 0, {life: 0, trend: 'dead'}),
			),
		).toBe(false);
		expect(
			startsDying(
				cell(0, 0, {life: 2, trend: 'shrink'}),
				cell(0, 0, {life: 1, trend: 'shrink'}),
			),
		).toBe(false);
	});

	it('does not die when the cell changes hands (a placement on a dead cell is new life)', () => {
		expect(
			startsDying(
				cell(0, 0, {life: 1, color: 1}),
				cell(0, 0, {life: 0, color: 0}),
			),
		).toBe(false);
	});
});

describe('ownership', () => {
	it('lights the focused owner and, for Evil, every Evil gem', () => {
		expect(isLit(cell(0, 0, {owner: ALICE}), ALICE)).toBe(true);
		expect(isLit(cell(0, 0, {owner: BOB}), ALICE)).toBe(false);
		expect(isLit(cell(0, 0, {owner: EVIL, color: 6}), EVIL)).toBe(true);
	});

	it("counts a planned gem as its planner's, whatever the cell held", () => {
		// planned by Alice on Bob's dead gem, before the preview answers
		const planned = cell(0, 0, {owner: BOB, color: 2, life: 0, planned: 1});
		expect(focusOwnerOf(planned, ALICE)).toBe(ALICE);
		expect(isLit(planned, ALICE, ALICE)).toBe(true);
		expect(isLit(planned, BOB, ALICE)).toBe(false);
		// nobody viewing: the cell's owner, as before
		expect(focusOwnerOf(planned, undefined)).toBe(BOB);
	});

	it("dims nothing for the viewer's own gem, which the ivory wash marks already", () => {
		expect(dimmingFocusOf(cell(0, 0, {owner: ALICE}), ALICE)).toBeUndefined();
		// nor for a planned gem, the viewer's, on another player's dead gem
		expect(
			dimmingFocusOf(cell(0, 0, {owner: BOB, life: 0, planned: 1}), ALICE),
		).toBeUndefined();
		expect(dimmingFocusOf(cell(0, 0, {owner: BOB}), ALICE)).toBe(BOB);
		expect(dimmingFocusOf(undefined, ALICE)).toBeUndefined();
	});

	it('finds the cell under a point by its whole square, with no gap between neighbours', () => {
		expect(cellKeyAt({x: 0.49, y: -0.49})).toBe(xyToBigIntID(0, 0).toString());
		expect(cellKeyAt({x: 0.51, y: 0})).toBe(xyToBigIntID(1, 0).toString());
		expect(cellKeyAt({x: -1.4, y: 2.6})).toBe(xyToBigIntID(-1, 3).toString());
	});
});

describe('hovering without flicker', () => {
	const idle: HoverState = {};

	it('focuses the gem entered, at once', () => {
		expect(hoverStep(idle, {type: 'enter', key: 'a', at: 0})).toEqual({
			key: 'a',
		});
	});

	it('keeps the focus a moment after leaving to empty board, then lets go', () => {
		const left = hoverStep({key: 'a'}, {type: 'leave', at: 100});
		expect(left).toEqual({key: 'a', leftAt: 100});
		expect(hoverStep(left, {type: 'tick', at: 100 + HOVER_GRACE_MS - 1})).toBe(
			left,
		);
		expect(hoverStep(left, {type: 'tick', at: 100 + HOVER_GRACE_MS})).toEqual(
			{},
		);
	});

	it('moves straight to the next gem without letting go in between', () => {
		const left = hoverStep({key: 'a'}, {type: 'leave', at: 100});
		expect(hoverStep(left, {type: 'enter', key: 'b', at: 150})).toEqual({
			key: 'b',
		});
	});

	it('keeps the same state object when nothing changes, so a store does not fire', () => {
		const on = {key: 'a'};
		expect(hoverStep(on, {type: 'enter', key: 'a', at: 5})).toBe(on);
		expect(hoverStep(idle, {type: 'leave', at: 5})).toBe(idle);
		expect(hoverStep(on, {type: 'tick', at: 5})).toBe(on);
	});
});

describe('the crack', () => {
	it('cracks first, shudders while cracking, then sinks, finishing sunk', async () => {
		const {dyingFrame} = await import('#lib/stratagems/render/look.js');
		expect(dyingFrame(0)).toMatchObject({cracks: 0, sink: 0, shake: 0});
		expect(dyingFrame(0.35).cracks).toBe(1);
		expect(dyingFrame(0.4).shake).not.toBe(0);
		expect(dyingFrame(0.6).shake).toBe(0);
		expect(dyingFrame(0.5).sink).toBe(0);
		expect(dyingFrame(1)).toMatchObject({cracks: 1, sink: 1, chips: 0});
		expect(dyingFrame(2)).toEqual(dyingFrame(1));
	});

	it('breaks the same gem the same way, from near the middle out to the rim', async () => {
		const {crackPaths} = await import('#lib/stratagems/render/look.js');
		const one = crackPaths(42);
		expect(crackPaths(42)).toEqual(one);
		expect(crackPaths(43)).not.toEqual(one);
		expect(Math.hypot(...one.impact)).toBeLessThan(0.36);
		expect(one.paths.length).toBeGreaterThanOrEqual(6);
		for (const path of one.paths.slice(0, 1)) {
			const [x, y] = path[path.length - 1];
			expect(Math.hypot(x, y)).toBeGreaterThanOrEqual(0.98);
		}
	});
});
