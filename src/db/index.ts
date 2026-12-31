import { Database } from "bun:sqlite";

import { drizzle } from "drizzle-orm/bun-sqlite";

import * as schema from "./schema";

const DB_FILE_NAME = process.env.DB_FILE_NAME ?? "database.db";

const sqlite = new Database(DB_FILE_NAME);

sqlite.run(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  user_id integer NOT NULL,
  day integer NOT NULL,
  month integer NOT NULL,
  UNIQUE(user_id)
);

CREATE TABLE IF NOT EXISTS custom_dates (
  id integer PRIMARY KEY AUTOINCREMENT,
  user_id integer NOT NULL,
  name text,
  day integer NOT NULL,
  month integer NOT NULL,
  year integer
);

CREATE INDEX IF NOT EXISTS idx_custom_dates_user_id ON custom_dates(user_id);
`);

function migrateCustomDates() {
  const columns = sqlite
    .query("PRAGMA table_info(custom_dates)")
    .all() as Array<{ name: string; pk: number }>;
  const hasId = columns.some((c) => c.name === "id");
  const userIdIsPk = columns.some((c) => c.name === "user_id" && c.pk === 1);
  if (hasId || !userIdIsPk) return;

  sqlite.run("BEGIN");
  try {
    sqlite.run(`
      CREATE TABLE custom_dates_new (
        id integer PRIMARY KEY AUTOINCREMENT,
        user_id integer NOT NULL,
        name text,
        day integer NOT NULL,
        month integer NOT NULL,
        year integer
      );
    `);
    sqlite.run(`
      INSERT INTO custom_dates_new (user_id, name, day, month, year)
      SELECT user_id, NULL, day, month, year FROM custom_dates;
    `);
    sqlite.run("DROP TABLE custom_dates");
    sqlite.run("ALTER TABLE custom_dates_new RENAME TO custom_dates");
    sqlite.run(
      "CREATE INDEX IF NOT EXISTS idx_custom_dates_user_id ON custom_dates(user_id)",
    );
    sqlite.run("COMMIT");
  } catch (error) {
    sqlite.run("ROLLBACK");
    throw error;
  }
}

migrateCustomDates();

const db = drizzle(sqlite, { schema });

export { db };
