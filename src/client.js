/**
 * Thin gRPC client for the Ultipa `ultipa-gqldb` server.
 *
 * Auth: SessionService.Login(username, password[, default_graph]) -> session_id,
 * then that id rides every call as the gRPC metadata header `session-id`.
 * Query: QueryService.Gql(GqlRequest) -> GqlResponse, or QueryService.GqlStream for
 * results too large for one response (the server refuses those on Gql with "result
 * set too large"). This is the whole surface the Tina4 graph adapter needs;
 * node/edge/traverse are built in GQL on top of query().
 */
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';

import { decode, encode } from './codec.js';
import { UltipaError, UltipaConnectError } from './errors.js';

export const DEFAULT_PORT = 60061;
// What the server says on Gql when a result is too big for one response.
const TOO_LARGE = 'result set too large';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = join(__dirname, '..', 'proto', 'gqldb.proto');

// Load the .proto dynamically at runtime — no codegen needed.
const packageDef = protoLoader.loadSync(PROTO_PATH, {
  keepCase: true,
  longs: String,
  enums: Number,
  bytes: Buffer,
  defaults: true,
  oneofs: true,
});
const gqldb = grpc.loadPackageDefinition(packageDef).gqldb;

function toNum(v) {
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') return Number(v);
  return v || 0;
}

export class UltipaResult {
  /** A gqldb result set — columns + rows, shaped like Tina4's DatabaseResult. */
  constructor(resp) {
    this.columns = [...(resp.columns || [])];
    this.rows = (resp.rows || []).map((row) => (row.values || []).map((v) => decode(v)));
    this.rowCount = toNum(resp.row_count);
    this.rowsAffected = toNum(resp.rows_affected);
    this.warnings = [...(resp.warnings || [])];
    this.currentGraph = resp.current_graph || '';
    const d = resp.dml_stats || {};
    this.dmlStats = {
      inserted_nodes: toNum(d.inserted_nodes),
      inserted_edges: toNum(d.inserted_edges),
      deleted_nodes: toNum(d.deleted_nodes),
      deleted_edges: toNum(d.deleted_edges),
      set_nodes: toNum(d.set_nodes),
      set_edges: toNum(d.set_edges),
    };
  }

  /** Add the rows of a further streamed batch. */
  extend(resp) {
    if (!this.columns.length) this.columns = [...(resp.columns || [])];
    for (const row of resp.rows || []) this.rows.push((row.values || []).map((v) => decode(v)));
    this.rowCount = this.rows.length;
    this.warnings.push(...(resp.warnings || []));
    return this;
  }

  /** Rows as objects keyed by column name. */
  dicts() {
    return this.rows.map((row) => {
      const o = {};
      this.columns.forEach((c, i) => {
        o[c] = row[i];
      });
      return o;
    });
  }

  /** The first cell of the first row, or null. */
  scalar() {
    return this.rows.length && this.rows[0].length ? this.rows[0][0] : null;
  }

  [Symbol.iterator]() {
    return this.dicts()[Symbol.iterator]();
  }

  get length() {
    return this.rows.length;
  }
}

export class UltipaClient {
  constructor({
    host,
    port = DEFAULT_PORT,
    username = null,
    password = null,
    graph = null,
    connectTimeout = 10,
    useTls = false,
  } = {}) {
    this.host = host;
    this.port = parseInt(port, 10);
    this.username = username;
    this.password = password;
    this.graph = graph || '';
    this.connectTimeout = Number(connectTimeout);
    this.useTls = useTls;
    this._session = null;
    this._query = null;
    this._sessionId = null;
    this.serverVersion = null;
  }

  /** ultipa://user:pass@host:port/graph?connect_timeout=5&tls=1 */
  static fromUrl(url, opts = {}) {
    const u = new URL(url);
    const q = u.searchParams;
    const tls =
      q.get('tls') === '1' ||
      q.get('tls') === 'true' ||
      url.startsWith('ultipas://') ||
      opts.useTls ||
      false;
    return new UltipaClient({
      host: u.hostname,
      port: u.port ? parseInt(u.port, 10) : DEFAULT_PORT,
      username: decodeURIComponent(u.username || '') || q.get('user') || opts.username || null,
      password: decodeURIComponent(u.password || '') || q.get('password') || opts.password || null,
      graph: decodeURIComponent((u.pathname || '/').replace(/^\//, '')) || opts.graph || null,
      connectTimeout: Number(q.get('connect_timeout') ?? opts.connectTimeout ?? 10),
      useTls: tls,
    });
  }

  // -- connection ---------------------------------------------------------
  async connect() {
    if (this._sessionId !== null) return this;
    const target = `${this.host}:${this.port}`;
    const creds = this.useTls
      ? grpc.credentials.createSsl()
      : grpc.credentials.createInsecure();

    this._session = new gqldb.SessionService(target, creds);
    this._query = new gqldb.QueryService(target, creds);

    const started = process.hrtime.bigint();
    const elapsed = () => Number(process.hrtime.bigint() - started) / 1e9;

    // Wait for the channel to become ready within connectTimeout.
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + this.connectTimeout * 1000;
      this._session.waitForReady(deadline, (err) => {
        if (err) {
          this.close();
          reject(new UltipaConnectError(this.host, this.port, elapsed(), err));
        } else {
          resolve();
        }
      });
    });

    // Login.
    const resp = await new Promise((resolve, reject) => {
      const deadline = new Date(Date.now() + this.connectTimeout * 1000);
      this._session.Login(
        {
          username: this.username || '',
          password: this.password || '',
          default_graph: this.graph,
        },
        { deadline },
        (err, res) => {
          if (err) {
            this.close();
            reject(wrap(err, 'login failed'));
          } else {
            resolve(res);
          }
        }
      );
    });

    this._sessionId = String(resp.session_id);
    this.serverVersion = resp.server_version;
    return this;
  }

