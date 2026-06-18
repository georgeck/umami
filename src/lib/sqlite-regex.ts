// SQLite ships a `REGEXP` operator in its grammar but no default implementation;
// the host application must register one. We need it so the app-level filter
// operators `regex` / `notRegex` (see `OPERATORS` in `src/lib/constants.ts`)
// preserve the regex semantics users expect from the UI filter builder.
//
// The Prisma driver adapter (`@prisma/adapter-better-sqlite3`) constructs its
// own internal `better-sqlite3` Database instance and does not expose it, so
// we cannot call `db.function('regexp', ...)` on that connection directly.
// Instead we wrap `Database.prototype.prepare` and lazily register the
// function on each instance the first time it prepares a statement. A WeakSet
// guards against double-registration. The patch is idempotent and safe to
// import from anywhere; it runs exactly once at module load.
//
// Coupling note: this relies on the adapter using `new Database(...)` from the
// `better-sqlite3` package (true as of @prisma/adapter-better-sqlite3 7.8.0).
// If a future adapter version swaps the driver, `regex`/`notRegex` filters
// will start returning wrong results; the test suite should catch this via
// the smoke test that exercises a regex filter end-to-end.
import Database from 'better-sqlite3';

const registered = new WeakSet<Database.Database>();

const originalPrepare = Database.prototype.prepare;

Database.prototype.prepare = function (this: Database.Database, ...args: Parameters<typeof originalPrepare>) {
  if (!registered.has(this)) {
    this.function('regexp', { deterministic: true }, (pattern: unknown, value: unknown) => {
      if (pattern == null || value == null) return null;
      try {
        return new RegExp(String(pattern)).test(String(value)) ? 1 : 0;
      } catch {
        // Invalid regex pattern from user input should not crash the query.
        return 0;
      }
    });
    registered.add(this);
  }
  return originalPrepare.apply(this, args);
};
