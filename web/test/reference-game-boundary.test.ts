import {describe, it, expect} from 'vitest';
import {existsSync, readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

/**
 * THE REFERENCE GAME IS REACHED ONLY THROUGH `#app-specific`, never by path.
 *
 * `src/lib/placement` is this template's game. The framework reaches it
 * through the subpath imports of web/package.json: `#app-specific` (the game
 * as the context composes it), `#app-specific/offline` (its offline world) and
 * `#app-specific/play` (its page). A game built from this template points them
 * at its own modules, and it can only do that without editing a stem file if
 * no stem file names `#lib/placement` itself. Two did (the offline lobby and
 * its bars read the world from `#lib/offline.js`, which was this game's, and
 * `routes/play/+page.svelte` mounted this game's HUD), and a game kept by a
 * divergence budget (conquest) could not replace the reference game without
 * owning them.
 *
 * So no file under `src` imports from it but the game's own: the files under
 * `src/lib/placement`, and those of the folders the `#app-specific` imports
 * point at (a game that keeps the reference game while it replaces it, or
 * builds on it, does that from its own module). Skipped where the folder is
 * gone: a game that replaced the reference game has nothing here to police.
 *
 * AND NO TEST BUT THE GAME'S OWN. The reference game's tests are under
 * `test/lib/placement/` (and a game's under the `test/` twin of its own
 * folder), by its path, because they test THIS game wherever it is kept; the
 * framework's tests use fixtures of their own. Three did not (the canvas-2d
 * host on this game's renderer, the setup gate on its stake step, the
 * gas-resume wiring on its action type), and a game omitting the reference
 * game had to keep most of `src/lib/placement/` for them.
 */

const root = new URL('..', import.meta.url).pathname;
const GAME = 'src/lib/placement/';

/**
 * The folders of the game's own modules: where each `#app-specific` import of
 * web/package.json points (`src/lib/placement/` here, a game's own folder in a
 * game that keeps the reference game beside it).
 */
const GAMES_OWN = [
	GAME,
	...Object.entries(
		(
			JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as {
				imports?: Record<string, string>;
			}
		).imports ?? {},
	)
		.filter(
			([name]) => name === '#app-specific' || name.startsWith('#app-specific/'),
		)
		.map(([, target]) => target.replace(/^\.\//, '').replace(/[^/]*$/, ''))
		.filter((folder) => folder.startsWith('src/')),
];

/**
 * An import of the reference game: `#lib/placement/...` (or SvelteKit's
 * `$lib/placement/...`), or a relative path into it.
 */
const IMPORTS_THE_GAME =
	/(?:from\s*|import\s*\(\s*|import\s+)['"](?:[#$]lib\/placement\/|(?:\.\.?\/)+(?:[\w-]+\/)*placement\/)/;

/** The `test/` twins of the game's own folders: where its tests live. */
const GAMES_OWN_TESTS = GAMES_OWN.map((folder) =>
	folder.replace(/^src\//, 'test/'),
);

function trackedFiles(folder: 'src' | 'test'): string[] {
	// Tracked files only, so a stray scratch file cannot fail the suite.
	return execFileSync('git', ['ls-files', folder], {
		cwd: root,
		encoding: 'utf8',
	})
		.split('\n')
		.filter((path) => /\.(ts|js|svelte)$/.test(path));
}

function sourceFiles(): string[] {
	return trackedFiles('src');
}

describe.skipIf(!existsSync(`${root}${GAME}`))(
	'reference game boundary',
	() => {
		it('finds the files it is meant to police', () => {
			// Guards the guard: the game's folder, and stem files that reach the game
			// through the subpath imports, or the rule below would be vacuous.
			const files = sourceFiles();
			expect(files.some((path) => path.startsWith(GAME))).toBe(true);
			// and a game's own folders are folders of its own under `src/lib`, or
			// the exemption below would cover the framework too
			expect(
				GAMES_OWN.filter(
					(folder) => !folder.startsWith('src/lib/') || folder === 'src/lib/',
				),
			).toEqual([]);
			const read = (path: string) => readFileSync(`${root}${path}`, 'utf8');
			expect(
				files.some((path) => /['"]#app-specific\/offline['"]/.test(read(path))),
			).toBe(true);
			expect(
				files.some((path) => /['"]#app-specific\/play['"]/.test(read(path))),
			).toBe(true);
		});

		it('is imported by no file outside its folder', () => {
			const offenders = sourceFiles().filter(
				(path) =>
					!GAMES_OWN.some((folder) => path.startsWith(folder)) &&
					IMPORTS_THE_GAME.test(readFileSync(`${root}${path}`, 'utf8')),
			);
			expect(
				offenders,
				`these import ${GAME} by path: reach the game through #app-specific, ` +
					`#app-specific/offline or #app-specific/play (web/package.json)`,
			).toEqual([]);
		});

		it('is imported by no test but its own', () => {
			const tests = trackedFiles('test');
			// Guards the guard: there are tests to read. (Not that the reference
			// game's are among them: a game that keeps `src/lib/placement/` for a
			// file it still carries may omit every test of it.)
			expect(tests.length).toBeGreaterThan(0);
			const offenders = tests.filter(
				(path) =>
					!GAMES_OWN_TESTS.some((folder) => path.startsWith(folder)) &&
					IMPORTS_THE_GAME.test(readFileSync(`${root}${path}`, 'utf8')),
			);
			expect(
				offenders,
				`these tests import ${GAME} by path: a test of the reference game ` +
					`belongs under test/lib/placement/, a test of the framework uses ` +
					`fixtures of its own`,
			).toEqual([]);
		});
	},
);
