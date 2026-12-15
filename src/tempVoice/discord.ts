import {
	ChannelType,
	type Guild,
	type MessageCreateOptions,
	Routes,
	Status,
} from "discord.js";
import { getMilpacByDiscordId } from "../cavApi.ts";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { createHubs, type HubChannel } from "./hubs.ts";
import { suggestionRow } from "./names.ts";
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

// Posts in a channel's text chat. The client pings nobody unless the message
// allows a mention.
async function post(channelId: string, message: MessageCreateOptions) {
	const channel = required().channels.cache.get(channelId);
	if (!channel?.isSendable())
		throw new Error(`channel ${channelId} takes no messages`);
	await channel.send(message);
}

export const tempVoice = createTempVoice(
	db,
	{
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
		rename: async (channelId, name, reason) =>
			required().channels.edit(channelId, { name, reason }),
		delete: (channelId, reason) =>
			required().channels.delete(channelId, reason),
		tell: (channelId, memberId, content) =>
			post(channelId, { content, allowedMentions: { users: [memberId] } }),
		announce: (channelId, content, suggestions) =>
			post(channelId, {
				content,
				components: suggestions.length
					? [suggestionRow(channelId, suggestions)]
					: [],
			}),
	},
	async (memberId) => {
		const milpac = await getMilpacByDiscordId(memberId);
		return typeof milpac === "string"
			? []
			: [milpac.primary, ...milpac.secondaries].map((p) => p.positionTitle);
	},
);

const typeOf = (type: ChannelType): HubChannel["type"] =>
	type === ChannelType.GuildVoice
		? "voice"
		: type === ChannelType.GuildCategory
			? "category"
			: "other";

export const hubs = createHubs(
	db,
	{
		guild() {
			const guild = available();
			return (
				guild && {
					connected: guild.shard.status === Status.Ready,
					maxBitrate: guild.maximumBitrate,
					channels: guild.channels.cache.mapValues((channel) => ({
						name: channel.name,
						type: typeOf(channel.type),
						parentId: channel.parentId,
					})),
				}
			);
		},
		create: async ({ parentId, ...channel }) => {
			const created = await required().channels.create({
				...channel,
				type: ChannelType.GuildVoice,
				parent: parentId,
			});
			return created.id;
		},
		rename: async (channelId, name, reason) =>
			required().channels.edit(channelId, { name, reason }),
		delete: async (channelId, reason) =>
			required().channels.delete(channelId, reason),
	},
	tempVoice,
);
