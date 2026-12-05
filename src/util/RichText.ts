// XML character escapes Roblox rich text uses for a literal <, >, " or '; &amp; is handled separately
const NAMED_ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'" };

function fromCodePoint(n: number): string {
	return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
}

function decodeEntities(text: string): string {
	return text
		.replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_, dec) => fromCodePoint(Number(dec)))
		.replace(/&(lt|gt|quot|apos);/g, (whole, name) => NAMED_ENTITIES[name] ?? whole)
		.replace(/&amp;/g, "&"); // last, so "&amp;lt;" stays "&lt;"
}

export function richTextToMarkdown(input: string): string {
	return decodeEntities(
		// after the tag rewrites, so a literal "&lt;" isn't read as a tag
		input
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/?b>/gi, "**")
			.replace(/<\/?i>/gi, "*")
			.replace(/<\/?u>/gi, "__")
			.replace(/<\/?(?:s|strike)>/gi, "~~")
			.replace(/<\/?(?:font|stroke)\b[^>]*>/gi, ""),
	);
}
