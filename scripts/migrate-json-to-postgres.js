#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required.');
  process.exit(1);
}

const input = process.argv[2] || process.env.TEST_DB_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'db.json');
if (!fs.existsSync(input)) {
  console.error(`JSON database not found: ${input}`);
  process.exit(1);
}

async function main() {
  const raw = JSON.parse(fs.readFileSync(input, 'utf-8'));
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    max: 1,
  });
  await pool.query(`
    create table if not exists app_state (
      id text primary key,
      data jsonb not null,
      updated_at timestamptz not null default now()
    )
  `);
  await pool.query(
    `insert into app_state (id, data, updated_at)
     values ($1, $2::jsonb, now())
     on conflict (id) do update set data = excluded.data, updated_at = now()`,
    [process.env.DB_STATE_ID || 'main', JSON.stringify(raw)]
  );
  await pool.end();
  console.log(`Imported ${input} into Postgres app_state/${process.env.DB_STATE_ID || 'main'}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
