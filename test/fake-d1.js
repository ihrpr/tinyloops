/**
 * In-memory D1 double backed by node:sqlite, loaded with the real
 * schema.sql. Implements the subset of the D1 binding the Worker uses:
 * prepare().bind().first()/all()/run() and batch() (all-or-nothing).
 * Because it runs real SQLite, route tests exercise the actual SQL.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const SCHEMA = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

class Statement {
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }

  bind(...args) {
    return new Statement(this.db, this.sql, args.map((a) => (a === undefined ? null : a)));
  }

  async first() {
    return this.db.prepare(this.sql).get(...this.args) ?? null;
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.args) };
  }

  async run() {
    const r = this.db.prepare(this.sql).run(...this.args);
    return { meta: { changes: Number(r.changes) } };
  }

  // batch() runs statements through this; like D1, row-producing
  // statements (SELECT, or anything with RETURNING) yield their rows
  exec() {
    const stmt = this.db.prepare(this.sql);
    return /^\s*SELECT\b|\bRETURNING\b/i.test(this.sql)
      ? { results: stmt.all(...this.args) }
      : { meta: { changes: Number(stmt.run(...this.args).changes) } };
  }
}

export class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec(SCHEMA);
  }

  prepare(sql) {
    return new Statement(this.db, sql);
  }

  async batch(stmts) {
    this.db.exec('BEGIN');
    try {
      const out = stmts.map((s) => s.exec());
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // test conveniences
  get(sql, ...args) { return this.db.prepare(sql).get(...args) ?? null; }
  all(sql, ...args) { return this.db.prepare(sql).all(...args); }
  run(sql, ...args) { return this.db.prepare(sql).run(...args); }
}
