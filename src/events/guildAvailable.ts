import { Events, type Guild } from "discord.js";
import { db } from "../db/index.ts";
import { env } from "../env.ts";
import { log } from "../log.ts";
import { memberList } from "../memberList.ts";
import { metrics } from "../metrics/discord.ts";
import { missingRoles, readRankLadder } from "../rankLadder.ts";
import { recordings } from "../recording/recordings.ts";
import { tempVoice } from "../tempVoice/discord.ts";
import type { Event } from "./types.ts";

// Catches a rank role or Discharged role deleted while the bot was down,
// which guildRoleDelete never saw. The guild with nothing saved reads the
// role IDs in code, so the test guild reports until an admin saves its own.
async function checkRankRoles(guild: Guild) {
	if (guild.id !== env.guildId) return;
	const { ladder } = await readRankLadder(db);
	const missing = missingRoles(ladder, new Set(guild.roles.cache.keys()));
	if (missing.ranks.length)
		log.error("rank_roles_missing", { ranks: missing.ranks.join(",") });
	if (missing.discharged)
		log.error("discharged_role_missing", { role_id: ladder.roles.discharged });
}

// Fires on each connect that is not a resume, and after an outage.
export default {
	name: Events.GuildAvailable,
	execute: (guild) =>
		Promise.all([
			memberList.guildAvailable(guild),
			checkRankRoles(guild),
			metrics.guildAvailable(),
			guild.id === env.guildId && tempVoice.guildAvailable(),
			guild.id === env.guildId && recordings.guildAvailable(),
		]),
} satisfies Event;
