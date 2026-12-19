import {expect} from 'earl';
import {describe, it} from 'node:test'; // using node:test as hardhat v3 do not support vitest
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

/**
 * THE BASE'S SUITES PLAY THE BASE ALONE.
 *
 * The suites of the commit-reveal base (`CommitReveal*.test.ts`,
 * `CyclePolicy.test.ts`) and their fixtures (`commit-reveal/`) reach the base
 * through its stub games (`src/commit-reveal/test/`) and nothing else: no
 * game's contracts, deploy scripts, ABIs or test utilities (`utils/`, which
 * plays the reference game). That is what lets a game that replaces the
 * reference game omit the reference game's suites and keep the base's. The
 * suites run the deploy folder only to have an environment, whatever the game
 * puts there.
 *
 * So their relative imports are a short list: the rocketh environment, and
 * the base's fixtures; and the artifacts they deploy are the base's.
 */

const HERE = import.meta.dirname;

const ALLOWED_RELATIVE = [
	/^(\.\.\/)+rocketh\/environment\.js$/,
	/^\.\/commit-reveal\/[\w-]+\.js$/,
];

/** The base's own artifacts: its contracts and its stubs. */
const BASE_ARTIFACT = /^(CommitReveal\w*|TestPlainCloner)$/;

/** The artifacts a source names that are not the base's (`artifacts.Game`). */
export function foreignArtifacts(source: string): string[] {
	return [...source.matchAll(/\bartifacts\.(\w+)/g)]
		.map((match) => match[1])
		.filter((name) => !BASE_ARTIFACT.test(name));
}

function isBaseSuite(name: string): boolean {
	return (
		/^CommitReveal[\w-]*\.test\.ts$/.test(name) ||
		name === 'CyclePolicy.test.ts'
	);
}

/** The relative imports of a source that are not on the base's list. */
export function foreignImports(source: string): string[] {
	const specifiers = [
		...source.matchAll(/(?:from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g),
	].map((match) => match[1]);
	return specifiers.filter(
		(specifier) =>
			specifier.startsWith('.') &&
			!ALLOWED_RELATIVE.some((allowed) => allowed.test(specifier)),
	);
}

function baseFiles(): string[] {
	const suites = readdirSync(HERE)
		.filter(isBaseSuite)
		.map((name) => join(HERE, name));
	const fixtures = readdirSync(join(HERE, 'commit-reveal'))
		.filter((name) => name.endsWith('.ts'))
		.map((name) => join(HERE, 'commit-reveal', name));
	return [...suites, ...fixtures];
}

describe("the base's suites play the base alone", function () {
	it('import nothing of a game: no utils, contracts, deploy scripts or ABIs', function () {
		const files = baseFiles();
		expect(files.some((file) => file.endsWith('CyclePolicy.test.ts'))).toEqual(
			true,
		);
		const offending = files
			.map((file) => {
				const source = readFileSync(file, 'utf8');
				return {
					file,
					foreign: [...foreignImports(source), ...foreignArtifacts(source)],
				};
			})
			.filter(({foreign}) => foreign.length > 0);
		expect(offending).toEqual([]);
	});

	it("would see a suite deploying a game's contract", function () {
		expect(
			foreignArtifacts(
				'artifacts.GameReveal; artifacts.CommitRevealStubGame; artifacts.TestPlainCloner',
			),
		).toEqual(['GameReveal']);
	});

	it('would see a suite reaching the reference game', function () {
		expect(
			foreignImports(
				[
					"import {setupFixtures} from './utils/index.js';",
					"import {Abi_IGame} from '../../generated/abis/IGame.js';",
					"import deploy from '../../deploy/010_deploy_game.js';",
					"import {artifacts} from '../../rocketh/environment.js';",
					"import {orderChain} from './commit-reveal/fixtures.js';",
				].join('\n'),
			),
		).toEqual([
			'./utils/index.js',
			'../../generated/abis/IGame.js',
			'../../deploy/010_deploy_game.js',
		]);
	});
});
