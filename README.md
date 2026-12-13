[![Build Test](https://github.com/7Cav/cavbot2/actions/workflows/build_test.yml/badge.svg)](https://github.com/7Cav/cavbot2/actions/workflows/build_test.yml)
[![Deploy](https://github.com/7Cav/cavbot2/actions/workflows/build_and_push.yml/badge.svg)](https://github.com/7Cav/cavbot2/actions/workflows/build_and_push.yml)

# CavBot2

A Discord bot for the 7th Cavalry Gaming Regiment, written in TypeScript with
[discord.js](https://discord.js.org). The Go bot it replaces is in
`deprecated/`.

## Run it locally

You need Node 26 and pnpm (`npm install --global pnpm`).

1. In the [Discord Developer Portal](https://discord.com/developers/applications),
   make an application with a bot. Invite the bot to a test server with the
   `bot` and `applications.commands` scopes.
2. Copy `.env.example` to `.env`. Set `DISCORD_TOKEN`, `GUILD_ID` (your
   test server's ID), `BEARER` (a 7Cav API token) and `BOT_DB_DSN` (a
   Postgres 18 database the bot can own).
3. Run `pnpm install`, then `pnpm dev`. The bot restarts when you save a file.
4. For the panel, the bot's web UI, also set the `PANEL_` variables.
   `.env.example` says what each one holds. Run `pnpm build` once, and the
   bot serves the panel at `PANEL_ADDR`. To change the panel, run
   `pnpm dev:web` beside `pnpm dev` and open <http://localhost:5173>
   instead. It reloads on save. Set `PANEL_BASE_URL` to that address while
   you do.

On login the bot makes the server's slash commands match the command list.
Commands of its own that the list does not have are deleted, so use a test
server.

## Add a command

1. Copy `src/commands/ping.ts` to `src/commands/<name>.ts`. Change the name,
   the description and `execute`.
2. Import it in `src/commands/index.ts` and add it to the `commands` array.
3. Run `pnpm dev` and try the command in your test server.

`data` is a discord.js `SlashCommandBuilder`. The
[discord.js guide](https://discordjs.guide/slash-commands/advanced-creation.html)
shows how to add options, permissions and subcommands.

`src/commands/dispatch.ts` runs each command. It logs each run, and it
sends an error reply when `execute` throws. Thus a command does not catch an
error only to log it.

## Listen to an event

1. Add a file in `src/events/`. `ready.ts` is the example. `name` selects the
   discord.js event and gives the types of the `execute` arguments.
2. Import it in `src/events/index.ts` and add it to the `events` array.
3. If the event needs a gateway intent, add it to the `Client` in
   `src/index.ts`.

## Change the database

1. Add or change a table in `src/db/schema.ts`. Put it in the `bot` schema.
2. Run `pnpm db:generate`. It writes a migration under `src/db/migrations/`.
3. Commit both. The bot applies the migration when it starts.

A migration only adds. A drop or a rename waits for the release after the one
that stops using the old name, so the previous release still runs if a deploy
rolls back. Tests get a migrated database from `testDatabase()` in
`src/db/testing.ts`.

## Checks

`.github/scripts/gate.sh` runs the same checks as CI. To run one check:

```bash
pnpm check   # typecheck and lint
pnpm build   # build the panel's client into web/dist
pnpm test    # tests (*.test.ts next to the code they test)
pnpm fix     # format and apply safe lint fixes
```

## Run with Docker

```bash
docker build -t cavbot2:latest . && docker compose up
```

## License

[MIT](LICENSE)
