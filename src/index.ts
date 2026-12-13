import { Client, type ClientEvents, GatewayIntentBits } from "discord.js";
import { env } from "./env.ts";
import { events } from "./events/index.ts";
import type { EventOf } from "./events/types.ts";
import { log } from "./log.ts";

// Replies repeat member input and forum names, so nothing pings unless a
// reply lets it through.
const client = new Client({
	intents: [GatewayIntentBits.Guilds],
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

// Node as PID 1 in a container ignores SIGTERM unless it has a handler.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, async () => {
		log.info("shutting_down", { signal });
		await client.destroy();
		process.exit(0);
	});
}

await client.login(env.discordToken);
