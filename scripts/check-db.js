/* eslint-disable no-console */
import 'dotenv/config';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import chalk from 'chalk';
import semver from 'semver';
import { PrismaClient } from '../generated/prisma/client.js';

// Resolve the prisma CLI from the project's own node_modules so this script
// works whether invoked via `pnpm check-db`, `node scripts/check-db.js`, or
// `npx node scripts/check-db.js` (pnpm puts .bin on PATH; plain node does not).
const __dirname = fileURLToPath(new URL('.', import.meta.url));
const prismaBin = resolve(__dirname, '..', 'node_modules', '.bin', 'prisma');


// SQLite 3.25.0 added window function support, which the relational query
// layer relies on (e.g. row_number() over (partition by ...) in entry/exit
// page metrics and the journey report).
const MIN_VERSION = '3.25.0';

if (process.env.SKIP_DB_CHECK) {
  console.log('Skipping database check.');
  process.exit(0);
}

const url = process.env.DATABASE_URL;

const adapter = new PrismaBetterSqlite3({ url }, { timestampFormat: 'iso8601' });

const prisma = new PrismaClient({ adapter });

function success(msg) {
  console.log(chalk.greenBright(`✓ ${msg}`));
}

function error(msg) {
  console.log(chalk.redBright(`✗ ${msg}`));
}

async function checkEnv() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not defined.');
  } else {
    success('DATABASE_URL is defined.');
  }

  if (process.env.REDIS_URL) {
    success('REDIS_URL is defined.');
  }
}

async function checkConnection() {
  try {
    await prisma.$connect();

    success('Database connection successful.');
  } catch (e) {
    throw new Error(`Unable to connect to the database: ${e.message}`);
  }
}

async function checkDatabaseVersion() {
  const query = await prisma.$queryRawUnsafe('select sqlite_version() as version');
  const version = semver.valid(semver.coerce(query[0].version));

  if (semver.lt(version, MIN_VERSION)) {
    throw new Error(
      `SQLite version ${version} is not compatible. Please upgrade to ${MIN_VERSION} or greater.`,
    );
  }

  success(`Database version check successful (SQLite ${version}).`);
}

async function applyMigration() {
  if (!process.env.SKIP_DB_MIGRATION) {
    console.log(execSync(`${prismaBin} migrate deploy`).toString());

    success('Database is up to date.');
  }
}

(async () => {
  let err = false;
  for (const fn of [checkEnv, checkConnection, checkDatabaseVersion, applyMigration]) {
    try {
      await fn();
    } catch (e) {
      error(e.message);
      err = true;
    } finally {
      if (err) {
        process.exit(1);
      }
    }
  }
})();
