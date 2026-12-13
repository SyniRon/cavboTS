import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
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

// What feature code takes, so a test can pass testDatabase() in place of db.
export type Database = PgAsyncDatabase<PgQueryResultHKT>;

// Two containers can start at once in a deploy. The transaction pins one
// connection, and its lock lets one container migrate at a time.
export async function migrateDatabase() {
	const client = postgres(env.botDbDsn, { ...options, max: 1 });
	try {
		await drizzle({ client }).transaction(async (tx) => {
			await tx.execute(sql`select pg_advisory_xact_lock(7070)`);
			await migrate(tx, { migrationsFolder });
		});
	} finally {
		await client.end();
	}
	log.info("database_migrated");
}
