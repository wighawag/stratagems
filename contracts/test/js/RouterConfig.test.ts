import {expect} from 'earl';
import {describe, it} from 'node:test'; // using node:test as hardhat v3 do not support vitest
import {network} from 'hardhat';
import {
	decodeAbiParameters,
	encodeAbiParameters,
	zeroAddress,
	type Abi,
} from 'viem';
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
 * argument, however deep (`config.actionsPerReveal` and
 * `config.cycle.actionsPerReveal` are both `actionsPerReveal`, whichever
 * struct carries it), and any other argument by its own name. A route with
 * no constructor argument (a delegation route) has nothing to agree on.
 *
 * IF IT FAILS ON A FIELD YOUR ROUTES MEAN DIFFERENTLY, rename one of them:
 * two routes behind one router reading one name with two values is the bug
 * this exists for, and a reader of the record would take them as one too.
 * IF IT NAMES A ROUTE AS ALONE, that route takes constructor arguments and
 * none of their names is any other route's, so it was compared with nothing:
 * name what it shares as the others do (a lobby route whose config spells
 * `actionsPerReveal` another way is exactly the drift this cannot then see).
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
	// A struct is its members, to any depth, each under its own name: a game
	// whose config NESTS the base's still shares the base's field names with
	// the base's lobby route. viem decodes a struct of named members as an
	// object.
	const collect = (param: Param, value: unknown) => {
		if (param.type === 'tuple' && param.components) {
			for (const member of param.components) {
				if (!member.name) continue;
				collect(member, (value as Record<string, unknown>)[member.name]);
			}
		} else if (param.name) {
			fields.set(param.name, shown(value));
		}
	};
	constructor.inputs.forEach((input, index) => collect(input, values[index]));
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

/**
 * The fields two routes of one router were built with differently, and the
 * routes that take arguments and share no field with any other route (so
 * were compared with nothing).
 */
function compare(routes: Map<string, RouteRecord>): {
	disagreements: string[];
	alone: string[];
} {
	const holders = new Map<string, {route: string; value: string}[]>();
	const configs = new Map<string, Map<string, string>>();
	for (const [route, record] of routes) {
		const config = configOf(record);
		configs.set(route, config);
		for (const [field, value] of config) {
			if (!holders.has(field)) holders.set(field, []);
			holders.get(field)!.push({route, value});
		}
	}
	const disagreements: string[] = [];
	for (const [field, held] of holders) {
		const [first, ...others] = held;
		for (const other of others) {
			if (other.value !== first.value) {
				disagreements.push(
					`${field}: ${first.route} was built with ${first.value}, ${other.route} with ${other.value}`,
				);
			}
		}
	}
	const configured = [...configs].filter(([, config]) => config.size > 0);
	const alone =
		configured.length < 2
			? []
			: configured
					.filter(([, config]) =>
						[...config.keys()].every((field) => holders.get(field)!.length < 2),
					)
					.map(([route]) => route);
	return {disagreements, alone};
}

describe('the routes behind one router', function () {
	it('were all built with the same config, in every router the deploy scripts made', async function () {
		const env = await loadAndExecuteDeploymentsFromFiles({provider});
		const deployments = env.deployments as unknown as Record<
			string,
			RouteRecord
		>;
		const routers = routersOf(deployments);

		// THE PRECONDITIONS, asserted rather than assumed, since each is a way
		// to agree about nothing and pass: the name pattern matches every route
		// record there is, every router record has its routes here, and (below)
		// every route that takes arguments shares a field with another route of
		// its router.
		const names = Object.keys(deployments);
		const matched = [...routers.values()].reduce(
			(count, routes) => count + routes.size,
			0,
		);
		expect(matched).toEqual(
			names.filter((name) => name.endsWith('_Route')).length,
		);
		const routerRecords = names
			.filter((name) => name.endsWith('_Router'))
			.map((name) => name.slice(0, -'_Router'.length));
		expect(routerRecords.length).toBeGreaterThan(0);
		expect([...routers.keys()].sort()).toEqual(routerRecords.sort());

		for (const [router, routes] of routers) {
			expect({router, ...compare(routes)}).toEqual({
				router,
				disagreements: [],
				alone: [],
			});
		}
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
		expect(compare(drifted!)).toEqual({
			disagreements: [
				'actionsPerReveal: Stub was built with "4", Lobby with "5"',
			],
			alone: [],
		});
	});
	it('reads a struct inside a struct, and names a route that shares no field', async function () {
		// No contract: records made by hand, as a game's whose config NESTS the
		// base's would be, beside a route that takes the base's flat and one
		// whose only argument nobody else has.
		const cycleMembers = [
			{name: 'actionsPerReveal', type: 'uint256'},
			{name: 'clockPerTable', type: 'bool'},
		] as const;
		const record = (
			inputs: readonly Param[],
			values: readonly unknown[],
		): RouteRecord => ({
			abi: [
				{type: 'constructor', inputs, stateMutability: 'nonpayable'},
			] as Abi,
			argsData: encodeAbiParameters(
				inputs as Parameters<typeof encodeAbiParameters>[0],
				values as never,
			),
		});
		const nested = record(
			[
				{
					name: 'config',
					type: 'tuple',
					components: [
						{name: 'cycle', type: 'tuple', components: cycleMembers},
						{name: 'tokens', type: 'address'},
					],
				},
			],
			[
				{
					cycle: {actionsPerReveal: 4n, clockPerTable: true},
					tokens: zeroAddress,
				},
			],
		);
		const flat = (actionsPerReveal: bigint) =>
			record(
				[{name: 'config', type: 'tuple', components: cycleMembers}],
				[{actionsPerReveal, clockPerTable: true}],
			);
		expect([...configOf(nested).keys()].sort()).toEqual([
			'actionsPerReveal',
			'clockPerTable',
			'tokens',
		]);

		expect(
			compare(
				new Map([
					['Game', nested],
					['Lobby', flat(4n)],
				]),
			),
		).toEqual({disagreements: [], alone: []});
		expect(
			compare(
				new Map([
					['Game', nested],
					['Lobby', flat(5n)],
				]),
			).disagreements,
		).toEqual(['actionsPerReveal: Game was built with "4", Lobby with "5"']);

		// A route whose argument has a name of its own is compared with nothing.
		const renamed = record([{name: 'chunk', type: 'uint256'}], [5n]);
		expect(
			compare(
				new Map([
					['Game', nested],
					['Lobby', flat(4n)],
					['Renamed', renamed],
				]),
			).alone,
		).toEqual(['Renamed']);
	});
});
