import type { AttachmentBuilder, ChatInputCommandInteraction, EmbedBuilder } from "discord.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } from "discord.js";

// inside the 15-minute interaction-token window, so a late click fails cleanly rather than erroring
const PAGE_TIMEOUT_MS = 10 * 60 * 1000;

export type PageBody = { content: string; embeds?: EmbedBuilder[]; files?: AttachmentBuilder[] };
// `make` should reject once `signal` aborts on paging away; it reruns if the page comes back
type LazyPage = {
	make: (signal: AbortSignal) => Promise<PageBody>;
	loading: string;
	embeds?: EmbedBuilder[];
};
export type Page = string | PageBody | LazyPage;

type Making = { readonly body: Promise<PageBody>; readonly abort: AbortController };
const making = new WeakMap<LazyPage, Making>();
const settled = new WeakMap<LazyPage, PageBody>();
const bodyNow = (page: Page): PageBody | undefined =>
	typeof page === "string" ? { content: page } : "make" in page ? settled.get(page) : page;
const bodyLater = (page: Page): Promise<PageBody> => {
	// rejects only if cancelled
	if (typeof page === "string") return Promise.resolve({ content: page });
	if (!("make" in page)) return Promise.resolve(page);
	const running = making.get(page);
	if (running) return running.body;

	const abort = new AbortController();
	const body = page.make(abort.signal).then(
		(made) => {
			settled.set(page, made);
			return made;
		},
		(err) => {
			if (abort.signal.aborted) {
				making.delete(page);
				throw err;
			}
			const failed = { content: `${page.loading}\nFailed: ${err}`, embeds: page.embeds };
			settled.set(page, failed);
			return failed;
		},
	);
	making.set(page, { body, abort });
	return body;
};
const cancel = (page: Page | undefined) => {
	if (!page || typeof page === "string" || !("make" in page) || settled.has(page)) return;
	making.get(page)?.abort.abort();
};
// empty attachments and embeds clear the previous page's
const payload = (body: PageBody) => ({
	content: body.content,
	embeds: body.embeds ?? [],
	files: body.files ?? [],
	attachments: [],
});
const loadingBody = (page: LazyPage): PageBody => ({ content: page.loading, embeds: page.embeds });

const EMPTY = "_Nothing to show._";

/**
 * Renders `pages` under ◀ ▶ controls on an already-deferred reply, with a Refresh button that replaces them with
 * `refresh()`'s; a single page with no refresh is sent plain.
 */
export async function paginate(
	interaction: ChatInputCommandInteraction,
	initial: Page[],
	refresh?: () => Promise<Page[]>,
): Promise<void> {
	let pages = initial.length > 0 ? initial : [EMPTY];
	if (pages.length === 1 && !refresh) {
		const only = pages[0] ?? EMPTY;
		if (!bodyNow(only) && typeof only === "object" && "make" in only)
			await interaction.editReply({ ...payload(loadingBody(only)), allowedMentions: { parse: [] } });
		await interaction.editReply({ ...payload(await bodyLater(only)), allowedMentions: { parse: [] } });
		return;
	}

	let page = 0;
	let refreshing = false;
	// each click's own token, so edits keep working past the command's 15 minutes
	let editor: Pick<ChatInputCommandInteraction, "editReply"> = interaction;

	const controls = (index: number, active: boolean) => {
		const row = new ActionRowBuilder<ButtonBuilder>();
		if (pages.length > 1) {
			row.addComponents(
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
		}
		if (refresh) {
			row.addComponents(
				new ButtonBuilder()
					.setCustomId("refresh")
					.setLabel(refreshing ? "Refreshing…" : "↻ Refresh")
					.setStyle(ButtonStyle.Primary)
					.setDisabled(!active || refreshing),
			);
		}
		return row;
	};

	const shown = (index: number): PageBody => {
		const p = pages[index] ?? EMPTY;
		return bodyNow(p) ?? loadingBody(p as LazyPage);
	};

	const message = await interaction.editReply({
		...payload(shown(page)),
		components: [controls(page, true)],
		allowedMentions: { parse: [] },
	});
	// prefetches the next page and cancels every other one still being made
	const fillIn = (index: number) => {
		for (const [i, other] of pages.entries()) if (i !== index && i !== index + 1) cancel(other);

		const next = pages[index + 1];
		const p = pages[index] ?? EMPTY;
		const current = pages;
		if (!bodyNow(p)) {
			void bodyLater(p).then(
				(body) => {
					if (page !== index || pages !== current) return;
					return editor.editReply({ ...payload(body), components: [controls(index, true)] });
				},
				() => {},
			);
		}
		if (next) bodyLater(next).catch(() => {});
	};
	fillIn(page);

	const collector = message.createMessageComponentCollector({
		componentType: ComponentType.Button,
		time: PAGE_TIMEOUT_MS,
		filter: (i) => i.user.id === interaction.user.id,
	});

	collector.on("collect", async (i) => {
		editor = i;
		collector.resetTimer();
		if (i.customId !== "refresh" || !refresh) {
			page = Math.max(0, Math.min(i.customId === "next" ? page + 1 : page - 1, pages.length - 1));
			await i.update({ ...payload(shown(page)), components: [controls(page, true)] });
			fillIn(page);
			return;
		}

		refreshing = true;
		await i.update({ components: [controls(page, true)] });
		try {
			const fresh = await refresh();
			for (const p of pages) cancel(p);
			pages = fresh.length > 0 ? fresh : [EMPTY];
		} catch (err) {
			console.error("[paginate] refresh failed:", err);
		} finally {
			refreshing = false;
		}
		page = Math.min(page, pages.length - 1);
		await i.editReply({ ...payload(shown(page)), components: [controls(page, true)] }).catch(() => {});
		fillIn(page);
	});

	collector.on("end", () => {
		void editor.editReply({ components: [controls(page, false)] }).catch(() => {});
	});
}
