import { Client, GatewayIntentBits } from "discord.js";

// Replies repeat member input and forum names, so nothing pings unless a
// reply lets it through. The member list needs GuildMembers, which is
// privileged, and a member cache with no size limit.
export const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
	allowedMentions: { parse: [] },
});
