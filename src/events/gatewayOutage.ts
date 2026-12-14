import { Events } from "discord.js";
import { gatewayWatch } from "../gatewayWatch.ts";
import { log } from "../log.ts";
import type { Event } from "./types.ts";

// The bot runs one shard, so a shard's events are the session's.
export default [
	{
		name: Events.ShardReconnecting,
		execute: () => gatewayWatch.offline(),
	},
	// A close Discord says not to retry, such as 4004 for a refused token.
	// discord.js stops there, so the outage never ends.
	{
		name: Events.ShardDisconnect,
		execute: ({ code }) => {
			log.warn("gateway_closed", { close_code: code });
			gatewayWatch.offline();
		},
	},
	{ name: Events.ShardReady, execute: () => gatewayWatch.online() },
	{ name: Events.ShardResume, execute: () => gatewayWatch.online() },
] satisfies Event[];
