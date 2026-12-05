import type { AttachmentBuilder, ChatInputCommandInteraction } from "discord.js";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } from "discord.js";

// inside the 15-minute interaction-token window, so a late click fails cleanly rather than erroring
const PAGE_TIMEOUT_MS = 10 * 60 * 1000;

export type PageBody = { content: string; files?: AttachmentBuilder[] };
/**
 * Text, a message with attachments, or one made on demand: `make` runs the first time the page is shown or is
 * next after the one shown, and the page shows `loading` until it settles. `signal` aborts once the user has
 * paged away so that the page is neither shown nor next; `make` should then stop and reject, and it runs
 * again if the page comes back.
 */
export type LazyPage = { make: (signal: AbortSignal) => Promise<PageBody>; loading: string };
export type Page = string | PageBody | LazyPage;

type Making = { readonly body: Promise<PageBody>; readonly abort: AbortController };
const making = new WeakMap<LazyPage, Making>();
const settled = new WeakMap<LazyPage, PageBody>();
const bodyNow = (page: Page): PageBody | undefined =>
	typeof page === "string" ? { content: page } : "make" in page ? settled.get(page) : page;
/** Rejects only when the page was cancelled */
const bodyLater = (page: Page): Promise<PageBody> => {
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
			const failed = { content: `${page.loading}\nFailed: ${err}` };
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
		if (!now && typeof first === "object" && "make" in first)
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
	// a page still pending when shown replaces its loading line once done, unless the user has moved on by then;
	// the next page is started too, so paging forward rarely waits, and every other page still being made is
	// cancelled, so skipping through pages does not leave their work running
	const fillIn = (index: number) => {
		for (const [i, other] of pages.entries()) if (i !== index && i !== index + 1) cancel(other);

		const next = pages[index + 1];
		const p = pages[index] ?? first;
		if (!bodyNow(p)) {
			void bodyLater(p).then(
				(body) => {
					if (page !== index) return;
					return interaction.editReply({ ...payload(body), components: [controls(index, true)] });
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
		page = Math.max(0, Math.min(i.customId === "next" ? page + 1 : page - 1, pages.length - 1));
		await i.update({ ...payload(shown(page)), components: [controls(page, true)] });
		fillIn(page);
	});

	collector.on("end", () => {
		void interaction.editReply({ components: [controls(page, false)] }).catch(() => {});
	});
}
