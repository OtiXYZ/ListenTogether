import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const WEB_ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DEFAULT_DATABASE_PATH = join(WEB_ROOT, '.local', 'tongpin.sqlite');

class LocalStatement {
  constructor(database, sql, parameters = []) {
    this.database = database;
    this.sql = sql;
    this.parameters = parameters;
  }

  bind(...parameters) { return new LocalStatement(this.database, this.sql, parameters); }

  execute() {
    const result = this.database.prepare(this.sql).run(...this.parameters);
    return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }

  async run() { return this.execute(); }

  async first(column) {
    const row = this.database.prepare(this.sql).get(...this.parameters);
    return column ? row?.[column] ?? null : row ? { ...row } : null;
  }

  async all() {
    return { success: true, results: this.database.prepare(this.sql).all(...this.parameters).map(row => ({ ...row })) };
  }
}

/** The API uses this small D1-compatible surface in both local SQLite and hosting. */
export class LocalDatabase {
  constructor({ dbPath = DEFAULT_DATABASE_PATH, migrationsPath = join(WEB_ROOT, 'drizzle') } = {}) {
    this.path = dbPath === ':memory:' ? dbPath : resolve(dbPath);
    if (this.path !== ':memory:') mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(this.path);
    this.database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    this.database.exec('CREATE TABLE IF NOT EXISTS _local_migrations (name TEXT PRIMARY KEY NOT NULL);');
    try {
      for (const name of readdirSync(migrationsPath).filter(name => name.endsWith('.sql')).sort()) {
        if (this.database.prepare('SELECT name FROM _local_migrations WHERE name = ?').get(name)) continue;
        this.database.exec('BEGIN IMMEDIATE');
        try {
          this.database.exec(readFileSync(join(migrationsPath, name), 'utf8'));
          this.database.prepare('INSERT INTO _local_migrations (name) VALUES (?)').run(name);
          this.database.exec('COMMIT');
        } catch (error) {
          this.database.exec('ROLLBACK');
          throw error;
        }
      }
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  prepare(sql) { return new LocalStatement(this.database, sql); }

  async batch(statements) {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const results = statements.map(statement => statement.execute());
      this.database.exec('COMMIT');
      return results;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  async exec(sql) { this.database.exec(sql); return { count: 1, duration: 0 }; }

  close() {
    if (this._closed) return;
    this._closed = true;
    this.database.close();
  }
}

export const createLocalDatabase = options => new LocalDatabase(options);
export { LocalDatabase as LocalD1 };

class WorkerStatement {
  constructor(database, sql, parameters = []) { this.database = database; this.sql = sql; this.parameters = parameters; }
  bind(...parameters) { return new WorkerStatement(this.database, this.sql, parameters); }
  run() { return this.database.call('run', { sql: this.sql, parameters: this.parameters }); }
  first(column) { return this.database.call('first', { sql: this.sql, parameters: this.parameters, column }); }
  all() { return this.database.call('all', { sql: this.sql, parameters: this.parameters }); }
}

/** Keep synchronous SQLite/fsync outside the HTTP/SSE event loop. No delayed
 * commits: a successful mutation still means the durable transaction finished.
 * The worker uses this same module, so release dependency discovery includes it.
 */
export class WorkerDatabase {
  constructor(options = {}) {
    this.path = options.dbPath === ':memory:' ? ':memory:' : resolve(options.dbPath || DEFAULT_DATABASE_PATH);
    this.pending = new Map();
    this.sequence = 0;
    this.authRevision = 0;
    this.worker = new Worker(new URL(import.meta.url), { workerData: { kind: 'tongpin-sqlite', options: { ...options, dbPath: this.path } } });
    this.ready = new Promise((resolveReady, rejectReady) => { this.resolveReady = resolveReady; this.rejectReady = rejectReady; });
    // A caller can close a failed startup without an unhandled ready rejection.
    this.ready.catch(() => {});
    this.exited = new Promise(resolveExit => {
      this.worker.on('exit', code => {
        if (!this.closed) this.fail(Object.assign(new Error(`SQLite worker exited (${code})`), { code: 'DATABASE_WORKER_EXIT' }));
        resolveExit();
      });
    });
    this.worker.on('error', error => this.fail(error));
    this.worker.on('message', message => {
      if (message.ready) { this.externalVersion = message.dataVersion; this.resolveReady(); return; }
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      if (message.error) request.reject(Object.assign(new Error(message.error.message), { name: message.error.name, code: message.error.code }));
      else {
        if (request.write) this.authRevision++;
        if (request.operation === 'auth-revision' && this.externalVersion !== message.result) {
          this.externalVersion = message.result;
          this.authRevision++;
        }
        request.resolve(message.result);
      }
    });
  }

  fail(error) {
    this.failure ||= error;
    this.rejectReady(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  call(operation, data = {}) {
    if (this.failure || this.closing) return Promise.reject(this.failure || new Error('Database is closing'));
    if (this.pending.size >= 512 && operation !== 'close') return Promise.reject(Object.assign(new Error('Database queue is full'), { code: 'DATABASE_QUEUE_FULL' }));
    // first/all can execute RETURNING writes. Unknown SQL kinds are conservatively
    // treated as writes, including PRAGMA and WITH, rather than trusting the API name.
    const queryRead = ['first', 'all'].includes(operation) && /^\s*(SELECT|VALUES|EXPLAIN)\b/i.test(data.sql);
    const write = ['run', 'batch', 'exec'].includes(operation)
      || (['first', 'all'].includes(operation) && !queryRead);
    if (write) this.authRevision++;
    const id = ++this.sequence;
    return new Promise((resolveRequest, rejectRequest) => {
      this.pending.set(id, { resolve: resolveRequest, reject: rejectRequest, write, operation });
      try { this.worker.postMessage({ id, operation, ...data }); }
      catch (error) { this.pending.delete(id); rejectRequest(error); }
    });
  }

  prepare(sql) { return new WorkerStatement(this, sql); }
  refreshAuthRevision() { return this.call('auth-revision'); }
  batch(statements) {
    if (statements.some(statement => statement.database !== this)) return Promise.reject(new Error('Statements must belong to this database'));
    return this.call('batch', { statements: statements.map(({ sql, parameters }) => ({ sql, parameters })) });
  }
  exec(sql) { return this.call('exec', { sql }); }
  close() {
    if (this.closePromise) return this.closePromise;
    const completion = this.call('close');
    this.closing = true;
    this.closePromise = completion.then(async () => { this.closed = true; await this.exited; });
    return this.closePromise;
  }
}

export const createWorkerDatabase = options => new WorkerDatabase(options);

if (!isMainThread && workerData?.kind === 'tongpin-sqlite') {
  const database = new LocalDatabase(workerData.options);
  parentPort.postMessage({ ready: true, dataVersion: database.database.prepare('PRAGMA data_version').get().data_version });
  parentPort.on('message', async ({ id, operation, sql, parameters = [], column, statements }) => {
    try {
      let result;
      if (operation === 'batch') result = await database.batch(statements.map(item => database.prepare(item.sql).bind(...item.parameters)));
      else if (operation === 'exec') result = await database.exec(sql);
      else if (operation === 'auth-revision') result = database.database.prepare('PRAGMA data_version').get().data_version;
      else if (operation === 'close') database.close();
      else if (['run', 'first', 'all'].includes(operation)) result = await database.prepare(sql).bind(...parameters)[operation](column);
      else throw new Error('Unknown database operation');
      parentPort.postMessage({ id, result });
      if (operation === 'close') parentPort.close();
    } catch (error) {
      parentPort.postMessage({ id, error: { name: error.name, message: error.message, code: error.code } });
    }
  });
}
