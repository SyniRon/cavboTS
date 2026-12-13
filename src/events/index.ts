import interactionCreate from "./interactionCreate.ts";
import ready from "./ready.ts";
import type { Event } from "./types.ts";

// Every discord.js event the bot listens to.
export const events: Event[] = [ready, interactionCreate];
