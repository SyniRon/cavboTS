import ping from "./ping.ts";
import type { Command } from "./types.ts";

// Every slash command the bot has. On login the bot makes the guild's
// commands match this list, so a command removed here leaves Discord too.
export const commands: Command[] = [ping];
