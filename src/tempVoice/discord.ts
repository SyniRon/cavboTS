import { ChannelType, type Guild, Routes } from "discord.js";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { createTempVoice } from "./runtime.ts";

const available = () => {
	const guild = client.guilds.cache.get(env.guildId);
	return guild?.available ? guild : undefined;
};

function required(): Guild {
	const guild = available();
	if (!guild) throw new Error("the guild is not available");
	return guild;
}

function overwrites(guild: Guild, channelId: string) {
	const channel = guild.channels.cache.get(channelId);
	if (!channel?.isVoiceBased())
		throw new Error(`channel ${channelId} is not a voice channel`);
	return [...channel.permissionOverwrites.cache.values()];
}

export const tempVoice = createTempVoice(db, {
	guild: available,
	create: async ({ parentId, permissionsFrom, ...channel }) => {
		const guild = required();
		const created = await guild.channels.create({
			...channel,
			type: ChannelType.GuildVoice,
			parent: parentId,
			permissionOverwrites: permissionsFrom
				? overwrites(guild, permissionsFrom)
				: undefined,
		});
		return created.id;
	},
	move: (memberId, channelId) =>
		client.rest.patch(Routes.guildMember(env.guildId, memberId), {
			body: { channel_id: channelId },
		}),
	delete: (channelId, reason) => required().channels.delete(channelId, reason),
	tell: async (channelId, memberId, content) => {
		const channel = required().channels.cache.get(channelId);
		if (!channel?.isSendable())
			throw new Error(`channel ${channelId} takes no messages`);
		await channel.send({ content, allowedMentions: { users: [memberId] } });
	},
});
