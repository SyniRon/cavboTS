import { Events } from "discord.js";
import { commands } from "../commands/index.ts";
import { env } from "../env.ts";
import { log } from "../log.ts";
import type { Event } from "./types.ts";

export default {
	name: Events.ClientReady,
	once: true,

	// One bulk overwrite. Discord keeps the ID of each command it already has,
	// so permission overrides set in Server Settings survive a restart.
	async execute(client) {
		await client.application.commands.set(
			commands.map((command) => command.data.toJSON()),
			env.guildId,
		);
		log.info("commands synced", {
			user: client.user.tag,
			count: commands.length,
		});
	},
} satisfies Event;
