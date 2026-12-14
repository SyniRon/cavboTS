import gatewayOutage from "./gatewayOutage.ts";
import guildAvailable from "./guildAvailable.ts";
import guildMembersChunk from "./guildMembersChunk.ts";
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
	...gatewayOutage,
];
