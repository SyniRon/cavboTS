import { statfs } from "node:fs/promises";
import { PermissionFlagsBits } from "discord.js";
import { client } from "../client.ts";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { recorders } from "./discord.ts";
import { createRecordingFiles } from "./files.ts";
import { mix } from "./mix.ts";
import { stopRow } from "./notice.ts";
import { createRecordings } from "./runtime.ts";

const available = () => {
	const guild = client.guilds.cache.get(env.guildId);
	return guild?.available ? guild : undefined;
};

function voiceChannel(channelId: string) {
	const channel = available()?.channels.cache.get(channelId);
	return channel?.isVoiceBased() ? channel : undefined;
}

function chat(channelId: string) {
	const channel = voiceChannel(channelId);
	if (!channel) throw new Error(`channel ${channelId} is not available`);
	return channel;
}

export const recordingFiles = createRecordingFiles(db, {
	dir: env.recordingsDir,
	mix,
});

export const recordings = createRecordings(
	db,
	{
		recorders: () => (env.recorderTokens.length ? recorders.free() : undefined),
		member(userId) {
			const guild = available();
			const member = guild?.members.cache.get(userId);
			return (
				member && {
					name: member.displayName,
					roleIds: [...member.roles.cache.keys()],
					channelId: member.voice.channelId,
				}
			);
		},
		channelName: (channelId) => voiceChannel(channelId)?.name,
		barred(channelId, recorderId) {
			const channel = chat(channelId);
			const can = channel.permissionsFor(recorderId);
			const { ViewChannel, Connect, MoveMembers } = PermissionFlagsBits;
			// Before the member list is in, only the join can tell.
			if (!can) return undefined;
			if (!can.has([ViewChannel, Connect])) return "no_access";
			return channel.full && !can.has(MoveMembers) ? "full" : undefined;
		},
		occupied: (channelId) =>
			available()?.voiceStates.cache.some(
				(state) => state.channelId === channelId && !state.member?.user.bot,
			),
		postNotice: async (channelId, content, recordingId) => {
			const { id } = await chat(channelId).send({
				content,
				components: [stopRow(recordingId)],
			});
			return id;
		},
		editNotice: async (channelId, messageId, content, recordingId) =>
			chat(channelId).messages.edit(messageId, {
				content,
				components: recordingId ? [stopRow(recordingId)] : [],
			}),
		reply: async (channelId, messageId, userId, content) =>
			chat(channelId).send({
				content,
				reply: { messageReference: messageId },
				allowedMentions: { users: [userId] },
			}),
		dm: (userId, content) => client.users.send(userId, content),
		async freeBytes() {
			const { bavail, bsize } = await statfs(env.recordingsDir);
			return bavail * bsize;
		},
	},
	{
		dir: env.recordingsDir,
		panelUrl: env.panel?.baseUrl,
		build: recordingFiles.build,
	},
);
