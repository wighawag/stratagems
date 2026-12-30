/**
 * THE TABLE BEING CREATED, FOUND WHEN IT IS THERE.
 *
 * A creation ends with its receipt, in the page that sent it. A creator who
 * reloads meanwhile, or whose wait for the receipt fails on a node that lags,
 * would be left on the lobby with a table nobody opened (found on conquest, on
 * Sepolia). So what is being created is noted before it is sent, and the tables
 * the lobby reads anyway say when it is there: one of this creator's, as they
 * asked for it, that was not among them before. As they asked for it, because
 * another of theirs may be on its way (sent before a reload, or in another tab).
 * Two that differ in their clock alone are not told apart: the list does not
 * carry it, and the one that is not opened is there to be opened from it.
 *
 * NOTED FOR THE TAB (`sessionStorage`), so that no other tab opens it too, and
 * for as long as a creation may take. Losing the note only leaves the table to
 * be opened from the list, so a browser that refuses storage costs nothing else.
 */
import type {TableSummary} from './table';

/** How long a creation is looked for. */
export const CREATION_LOOKED_FOR_MS = 10 * 60_000;

/** What this needs of `sessionStorage`. */
export type CreationStorage = Pick<
	Storage,
	'getItem' | 'setItem' | 'removeItem'
>;

/** What tells a table from its creator's others, as the chain says it back. */
export type CreationAsked = Pick<
	TableSummary,
	'creator' | 'seats' | 'cycles' | 'gameOptions'
>;

type Creation = {asked: string; at: number; before: string[]};

const asText = ({creator, seats, cycles, gameOptions}: CreationAsked) =>
	[creator, seats, cycles, gameOptions].join(' ').toLowerCase();

/** This tab's storage, or none: off the browser, or in one that refuses it. */
export function tabStorage(): CreationStorage | undefined {
	try {
		return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
	} catch {
		return undefined;
	}
}

export function createCreatedTable(params: {
	storage: CreationStorage | undefined;
	/** Where the note is kept: the deployment's own, for it outlives the page. */
	key: () => string;
	now?: () => number;
}) {
	const {storage, key} = params;
	const now = params.now ?? Date.now;

	function read(): Creation | undefined {
		if (!storage) return undefined;
		try {
			const kept = JSON.parse(storage.getItem(key()) ?? 'null') as Creation;
			if (!kept || !Array.isArray(kept.before)) return undefined;
			if (typeof kept.asked !== 'string') return undefined;
			const age = now() - kept.at;
			return Math.abs(age) <= CREATION_LOOKED_FOR_MS ? kept : undefined;
		} catch {
			return undefined;
		}
	}

	return {
		/** This one is about to be created; `tables` are those there before it. */
		begin(asked: CreationAsked, tables: readonly TableSummary[]): void {
			const creation: Creation = {
				asked: asText(asked),
				at: now(),
				before: tables.map((table) => table.address.toLowerCase()),
			};
			try {
				storage?.setItem(key(), JSON.stringify(creation));
			} catch {
				// not kept: the list still offers the table
			}
		},
		/** Nothing is being created any more: it was opened, or never sent. */
		forget(): void {
			try {
				storage?.removeItem(key());
			} catch {
				// a browser that refuses storage keeps nothing
			}
		},
		/** The table being created, once it is among `tables`. */
		found(tables: readonly TableSummary[]): `0x${string}` | undefined {
			const kept = read();
			return (
				kept &&
				tables.find(
					(table) =>
						asText(table) === kept.asked &&
						!kept.before.includes(table.address.toLowerCase()),
				)?.address
			);
		},
	};
}
