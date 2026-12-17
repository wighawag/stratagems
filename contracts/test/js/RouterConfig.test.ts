import {expect} from 'earl';
import {describe, it} from 'node:test'; // using node:test as hardhat v3 do not support vitest
import {network} from 'hardhat';
import {decodeAbiParameters, zeroAddress, type Abi} from 'viem';
import {
	artifacts,
	loadAndExecuteDeploymentsFromFiles,
} from '../../rocketh/environment.js';

// SELF-CONTAINED ON PURPOSE, and it names no deployment: it reads every router
// the deploy scripts made, so a game that renames `Game` or adds routers of its
// own is covered without an edit here.

/**
 * THE ROUTES BEHIND ONE ROUTER WERE BUILT WITH THE SAME CONFIG.
 *
 * Every route is a contract of its own that takes the config in its
 * constructor and keeps it as immutables, so nothing onchain can compare one
 * route's with another's: a route built with another chunk, another token or
 * another time source deploys without a word and plays by its own. Only the
 * deploy script holds them together, and it is a script: `030_deploy_lobby.ts`
 * copies the cycle's half of the config, field by field, for the base's lobby
 * route.
 *
 * So this reads what the deployment RECORDED (each route's constructor
 * arguments) and requires that every field two routes of one router both
 * have is equal. A field is matched by its NAME: the members of a struct
 * argument (`config.actionsPerReveal` is `actionsPerReveal`, whichever
 * struct carries it) and any other argument by its own name. A route with
 * no constructor argument (a delegation route) has nothing to agree on.
 *
 * IF IT FAILS ON A FIELD YOUR ROUTES MEAN DIFFERENTLY, rename one of them:
 * two routes behind one router reading one name with two values is the bug
 * this exists for, and a reader of the record would take them as one too.
 */

const {provider} = await network.create();

type Param = {
	name?: string;
	type: string;
	components?: readonly Param[];
};

type RouteRecord = {
	abi: Abi;
	argsData: `0x${string}`;
};

/** A value as text, so a bigint and a nested tuple compare by content. */
function shown(value: unknown): string {
	return JSON.stringify(value, (_, inner) =>
		typeof inner === 'bigint' ? inner.toString() : inner,
	);
}

/** A route's constructor arguments by field name, from its record. */
function configOf(record: RouteRecord): Map<string, string> {
	const fields = new Map<string, string>();
	const constructor = record.abi.find((item) => item.type === 'constructor') as
		{inputs: readonly Param[]} | undefined;
	if (!constructor || constructor.inputs.length === 0) {
		return fields;
	}
	const values = decodeAbiParameters(
		constructor.inputs as Parameters<typeof decodeAbiParameters>[0],
		record.argsData,
	) as readonly unknown[];
	constructor.inputs.forEach((input, index) => {
		const value = values[index];
		if (input.type === 'tuple' && input.components) {
			// viem decodes a struct of named members as an object.
			for (const member of input.components) {
				if (!member.name) continue;
				fields.set(
					member.name,
					shown((value as Record<string, unknown>)[member.name]),
				);
			}
		} else if (input.name) {
			fields.set(input.name, shown(value));
		}
	});
	return fields;
}

/** Every router of a set of deployment records, with its routes' records. */
function routersOf(
	deployments: Record<string, RouteRecord>,
): Map<string, Map<string, RouteRecord>> {
	const routers = new Map<string, Map<string, RouteRecord>>();
	for (const [name, record] of Object.entries(deployments)) {
		// `@rocketh/router` saves each route as `<router>_Router_<route>_Route`.
		const match = /^(.+)_Router_(.+)_Route$/.exec(name);
		if (!match) continue;
		const [, router, route] = match;
		if (!routers.has(router)) routers.set(router, new Map());
		routers.get(router)!.set(route, record);
	}
	return routers;
}

/** The fields two routes of one router were built with differently. */
function disagreements(routes: Map<string, RouteRecord>): string[] {
	const first = new Map<string, {route: string; value: string}>();
	const found: string[] = [];
	for (const [route, record] of routes) {
		for (const [field, value] of configOf(record)) {
			const seen = first.get(field);
			if (!seen) {
				first.set(field, {route, value});
			} else if (seen.value !== value) {
				found.push(
					`${field}: ${seen.route} was built with ${seen.value}, ${route} with ${value}`,
				);
			}
		}
	}
	return found;
}

describe('the routes behind one router', function () {
	it('were all built with the same config, in every router the deploy scripts made', async function () {
		const env = await loadAndExecuteDeploymentsFromFiles({provider});
		const routers = routersOf(
			env.deployments as unknown as Record<string, RouteRecord>,
		);

		// THE PRECONDITION, asserted rather than assumed: a pattern that matched
		// no record would agree about nothing and pass.
		expect(routers.size).toBeGreaterThan(0);
		let compared = 0;
		for (const [router, routes] of routers) {
			const configured = [...routes.values()].filter(
				(record) => configOf(record).size > 0,
			);
			compared += configured.length;
			expect({router, disagreements: disagreements(routes)}).toEqual({
				router,
				disagreements: [],
			});
		}
		expect(compared).toBeGreaterThan(1);
	});

	it('is told apart when one route was built with another chunk', async function () {
		const env = await loadAndExecuteDeploymentsFromFiles({provider});
		const cycle = {
			startTime: 0n,
			commitPhaseDuration: 0n,
			revealPhaseDuration: 0n,
			time: zeroAddress,
			actionsPerReveal: 4n,
			cyclePolicy: 0,
			clockPerTable: true,
		};
		// Two routes of the base, the second with a chunk of its own: what a
		// hand-copied field looks like once it has drifted. Saved under the
		// names a router gives its routes, with no router built: only the
		// records matter here, and both are lobby routes, which one router
		// could not serve.
		await env.deploy('DriftedLobby_Router_Stub_Route', {
			account: env.namedAccounts.deployer,
			artifact: artifacts.CommitRevealHookedStubLobby,
			args: [cycle],
		});
		await env.deploy('DriftedLobby_Router_Lobby_Route', {
			account: env.namedAccounts.deployer,
			artifact: artifacts.CommitRevealLobby,
			args: [{...cycle, actionsPerReveal: 5n}],
		});

		const drifted = routersOf(
			env.deployments as unknown as Record<string, RouteRecord>,
		).get('DriftedLobby');
		expect(drifted?.size).toEqual(2);
		expect(disagreements(drifted!)).toEqual([
			'actionsPerReveal: Stub was built with "4", Lobby with "5"',
		]);
	});
});
