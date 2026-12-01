import { InteractionContextType } from "discord.js";
import { GetStorageGrant, GrantStorage, RefreshPlayer } from "../../../helpers/Grants.ts";
import { Perms } from "../../../helpers/Permissions.ts";
import { ResolveUser } from "../../../helpers/Roblox.ts";
import { Command, UserOption } from "../../Command.ts";

const MB = 1024 * 1024;
const BASE_MB = 5; // the game's PLAYER_STORAGE_CAP; the grant is added on top

export const Storage = new Command({
	name: "storage",
	description: "Manage a Roblox user's extra save storage",
	permissions: Perms.Owner,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	subcommands: {
		grant: {
			description: `Give a user extra storage on top of the ${BASE_MB} MB every player has`,
			options: {
				user: UserOption(),
				mb: {
					integer: { description: "Extra MB, replacing any earlier grant", required: true, min: 1, max: 50 },
				},
			},
		},
		revoke: {
			description: `Drop a user's grant, returning them to ${BASE_MB} MB`,
			options: { user: UserOption() },
		},
		show: {
			description: "Show a user's storage grant",
			options: { user: UserOption() },
		},
	},
	async execute(interaction) {
		const sub = interaction.options.getSubcommand();
		const user = await ResolveUser(interaction.options.getString("user", true));
		const who = `__${user.name}__ (${user.id})`;
		const total = (extra: number) => `${BASE_MB + extra / MB} MB in total`;

		if (sub === "show") {
			const extra = await GetStorageGrant(user.id);
			const content = extra
				? `${who} has **+${extra / MB} MB**, ${total(extra)}.`
				: `${who} has no storage grant (${BASE_MB} MB).`;
			await interaction.editReply({ content, allowedMentions: { parse: [] } });
			return;
		}

		const extra = sub === "revoke" ? 0 : interaction.options.getInteger("mb", true) * MB;
		await GrantStorage(user.id, extra);
		await RefreshPlayer(user.id);

		const content = extra
			? `**Granted** ${who} +${extra / MB} MB, ${total(extra)}. Applies in game within seconds, or when they next join.`
			: `**Revoked** ${who}'s storage grant. They are back to ${BASE_MB} MB; saves already over it stay, but cannot grow.`;
		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
