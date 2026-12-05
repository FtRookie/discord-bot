import { db, ReplaceAll } from "../util/Database.ts";

export type Keyword = { match: string; value: string };

export type KeywordStore = {
	readonly items: Keyword[]; // scanned once per message; same array instance throughout, never reassigned
	add(match: string, value: string): void;
	remove(match: string): boolean;
};

// column: the value's SQLite name, which differs per table (emoji, text)
export function KeywordStore(table: string, column: string): KeywordStore {
	const items = db.query(`SELECT "match", "${column}" AS value FROM ${table} ORDER BY id`).all() as Keyword[];
	const save = () =>
		ReplaceAll(
			table,
			["match", column],
			items.map(({ match, value }) => ({ match, [column]: value })),
		);

	const remove = (match: string): boolean => {
		const index = items.findIndex((entry) => entry.match === match.toLowerCase());
		if (index === -1) return false;
		items.splice(index, 1);
		save();
		return true;
	};

	return {
		items,
		add(match, value) {
			remove(match); // an existing match moves to the end of the scan order
			items.push({ match: match.toLowerCase(), value });
			save();
		},
		remove,
	};
}
