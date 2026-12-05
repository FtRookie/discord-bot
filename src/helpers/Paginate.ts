import type { AttachmentBuilder, ChatInputCommandInteraction } from "discord.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } from "discord.js";

// inside the 15-minute interaction-token window, so a late click fails cleanly rather than erroring
const PAGE_TIMEOUT_MS = 10 * 60 * 1000;

export type PageBody = { content: string; files?: AttachmentBuilder[] };
/** Text, a message with attachments, or one still being made: a pending page shows `loading` until it settles */
export type Page = string | PageBody | { pending: Promise<PageBody>; loading: string };

const settled = new WeakMap<Promise<PageBody>, PageBody>();
const bodyNow = (page: Page): PageBody | undefined =>
	typeof page === "string" ? { content: page } : "pending" in page ? settled.get(page.pending) : page;
const bodyLater = async (page: Page): Promise<PageBody> => {
	if (typeof page === "string") return { content: page };
	if (!("pending" in page)) return page;
	const body = await page.pending.catch((err) => ({ content: `${page.loading}\nFailed: ${err}` }));
	settled.set(page.pending, body);
	return body;
};
// attachments: [] drops the previous page's files; a page without any must not keep showing them
const payload = (body: PageBody) => ({ content: body.content, files: body.files ?? [], attachments: [] });

/**
 * Renders `pages` one at a time under ◀ ▶ controls on an already-deferred reply; a single page is sent plain.
 * The collector is scoped to the invoking user, and freezes the controls on expiry so stale buttons don't
 * look clickable.
 */
export async function Paginate(interaction: ChatInputCommandInteraction, pages: Page[]): Promise<void> {
	const first = pages[0] ?? "_Nothing to show._";
	if (pages.length <= 1) {
		const now = bodyNow(first);
		if (!now && typeof first === "object" && "pending" in first)
			await interaction.editReply({ content: first.loading, allowedMentions: { parse: [] } });
		await interaction.editReply({ ...payload(await bodyLater(first)), allowedMentions: { parse: [] } });
		return;
	}

	let page = 0;
	const controls = (index: number, active: boolean) =>
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId("prev")
				.setLabel("◀")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(!active || index === 0),
			new ButtonBuilder()
				.setCustomId("page")
				.setLabel(`${index + 1} / ${pages.length}`)
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(true),
			new ButtonBuilder()
				.setCustomId("next")
				.setLabel("▶")
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(!active || index === pages.length - 1),
		);

	/** What page `index` shows right now: itself, or its loading line while it is still being made */
	const shown = (index: number): PageBody => {
		const p = pages[index] ?? first;
		return bodyNow(p) ?? { content: (p as { loading: string }).loading };
	};

	const message = await interaction.editReply({
		...payload(shown(page)),
		components: [controls(page, true)],
		allowedMentions: { parse: [] },
	});
	// a page still pending when shown replaces its loading line once done, unless the user has moved on by then
	const fillIn = (index: number) => {
		const p = pages[index] ?? first;
		if (bodyNow(p)) return;
		void bodyLater(p).then((body) => {
			if (page !== index) return;
			return interaction.editReply({ ...payload(body), components: [controls(index, true)] });
		});
	};
	fillIn(page);

	const collector = message.createMessageComponentCollector({
		componentType: ComponentType.Button,
		time: PAGE_TIMEOUT_MS,
		filter: (i) => i.user.id === interaction.user.id,
	});

	collector.on("collect", async (i) => {
		page = Math.max(0, Math.min(i.customId === "next" ? page + 1 : page - 1, pages.length - 1));
		await i.update({ ...payload(shown(page)), components: [controls(page, true)] });
		fillIn(page);
	});

	collector.on("end", () => {
		void interaction.editReply({ components: [controls(page, false)] }).catch(() => {});
	});
}
