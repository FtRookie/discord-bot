import { InteractionContextType } from "discord.js";
import { Command, userOption } from "@/command/Command.ts";
import { paginate } from "@/discord/Paginate.ts";
import { Perms } from "@/discord/Permissions.ts";
import { readSlotList, type SlotSummary } from "@/game/builds/SavedSlots.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";

const SLOTS_PER_PAGE = 30; // a row runs to about 60 characters, and a message stops at 2,000
const NAME_CHARS = 40;

// a backtick in a slot name would close the code block
const line = (s: SlotSummary, indexWidth: number, blocksWidth: number) =>
	`${String(s.index).padStart(indexWidth)}  ${s.blocks.toLocaleString("en-US").padStart(blocksWidth)}  ${s.name.replaceAll("`", "ˋ").slice(0, NAME_CHARS)}`;

export const SlotsOf = new Command({
	name: "slots-of",
	description: "List a player's save slots: each one's index, as /builds index takes it, block count and name",
	permissions: Perms.Inspect,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		player: userOption(),
	},
	async execute(interaction) {
		const player = await resolveUser(interaction.options.getString("player", true));
		const slots = await readSlotList(player.id);
		const heading = `__${player.name}__ (\`${player.id}\`) · **${slots.length}** saved slot(s)`;
		if (slots.length === 0) {
			await interaction.editReply({ content: `${heading}\nNothing saved.`, allowedMentions: { parse: [] } });
			return;
		}

		const indexWidth = Math.max(5, ...slots.map((s) => String(s.index).length));
		const blocksWidth = Math.max(6, ...slots.map((s) => s.blocks.toLocaleString("en-US").length));
		const header = `${"index".padStart(indexWidth)}  ${"blocks".padStart(blocksWidth)}  name`;
		const pages: string[] = [];
		for (let i = 0; i < slots.length; i += SLOTS_PER_PAGE) {
			const rows = slots.slice(i, i + SLOTS_PER_PAGE).map((s) => line(s, indexWidth, blocksWidth));
			pages.push(
				`${heading}\n\`\`\`\n${header}\n${rows.join("\n")}\n\`\`\`\n-# -1 is the last run, -2 the last exit.`,
			);
		}
		await paginate(interaction, pages);
	},
});
