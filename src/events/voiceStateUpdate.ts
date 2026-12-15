import { Events } from "discord.js";
import { env } from "../env.ts";
import { tempVoice } from "../tempVoice/discord.ts";
import type { Event } from "./types.ts";

export default {
	name: Events.VoiceStateUpdate,
	execute: (before, after) =>
		after.guild.id === env.guildId &&
		tempVoice.voiceChanged(after.id, before.channelId, after.channelId),
} satisfies Event;
