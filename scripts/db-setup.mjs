import { readFileSync } from "node:fs";
import net from "node:net";
import pg from "pg";
import dotenv from "dotenv";
dotenv.config({ path: [".env.local", ".env"], quiet: true });

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

net.setDefaultAutoSelectFamilyAttemptTimeout(2000);
const client = new pg.Client({ connectionString: url });
await client.connect();
for (const file of ["db/schema.sql", "db/seed.sql"]) {
  await client.query(readFileSync(file, "utf8"));
  console.log(`ran ${file}`);
}
await client.end();
