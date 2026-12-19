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
 * So no file under `src` outside `src/lib/placement` imports from it. Its own
 * tests do, by its path, because they test THIS game wherever it is kept.
 * Skipped where the folder is gone: a game that replaced the reference game
 * has nothing here to police.
 */

const root = new URL('..', import.meta.url).pathname;
const GAME = 'src/lib/placement/';

/**
 * An import of the reference game: `#lib/placement/...` (or SvelteKit's
 * `$lib/placement/...`), or a relative path into it.
 */
const IMPORTS_THE_GAME =
	/(?:from\s*|import\s*\(\s*|import\s+)['"](?:[#$]lib\/placement\/|(?:\.\.?\/)+(?:[\w-]+\/)*placement\/)/;

function sourceFiles(): string[] {
	// Tracked files only, so a stray scratch file cannot fail the suite.
	return execFileSync('git', ['ls-files', 'src'], {cwd: root, encoding: 'utf8'})
		.split('\n')
		.filter((path) => /\.(ts|js|svelte)$/.test(path));
}

describe.skipIf(!existsSync(`${root}${GAME}`))(
	'reference game boundary',
	() => {
		it('finds the files it is meant to police', () => {
			// Guards the guard: the game's folder, and stem files that reach the game
			// through the subpath imports, or the rule below would be vacuous.
			const files = sourceFiles();
			expect(files.some((path) => path.startsWith(GAME))).toBe(true);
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
					!path.startsWith(GAME) &&
					IMPORTS_THE_GAME.test(readFileSync(`${root}${path}`, 'utf8')),
			);
			expect(
				offenders,
				`these import ${GAME} by path: reach the game through #app-specific, ` +
					`#app-specific/offline or #app-specific/play (web/package.json)`,
			).toEqual([]);
		});
	},
);
