import { Events } from "discord.js";
import { memberList } from "../memberList.ts";
import type { Event } from "./types.ts";

// Fires on each connect that is not a resume, and after an outage.
export default {
	name: Events.GuildAvailable,
	execute: (guild) => memberList.guildAvailable(guild),
} satisfies Event;
