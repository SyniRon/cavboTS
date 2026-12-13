import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { migrationsFolder } from "./index.ts";

// An in-memory Postgres with every migration applied, one for each test.
export async function testDatabase() {
	const db = drizzle({ client: new PGlite() });
	await migrate(db, { migrationsFolder });
	return db;
}
