import { Client, GatewayIntentBits, Options } from "discord.js";

// Replies repeat member input and forum names, so nothing pings unless a
// reply lets it through. The member list needs GuildMembers, which is
// privileged, and a member cache with no size limit. The metrics need messages
// and voice states, and nothing reads a message from the cache.
export const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMembers,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.GuildVoiceStates,
	],
	makeCache: Options.cacheWithLimits({ MessageManager: 0 }),
	allowedMentions: { parse: [] },
});
