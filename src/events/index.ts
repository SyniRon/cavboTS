import guildAvailable from "./guildAvailable.ts";
import guildMemberAdd from "./guildMemberAdd.ts";
import guildMembersChunk from "./guildMembersChunk.ts";
import guildMemberUpdate from "./guildMemberUpdate.ts";
import guildRoleDelete from "./guildRoleDelete.ts";
import interactionCreate from "./interactionCreate.ts";
import ready from "./ready.ts";
import type { Event } from "./types.ts";

// Every discord.js event the bot listens to.
export const events: Event[] = [
	ready,
	interactionCreate,
	guildAvailable,
	guildMembersChunk,
	guildRoleDelete,
	guildMemberAdd,
	guildMemberUpdate,
];
