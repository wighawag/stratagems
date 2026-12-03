import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

/**
 * fuzd in the dev stack (`helper-services/fuzd`, LD13 of jolly-roger's local
 * dev plan): fuzd 0.14 reads the chain id from its node, so the dev script
 * gives it the RPC URL alone and it follows whatever chain the stack runs
 * (31337 without localup, an in-range id per localup generation, a node
 * replaced on the same id); and its database is the generation's file under
 * localup's `STATE_DIR` (in memory without it, as before). The file is flat in
 * `STATE_DIR`: libsql does not create a missing parent folder.
 */
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function read(file: string): string {
	return readFileSync(ROOT + file, 'utf8');
}

/** A `.env` line's raw value (quotes kept), or undefined. */
function envLine(text: string, name: string): string | undefined {
	const line = text.split('\n').find((l) => l.startsWith(`${name}=`));
	return line?.slice(name.length + 1);
}

const fuzd = JSON.parse(read('helper-services/fuzd/package.json'));
const fuzdEnv = read('helper-services/fuzd/.env');

describe('helper-services/fuzd', () => {
	it('runs a fuzd that follows its node (0.14)', () => {
		expect(fuzd.devDependencies.fuzd).toMatch(/^\^0\.(1[4-9]|[2-9]\d)\./);
	});

	it('gives fuzd its chain by RPC URL alone, no hardcoded chain id', () => {
		const dev: string = fuzd.scripts.dev;
		expect(dev).toContain(
			'--chain "@@FUZD_CHAIN_RPC#finality=1&worstCaseBlockTime=2"',
		);
		expect(dev).not.toMatch(/--chain "?\d+=/);
		expect(dev).not.toContain('31337');
	});

	it('keeps its database in STATE_DIR under localup, in memory without', () => {
		expect(fuzd.scripts.dev).toContain('--db @@{FUZD_DB:-:memory:}');
		expect(envLine(fuzdEnv, 'FUZD_DB')).toBe(
			'"${STATE_DIR:+file:${STATE_DIR}/fuzd.db}"',
		);
	});

	it('reads the ports and localup through the usual extra files', () => {
		expect(envLine(fuzdEnv, 'LDENV_EXTRA_FILES')).toBe(
			'../../dev/ports.env,../../.localup/env',
		);
		expect(envLine(fuzdEnv, 'FUZD_CHAIN_RPC')).toBe(
			'http://127.0.0.1:${PORT_RPC}',
		);
	});
});
