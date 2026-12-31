import {describe, it, expect, vi, beforeEach} from 'vitest';

/**
 * A GAME WITH NO TABLES exports no `lobby` from its `#app-specific` module, and
 * the context has to load all the same. A module mock throws on reading an
 * export it was not given, so this also holds the tests of such a game, which
 * mock that module and import the whole context.
 */
beforeEach(() => {
	vi.resetModules();
});

// the import of the whole context: see fatal.test.ts
const IMPORT_TIMEOUT = 120_000;

async function lobbyOf(tables: 'none' | 'its own') {
	vi.doMock('#app-specific', async (importOriginal) => {
		const {lobby, ...rest} = await importOriginal<Record<string, unknown>>();
		return tables === 'none' ? rest : {...rest, lobby: 'the lobby'};
	});
	return (await import('#lib/context/index.js')).lobby;
}

describe("the game's tables", () => {
	it(
		'are none for a game that exports no lobby',
		async () => {
			expect(await lobbyOf('none')).toBeUndefined();
		},
		IMPORT_TIMEOUT,
	);

	it(
		'are those of the lobby it exports',
		async () => {
			expect(await lobbyOf('its own')).toBe('the lobby');
		},
		IMPORT_TIMEOUT,
	);
});