  _metadata() {
    const md = new grpc.Metadata();
    md.set('session-id', String(this._sessionId));
    return md;
  }

  // -- queries ------------------------------------------------------------
  _request(gql, { params = null, graph = undefined, readOnly = true, timeout = null } = {}) {
    const parameters = Object.entries(params || {}).map(([name, value]) => ({
      name,
      value: encode(value),
    }));
    return {
      gql,
      graph_name: graph !== undefined ? graph : this.graph,
      parameters,
      session_id: this._sessionId || '0',
      read_only: readOnly,
      timeout: timeout ? parseInt(timeout, 10) : 0,
    };
  }

  _callOptions(timeout) {
    const opts = {};
    if (timeout) opts.deadline = new Date(Date.now() + Number(timeout) * 1000);
    return opts;
  }

  /**
   * Run a GQL statement and return an UltipaResult. Rejects on error.
   *
   * A read whose result the server will not return in one response ("result set
   * too large") is run again through GqlStream and its batches joined, so a
   * whole-graph read just works. A write is never run twice.
   */
  async query(gql, { params = null, graph = undefined, readOnly = true, timeout = null } = {}) {
    await this.connect();
    const req = this._request(gql, { params, graph, readOnly, timeout });
    let resp;
    try {
      resp = await new Promise((resolve, reject) => {
        this._query.Gql(req, this._metadata(), this._callOptions(timeout), (err, res) => {
          if (err) reject(err);
          else resolve(res);
        });
      });
    } catch (err) {
      if (readOnly && String((err && err.details) || '').includes(TOO_LARGE)) {
        return this._collect(req, timeout);
      }
      throw wrap(err, 'gql failed');
    }
    return new UltipaResult(resp);
  }

  /** The GqlResponse batches of a GqlStream call, one per server batch. */
  async *_batches(req, timeout) {
    const call = this._query.GqlStream(req, this._metadata(), this._callOptions(timeout));
    let done = false;
    try {
      for await (const resp of call) yield resp;
      done = true;
    } catch (err) {
      done = true;
      throw wrap(err, 'gql stream failed');
    } finally {
      if (!done) call.cancel(); // the caller stopped early
    }
  }

  async _collect(req, timeout) {
    let result = null;
    for await (const resp of this._batches(req, timeout)) {
      result = result ? result.extend(resp) : new UltipaResult(resp);
    }
    return result || new UltipaResult({});
  }

  /**
   * Run a GQL statement through GqlStream and yield its rows as objects keyed by
   * column, a server batch at a time - for results too big to hold at once:
   *
   *     for await (const row of db.stream('MATCH (a)-[e]->(b) RETURN e')) { ... }
   */
  async *stream(gql, { params = null, graph = undefined, readOnly = true, timeout = null } = {}) {
    await this.connect();
    const req = this._request(gql, { params, graph, readOnly, timeout });
    for await (const resp of this._batches(req, timeout)) {
      yield* new UltipaResult(resp).dicts();
    }
  }

  /** Run a writing GQL statement (readOnly=false). */
  async execute(gql, { params = null, graph = undefined, timeout = null } = {}) {
    return this.query(gql, { params, graph, readOnly: false, timeout });
  }

  close() {
    if (this._session) this._session.close();
    if (this._query) this._query.close();
    this._session = null;
    this._query = null;
    this._sessionId = null;
  }
}

function wrap(rpcError, prefix) {
  const codeName =
    rpcError && rpcError.code != null ? grpc.status[rpcError.code] || String(rpcError.code) : null;
  const detail = (rpcError && (rpcError.details || rpcError.message)) || String(rpcError);
  return new UltipaError(`${prefix}: ${detail}`, { code: codeName, cause: rpcError });
}
