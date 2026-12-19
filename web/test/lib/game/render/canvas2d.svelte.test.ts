import {describe, expect, it, vi} from 'vitest';
import {render} from 'vitest-browser-svelte';
import {writable} from 'svelte/store';
import type {ViewStateStore, ViewStateValue} from '#lib/game/core/seams.js';
import {createCamera} from '#lib/game/render/camera.js';
import {createCanvasEventEmitter} from '#lib/game/render/events.js';
import {createImmediateRenderer} from '#lib/game/render/immediate.js';
import Harness from './Canvas2DHarness.svelte';

/**
 * The canvas-2d host, against a real canvas and real pixels, with a renderer
 * of its own: this is the framework's host, so no game's renderer is in it (the
 * reference game's board on this host is `test/lib/placement/render/
 * board-canvas2d.svelte.test.ts`).
 *
 * What it pins is the contract between the three pieces the host wires
 * together, because that is where every drift was: `beginFrame` sets up device
 * pixels, `applyCamera` maps game units onto them, and the renderer draws in
 * game units. A change to any one of them alone moves what is drawn. A browser
 * test that reads the canvas back, not a node test with a stub context: a fake
 * context records the calls you thought to fake, and a disagreement about
 * coordinates is answered with whatever you told it.
 */

const SIZE = {width: 240, height: 180};

/** `#4f8cff`, what the fixture renderer fills with, and the background. */
const FILL = {r: 0x4f, g: 0x8c, b: 0xff};
const BACKGROUND = {r: 0x0b, g: 0x10, b: 0x20};

type Colour = {r: number; g: number; b: number};

/** The fixture's view: the game-unit points it fills a square at. */
type Points = {points: {x: number; y: number}[]};

function setup() {
	const store = writable<ViewStateValue<Points>>({step: 'Unloaded'});
	const viewState: ViewStateStore<Points> = {
		subscribe: store.subscribe,
		status: writable({loading: false}),
	};
	// A scale of exactly 10 CSS pixels per game unit, so a point's screen
	// position is arithmetic a reader can check by hand.
	const {cameraControl} = createCamera({
		initialVisible: {width: SIZE.width / 10, height: SIZE.height / 10},
		limits: {minWidth: 1, minHeight: 1, maxWidth: 1000, maxHeight: 1000},
	});
	// THE FIXTURE RENDERER: a 0.7-unit square at each point, in GAME units,
	// relying on the host for the clear and the camera transform, as a real
	// immediate renderer does.
	const renderer = createImmediateRenderer<CanvasRenderingContext2D, Points>({
		viewState,
		draw({surface: context, view}) {
			if (view.step === 'Unloaded') return;
			context.fillStyle = '#4f8cff';
			for (const {x, y} of view.points) {
				context.fillRect(x - 0.35, y - 0.35, 0.7, 0.7);
			}
		},
	});
	const eventEmitter = createCanvasEventEmitter();

	render(Harness, {
		cameraControl,
		renderer,
		eventEmitter,
		width: SIZE.width,
		height: SIZE.height,
		showGrid: false,
	});
	// The ResizeObserver is asynchronous; seed the size so the first frame has
	// a surface to draw on.
	cameraControl.resize(SIZE.width, SIZE.height);

	const canvas = () => document.querySelector('canvas') as HTMLCanvasElement;
	const show = (points: {x: number; y: number}[], cycleNumber = 1) =>
		store.set({step: 'Loaded', cycleNumber, points} as ViewStateValue<Points>);
	return {show, cameraControl, canvas};
}

/** The colour at a CSS-pixel position, read out of the device-pixel buffer. */
function pixelAt(canvas: HTMLCanvasElement, x: number, y: number) {
	const context = canvas.getContext('2d')!;
	const ratio = canvas.width / SIZE.width;
	const data = context.getImageData(
		Math.round(x * ratio),
		Math.round(y * ratio),
		1,
		1,
	).data;
	return {r: data[0], g: data[1], b: data[2], a: data[3]};
}

/** Where a game-unit point lands on screen, in CSS pixels. */
function screenOf(x: number, y: number) {
	return {x: SIZE.width / 2 + x * 10, y: SIZE.height / 2 + y * 10};
}

function isNear(actual: Colour, expected: Colour, tolerance = 4) {
	return (
		Math.abs(actual.r - expected.r) <= tolerance &&
		Math.abs(actual.g - expected.g) <= tolerance &&
		Math.abs(actual.b - expected.b) <= tolerance
	);
}

/** Wait for the host's `requestAnimationFrame` loop to paint. */
async function painted(check: () => void) {
	await vi.waitFor(check, {timeout: 2000, interval: 16});
}

describe('the canvas-2d host', () => {
	it('sizes its backing store in device pixels and paints the background', async () => {
		const {canvas} = setup();
		await painted(() => {
			const ratio = window.devicePixelRatio || 1;
			expect(canvas().width).toBe(Math.round(SIZE.width * ratio));
			expect(canvas().height).toBe(Math.round(SIZE.height * ratio));
			// Without `beginFrame` the canvas is transparent black, which has
			// alpha 0 and would fail here rather than passing by looking dark.
			const at = pixelAt(canvas(), 4, 4);
			expect(at.a).toBe(255);
			expect(isNear(at, BACKGROUND, 2)).toBe(true);
		});
	});

	it('paints in game units where the camera says', async () => {
		const {show, canvas} = setup();
		show([{x: 0, y: 0}]);
		await painted(() => {
			const at = screenOf(0, 0);
			expect(isNear(pixelAt(canvas(), at.x, at.y), FILL)).toBe(true);
		});
		// And the square really is 0.7 of a unit: a point at 0.45 units is
		// background, which a "something was painted" assertion misses.
		const edge = screenOf(0.45, 0);
		expect(isNear(pixelAt(canvas(), edge.x, edge.y), BACKGROUND)).toBe(true);
		const other = screenOf(3, -2);
		expect(isNear(pixelAt(canvas(), other.x, other.y), BACKGROUND)).toBe(true);
	});

	it('clears what it drew last frame', async () => {
		const {show, canvas} = setup();
		show([{x: 0, y: 0}]);
		await painted(() => {
			const at = screenOf(0, 0);
			expect(isNear(pixelAt(canvas(), at.x, at.y), FILL)).toBe(true);
		});
		show([], 2);
		await painted(() => {
			const at = screenOf(0, 0);
			expect(isNear(pixelAt(canvas(), at.x, at.y), BACKGROUND)).toBe(true);
		});
	});

	it('follows the camera when it pans', async () => {
		const {show, cameraControl, canvas} = setup();
		show([{x: 0, y: 0}]);
		await painted(() => {
			const at = screenOf(0, 0);
			expect(isNear(pixelAt(canvas(), at.x, at.y), FILL)).toBe(true);
		});
		// Drag the content right by 30 CSS pixels: the square moves with it.
		cameraControl.handle({type: 'pan', dx: 30, dy: 0});
		await painted(() => {
			const moved = screenOf(0, 0);
			expect(isNear(pixelAt(canvas(), moved.x + 30, moved.y), FILL)).toBe(true);
			expect(isNear(pixelAt(canvas(), moved.x, moved.y), BACKGROUND)).toBe(
				true,
			);
		});
	});
});
