// First, so a failed start in the imports below reaches Sentry.
import "./sentry.ts";
import type { Server } from "node:http";
import { flush } from "@sentry/node";
import { Client, type ClientEvents, GatewayIntentBits } from "discord.js";
import { db, migrateDatabase } from "./db/index.ts";
import { env } from "./env.ts";
import { events } from "./events/index.ts";
import type { EventOf } from "./events/types.ts";
import { watchGateway } from "./gatewayWatch.ts";
import { log } from "./log.ts";
import { memberList } from "./memberList.ts";
import { startPanel } from "./panel/server.ts";

// Replies repeat member input and forum names, so nothing pings unless a
// reply lets it through. The member list needs GuildMembers, which is
// privileged, and a member cache with no size limit.
const client = new Client({
	intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
	allowedMentions: { parse: [] },
});

function listen<Name extends keyof ClientEvents>(event: EventOf<Name>) {
	const listener = (...args: ClientEvents[Name]) =>
		Promise.try(() => event.execute(...args)).catch((err: unknown) =>
			log.error("event_failed", { event: event.name, err }),
		);
	if (event.once) client.once(event.name, listener);
	else client.on(event.name, listener);
}

for (const event of events) listen(event);
watchGateway(client);

// The panel reads the roles from discord.js's cache, which the Guilds intent
// keeps current.
const roles = () =>
	client.guilds.cache
		.get(env.guildId)
		?.roles.cache.filter((role) => role.id !== env.guildId)
		.map(({ id, name, colors, position, managed }) => ({
			id,
			name,
			color: colors.primaryColor,
			position,
			managed,
		}));

const members = () => {
	const list = memberList.read();
	return list.status === "complete"
		? list.members.map((m) => [...m.roles.cache.keys()])
		: undefined;
};

let panel: Server | undefined;

// Node as PID 1 in a container ignores SIGTERM unless it has a handler.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, async () => {
		log.info("shutting_down", { signal });
		panel?.close();
		await client.destroy();
		await db.$client.end();
		await flush(2000);
		process.exit(0);
	});
}

// A database that cannot be reached or migrated stops the bot before login.
await migrateDatabase();
if (env.panel)
	panel = await startPanel({
		config: env.panel,
		db,
		roles,
		members,
		version: env.version,
	});
await client.login(env.discordToken);
