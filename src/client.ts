import {
	Client,
	GatewayIntentBits,
	Options,
	type RateLimitData,
} from "discord.js";

// The hub joins' calls, by method and route, and the longest rate limit each
// one waits out. A longer one fails the call, so a member in a hub hears that
// no channel is coming. A delete fails sooner, since the check that the
// channel is empty gets old while it waits.
const longestWaits = new Map([
	["POST /guilds/:id/channels", 15_000],
	["PATCH /guilds/:id/members/:id", 15_000],
	["DELETE /channels/:id", 1000],
]);
const rejectOnRateLimit = (data: RateLimitData) =>
	data.retryAfter >
	(longestWaits.get(`${data.method} ${data.route}`) ?? Infinity);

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
	rest: { rejectOnRateLimit },
});
