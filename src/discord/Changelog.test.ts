import { describe, expect, test } from "bun:test";
import { parseLatestEntry } from "@/discord/Changelog.ts";

const entry = (fields: string) => `\t{\n${fields}\n\t},\n`;
const file = (...entries: string[]) => `export const UpdateLogs = [\n${entries.join("")}];\n`;

describe("the newest update log entry", () => {
	test("is read whatever fields sit between Date and Content", () => {
		const source = file(
			entry(
				`\t\tHeader: "Sharing Is Caring",\n\t\tDate: "2026-12-01",\n\t\tIcon: "91270053911856",\n\t\tEffect: "Halo",\n\t\tContent: \`\n\t\t\tExport a build\n\t\t\`,`,
			),
			entry(`\t\tHeader: "Blast Radius",\n\t\tDate: "2026-11-26",\n\t\tContent: \`\n\t\t\tOld news\n\t\t\`,`),
		);
		expect(parseLatestEntry(source)).toEqual({
			header: "Sharing Is Caring",
			date: "2026-12-01",
			lines: ["Export a build"],
		});
	});

	test("skips a commented-out entry above it", () => {
		const source = file(
			`\t// {\n\t// \tHeader: "Unreleased",\n\t// \tDate: "2027-01-01",\n\t// \tContent: \`\n\t// \t\tSoon\n\t// \t\`,\n\t// },\n`,
			entry(`\t\tHeader: "Released",\n\t\tDate: "2026-12-01",\n\t\tContent: \`\n\t\t\tNow\n\t\t\`,`),
		);
		expect(parseLatestEntry(source)?.header).toBe("Released");
	});

	test("a malformed newest entry is not replaced by an older one", () => {
		const source = file(
			entry(`\t\tHeader: "Broken",\n\t\tContent: \`\n\t\t\tNo date\n\t\t\`,`),
			entry(`\t\tHeader: "Blast Radius",\n\t\tDate: "2026-11-26",\n\t\tContent: \`\n\t\t\tOld news\n\t\t\`,`),
		);
		expect(parseLatestEntry(source)).toBeNull();
	});
});
