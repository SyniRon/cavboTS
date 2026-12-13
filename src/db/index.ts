import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { env } from "../env.ts";
import { log } from "../log.ts";

export const migrationsFolder = join(import.meta.dirname, "migrations");

// Postgres notices (such as "schema already exists") go to console by default.
const options = { onnotice: () => {} };

// Lazy: it connects on the first query.
export const db = drizzle({ client: postgres(env.botDbDsn, options) });

// Two containers can start at once in a deploy. The session lock lets one
// migrate at a time, and closing the connection releases it.
export async function migrateDatabase() {
	const client = postgres(env.botDbDsn, { ...options, max: 1 });
	try {
		await client`select pg_advisory_lock(7070)`;
		await migrate(drizzle({ client }), { migrationsFolder });
	} finally {
		await client.end();
	}
	log.info("database_migrated");
}
