import milpac from "./milpac.ts";
import ping from "./ping.ts";
import type { Command } from "./types.ts";
import zulu from "./zulu.ts";

// Every slash command the bot has. On login the bot makes the guild's
// commands match this list, so a command removed here leaves Discord too.
export const commands: Command[] = [milpac, ping, zulu];
