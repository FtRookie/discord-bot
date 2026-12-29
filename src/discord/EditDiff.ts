type Op = { kind: "=" | "-" | "+"; text: string };

const CONTEXT = 10; // tokens kept either side of a change: words and the spaces between them, so about 5 words
const MAX_CELLS = 4_000_000; // the LCS table's size; past it the edit shows as one whole replacement

const tokens = (text: string) => text.match(/\s+|\S+/g) ?? [];

/** A word-level diff of two texts, as runs of kept, removed and added text */
export function diffWords(before: string, after: string): Op[] {
	const a = tokens(before);
	const b = tokens(after);
	if (a.length * b.length > MAX_CELLS) {
		return [
			{ kind: "-", text: before },
			{ kind: "+", text: after },
		];
	}
	// lcs(i, j): the longest common run of a[i..] and b[j..]
	const width = b.length + 1;
	const table = new Uint32Array((a.length + 1) * width);
	const lcs = (i: number, j: number) => table[i * width + j] ?? 0;
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			table[i * width + j] = a[i] === b[j] ? lcs(i + 1, j + 1) + 1 : Math.max(lcs(i + 1, j), lcs(i, j + 1));
		}
	}
	const ops: Op[] = [];
	const push = (kind: Op["kind"], text: string) => {
		const last = ops.at(-1);
		if (last?.kind === kind) last.text += text;
		else ops.push({ kind, text });
	};
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			push("=", a[i++] ?? "");
			j++;
		} else if (lcs(i + 1, j) >= lcs(i, j + 1)) push("-", a[i++] ?? "");
		else push("+", b[j++] ?? "");
	}
	while (i < a.length) push("-", a[i++] ?? "");
	while (j < b.length) push("+", b[j++] ?? "");
	return ops;
}

// inside a ```diff block: one line per side, and no backtick run that could close the block
const flat = (text: string) => text.replace(/\r?\n/g, " ↵ ").replace(/`/g, "ˋ");

function edge(text: string, side: "start" | "end"): string {
	const parts = tokens(text);
	if (parts.length <= CONTEXT) return text;
	return side === "start" ? `…${parts.slice(-CONTEXT).join("")}` : `${parts.slice(0, CONTEXT).join("")}…`;
}

/** The changed parts of an edit as a ```diff block: a "-" line of what was there and a "+" line of what replaced it */
export function renderDiff(before: string, after: string, max: number): string | undefined {
	const ops = diffWords(before, after);
	if (!ops.some((op) => op.kind !== "=")) return undefined;

	// a run of kept text short enough to show whole joins the changes around it into one hunk
	let current: Op[] = [];
	const hunks = [current];
	ops.forEach((op, index) => {
		const first = index === 0;
		const last = index === ops.length - 1;
		if (op.kind !== "=" || tokens(op.text).length <= CONTEXT * 2 || first || last) {
			current.push(op);
			return;
		}
		const parts = tokens(op.text);
		current.push({ kind: "=", text: `${parts.slice(0, CONTEXT).join("")}…` });
		current = [{ kind: "=", text: `…${parts.slice(-CONTEXT).join("")}` }];
		hunks.push(current);
	});

	const lines: string[] = [];
	for (const hunk of hunks) {
		const side = (kind: "-" | "+") =>
			hunk
				.filter((op) => op.kind === "=" || op.kind === kind)
				.map((op, index, all) => {
					if (op.kind !== "=") return op.text;
					if (index === 0 && hunk[0] === ops[0]) return edge(op.text, "start");
					if (index === all.length - 1 && hunk.at(-1) === ops.at(-1)) return edge(op.text, "end");
					return op.text;
				})
				.join("");
		const removed = hunk.some((op) => op.kind === "-");
		const added = hunk.some((op) => op.kind === "+");
		if (removed) lines.push(`- ${flat(side("-")).trim()}`);
		if (added) lines.push(`+ ${flat(side("+")).trim()}`);
	}
	let body = lines.join("\n");
	if (body.length > max - 12) body = `${body.slice(0, max - 13)}…`;
	return `\`\`\`diff\n${body}\n\`\`\``;
}
