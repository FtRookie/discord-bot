import { describe, expect, test } from "bun:test";
import { ANNOUNCEMENT, chatLine, feedEmbed, galleryPost, imageIdOf, userIdsOf } from "@/game/FeedFormats.ts";
import type { KafkaEnvelope } from "@/game/Kafka.ts";

const envelope = (topic: string, data: unknown): KafkaEnvelope => ({
	eventId: "e",
	topic,
	at: 1_700_000_000_000,
	server: { jobId: "job-1", placeVersion: 42 },
	data,
});
const names = new Map([[1, "alice"]]);

describe("kafka feed layouts", () => {
	test("chat is one line, with the channel only when it isn't RBXGeneral and markdown escaped", () => {
		const lookups = { names, images: new Map() };
		const line = (data: unknown) => chatLine(envelope("game.chat", data), lookups);
		expect(line({ userId: 1, channel: "RBXGeneral", text: "hi" })).toBe("**alice**: hi");
		expect(line({ userId: 1, channel: "RBXTeamBlue", text: "**go**" })).toBe(
			"[RBXTeamBlue] **alice**: \\*\\*go\\*\\*",
		);
		expect(line({ userId: 2, channel: "RBXGeneral" })).toBe("**2**: *text hidden by Roblox*");
	});

	test("a gallery post is titled by the report's topic or the survey's stars, and tagged by severity, rating and device", () => {
		const bug = { userId: 1, topic: "Wings\nfall off", body: "they do", device: "Touch" };
		expect(galleryPost(envelope("game.bug_report", bug))).toEqual({ title: "Wings fall off", tags: ["Touch"] });
		const rated = { ...bug, severity: "Severe", modelError: true };
		expect(galleryPost(envelope("game.bug_report", rated)).tags).toEqual(["Severe", "Model error", "Touch"]);
		expect(feedEmbed(envelope("game.bug_report", rated)).data.description).toContain("**Severity** Severe");
		const survey = { rating: 4, text: "fun  game", device: "Desktop", placeVersion: 1 };
		expect(galleryPost(envelope("game.survey", survey))).toEqual({
			title: "★★★★☆ fun game",
			tags: ["4★", "Desktop"],
		});
		const silent = galleryPost(envelope("game.survey", { rating: 1, device: "Gamepad", placeVersion: 1 }));
		expect(silent.title).toBe("★☆☆☆☆ (no comment)");
		expect(galleryPost(envelope("game.bug_report", { ...bug, topic: "x".repeat(300) })).title.length).toBe(100);
	});

	test("an announcement is a chat line of its own, markdown escaped", () => {
		const line = chatLine(envelope(ANNOUNCEMENT, { text: "server *restart*\nsoon" }), {
			names,
			images: new Map(),
		});
		expect(line).toBe("📢 **Announcement**: server \\*restart\\* soon");
	});

	test("the server and time go in an embed's footer", () => {
		const embed = feedEmbed(envelope("game.server_lifecycle", { state: "start" })).data;
		expect(embed.title).toBe("Server started");
		expect(embed.footer?.text).toBe("job-1 · v42");
	});

	test("a report names both players, linked, and quotes the body", () => {
		const embed = feedEmbed(
			envelope("game.player_report", {
				reporterId: 1,
				targetId: 2,
				targetName: "bob",
				reason: "griefing",
				body: "x",
			}),
			{ names, images: new Map() },
		).data;
		expect(embed.description).toBe(
			[
				"**By** [alice](https://www.roblox.com/users/1/profile) `1`",
				"**Against** [2](https://www.roblox.com/users/2/profile) `2` (as bob)",
				"**Reason** griefing",
				"> x",
			].join("\n"),
		);
	});

	test("an image shows its thumbnail; ids are found for the batched lookups", () => {
		const image = envelope("game.block_content.image", {
			userId: 1,
			block: "textureblock",
			assetId: "rbxassetid://12345",
		});
		expect(imageIdOf(image)).toBe("12345");
		expect(userIdsOf(image)).toEqual([1]);
		const embed = feedEmbed(image, { names, images: new Map([["12345", "https://tr.rbxcdn.com/x"]]) }).data;
		expect(embed.image?.url).toBe("https://tr.rbxcdn.com/x");
	});

	test("an unknown topic or a payload a layout can't read falls back to JSON", () => {
		expect(feedEmbed(envelope("game.new_thing", { a: 1 })).data.description).toBe('```json\n{\n  "a": 1\n}\n```');
		expect(feedEmbed(envelope("game.save_export", { userId: 1 })).data.description).toStartWith("```json");
	});
});
