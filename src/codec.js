/**
 * Encode/decode gqldb TypedValue <-> JS values.
 *
 * Grounded against the official `gqldb-nodejs` SDK decoder and verified live
 * against gqldb 6.2.130 CE. All multi-byte integers are little-endian.
 *
 * Inside composites (node/edge/map/list/table props) each value is a
 * **TypedValueEntry**: `type:u8 · isNull:u8 · dataLen:u32 · data` — a 1-byte
 * type + 1-byte is-null (NOT a u16 type); a set is-null yields null regardless
 * of data. A property block is `count:u16 · (keyLen:u16 · key · TVE)…`.
 */

// PropertyType enum values (mirrors proto/gqldb.proto and the SDK enum).
export const PropertyType = {
  UNSET: 0,
  INT32: 1,
  UINT32: 2,
  INT64: 3,
  UINT64: 4,
  FLOAT: 5,
  DOUBLE: 6,
  STRING: 7,
  DATETIME: 8,
  TIMESTAMP: 9,
  TEXT: 10,
  BLOB: 11,
  POINT: 12,
  DECIMAL: 13,
  LIST: 14,
  SET: 15,
  MAP: 16,
  NULL: 17,
  BOOL: 18,
  LOCAL_DATETIME: 19,
  ZONED_DATETIME: 20,
  DATE: 21,
  ZONED_TIME: 22,
  LOCAL_TIME: 23,
  YEAR_TO_MONTH: 24,
  DAY_TO_SECOND: 25,
  RECORD: 26,
  POINT3D: 27,
  VECTOR: 28,
  TABLE: 29,
  PATH: 30,
  ERROR: 31,
  NODE: 32,
  EDGE: 33,
};

const PT = PropertyType;

// PropertyType -> [byteWidth, Buffer reader] for the fixed-width numeric types.
const NUMERIC = {
  [PT.INT32]: [4, (b) => b.readInt32LE(0)],
  [PT.UINT32]: [4, (b) => b.readUInt32LE(0)],
  [PT.INT64]: [8, (b) => intFromBig(b.readBigInt64LE(0))],
  [PT.UINT64]: [8, (b) => intFromBig(b.readBigUInt64LE(0))],
  [PT.FLOAT]: [4, (b) => b.readFloatLE(0)],
  [PT.DOUBLE]: [8, (b) => b.readDoubleLE(0)],
};

const STRINGY = new Set([PT.STRING, PT.TEXT]);

// Return a Number when the 64-bit value fits safely, else keep the BigInt.
function intFromBig(v) {
  if (v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(v);
  }
  return v;
}

function toBuffer(data) {
  if (data == null) return Buffer.alloc(0);
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(data);
}

const pad = (n, w) => String(n).padStart(w, '0');

// ── temporal / spatial helpers ──────────────────────────────────────

/** DATE: int16 year, u8 month, u8 day -> "YYYY-MM-DD" (signed year round-trips BCE). */
function date(data) {
  if (data.length < 4) return null;
  const y = data.readInt16LE(0);
  return `${pad(y, 4)}-${pad(data[2], 2)}-${pad(data[3], 2)}`;
}

/** "HH:MM:SS" with an optional fractional-second suffix (trimmed) when nanos != 0. */
function timeStr(h, mi, s, nanos) {
  const base = `${pad(h, 2)}:${pad(mi, 2)}:${pad(s, 2)}`;
  if (!nanos) return base;
  return base + `.${pad(nanos, 9)}`.replace(/0+$/, '').replace(/\.$/, '');
}

/** Signed minute offset -> "+HH:MM" / "-HH:MM". */
function offset(minutes) {
  const sign = minutes >= 0 ? '+' : '-';
  const m = Math.abs(minutes);
  return `${sign}${pad(Math.floor(m / 60), 2)}:${pad(m % 60, 2)}`;
}

/** LOCAL_TIME: u8 h, u8 m, u8 s, [pad], u32 nanos@4 -> "HH:MM:SS[.frac]". */
function localTime(data) {
  if (data.length < 8) return null;
  return timeStr(data[0], data[1], data[2], data.readUInt32LE(4));
}

/** ZONED_TIME: LOCAL_TIME + int16 offsetMinutes@8 -> "HH:MM:SS[.frac]+HH:MM". */
function zonedTime(data) {
  if (data.length < 10) return null;
  return timeStr(data[0], data[1], data[2], data.readUInt32LE(4)) + offset(data.readInt16LE(8));
}

/**
 * LOCAL_DATETIME/DATETIME: int16 year, u8 m,d,h,mi,s, u32 nanos@7
 * -> "YYYY-MM-DD HH:MM:SS[.frac]"; len==8 falls back to legacy unix.
 */
function localDatetime(data) {
  if (data.length >= 11) {
    const y = data.readInt16LE(0);
    const nanos = data.readUInt32LE(7);
    let s = `${pad(y, 4)}-${pad(data[2], 2)}-${pad(data[3], 2)} ` +
      `${pad(data[4], 2)}:${pad(data[5], 2)}:${pad(data[6], 2)}`;
    if (nanos) s += `.${pad(nanos, 9)}`.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  return unix(data);
}

/** ZONED_DATETIME: LOCAL_DATETIME + int16 offset@11 -> "…+HH:MM". */
function zonedDatetime(data) {
  if (data.length >= 13) {
    const y = data.readInt16LE(0);
    const nanos = data.readUInt32LE(7);
    let s = `${pad(y, 4)}-${pad(data[2], 2)}-${pad(data[3], 2)} ` +
      `${pad(data[4], 2)}:${pad(data[5], 2)}:${pad(data[6], 2)}`;
    if (nanos) s += `.${pad(nanos, 9)}`.replace(/0+$/, '').replace(/\.$/, '');
    return s + offset(data.readInt16LE(11));
  }
  return unix(data);
}

/** TIMESTAMP: int64 secs@0, u32 nanos@8 -> "YYYY-MM-DD HH:MM:SS[.frac]" (UTC); len==8 legacy. */
function timestamp(data) {
  if (data.length >= 12) {
    const secs = Number(data.readBigInt64LE(0));
    const nanos = data.readUInt32LE(8);
    const dt = new Date(secs * 1000);
    if (Number.isNaN(dt.getTime())) return secs;
    let s = dt.toISOString().slice(0, 19).replace('T', ' ');
    if (nanos) s += `.${pad(nanos, 9)}`.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  return unix(data);
}

/** Legacy 8-byte unix time (seconds/ms/us) -> "YYYY-MM-DD HH:MM:SS" (UTC). */
function unix(data) {
  if (data.length < 8) return null;
  const v = data.readBigUInt64LE(0);
  let secs;
  if (v > 100000000000000n) secs = Number(v) / 1e6; // > 1e14 -> microseconds
  else if (v > 100000000000n) secs = Number(v) / 1e3; // > 1e11 -> milliseconds
  else secs = Number(v);
  const dt = new Date(secs * 1000);
  if (Number.isNaN(dt.getTime())) return intFromBig(v);
  return dt.toISOString().slice(0, 19).replace('T', ' ');
}

/** POINT: double x@0, double y@8, u32 srid@16 (default 7203). */
function point(data) {
  if (data.length < 16) return null;
  const srid = data.length >= 20 ? data.readUInt32LE(16) : 7203;
  return { _kind: 'point', x: data.readDoubleLE(0), y: data.readDoubleLE(8), srid };
}

/** POINT3D: double x@0, y@8, z@16, u32 srid@24 (default 9757). */
function point3d(data) {
  if (data.length < 24) return null;
  const srid = data.length >= 28 ? data.readUInt32LE(24) : 9757;
  return {
    _kind: 'point3d',
    x: data.readDoubleLE(0),
    y: data.readDoubleLE(8),
    z: data.readDoubleLE(16),
    srid,
  };
}

/** VECTOR: u32 dim@0, then dim float32 -> number[]. */
function vector(data) {
  if (data.length < 4) return [];
  const dim = data.readUInt32LE(0);
  if (data.length < 4 + dim * 4) return [];
  const out = [];
  for (let i = 0; i < dim; i += 1) out.push(data.readFloatLE(4 + i * 4));
  return out;
}

/** ERROR: utf-8 JSON -> {_kind:'error', code, message}. */
function error(data) {
  const text = data.toString('utf8');
  try {
    const obj = JSON.parse(text);
    return { _kind: 'error', code: obj.code ?? 0, message: obj.message ?? '' };
  } catch {
    return { _kind: 'error', code: 0, message: text };
  }
}

// ── composites ──────────────────────────────────────────────────────

/** Little-endian cursor over a self-describing composite blob. */
class Reader {
  constructor(data) {
    this.d = toBuffer(data);
    this.p = 0;
  }

  u16() {
    const v = this.d.readUInt16LE(this.p);
    this.p += 2;
    return v;
  }

  u32() {
    const v = this.d.readUInt32LE(this.p);
    this.p += 4;
    return v;
  }

  u64() {
    const v = this.d.readBigUInt64LE(this.p);
    this.p += 8;
    return v;
  }

  s() {
    const n = this.u16();
    const v = this.d.toString('utf8', this.p, this.p + n);
    this.p += n;
    return v;
  }

  /** A TypedValueEntry: type u8, isNull u8, len u32, data -> value (null if is-null). */
  tve() {
    const type = this.d.readUInt8(this.p);
    const isNull = this.d.readUInt8(this.p + 1) !== 0;
    const n = this.d.readUInt32LE(this.p + 2);
    const data = this.d.subarray(this.p + 6, this.p + 6 + n);
    this.p += 6 + n;
    return isNull ? null : scalar(type, data);
  }

  /** A property block: count:u16 · (keyLen:u16 · key · TVE)… */
  props() {
    const out = {};
    const count = this.u16();
    for (let i = 0; i < count; i += 1) {
      const key = this.s();
      out[key] = this.tve();
    }
    return out;
  }
}

/** LIST/SET: count:u16 · TVE… -> array. */
function list(data) {
  const r = new Reader(data);
  const out = [];
  const count = r.u16();
  for (let i = 0; i < count; i += 1) out.push(r.tve());
  return out;
}

/** TABLE: colCount:u16·cols·rowCount:u16·(cellCount:u16·TVE…). */
function table(data) {
  const r = new Reader(data);
  const columns = [];
  const colCount = r.u16();
  for (let i = 0; i < colCount; i += 1) columns.push(r.s());
  const rows = [];
  const rowCount = r.u16();
  for (let i = 0; i < rowCount; i += 1) {
    const cells = [];
    const cellCount = r.u16();
    for (let j = 0; j < cellCount; j += 1) cells.push(r.tve());
    rows.push(cells);
  }
  return { _kind: 'table', columns, rows };
}

/** Optional 8-byte little-endian uint64 internal-id trailer (as decimal string). */
function trailer(r) {
  return r.p + 8 <= r.d.length ? String(r.u64()) : '';
}

/** NODE: idStr · labelCount:u16·labels · propblock · optional u64 trailer. */
function node(data) {
  const r = new Reader(data);
  const id = r.s();
  const labels = [];
  const labelCount = r.u16();
  for (let i = 0; i < labelCount; i += 1) labels.push(r.s());
  const properties = r.props();
  return { _kind: 'node', id, labels, properties, uuid: trailer(r) };
}

/** EDGE: idStr·labelStr·fromStr·toStr·propblock · optional u64 trailer. */
function edge(data) {
  const r = new Reader(data);
  const id = r.s();
  const type = r.s();
  const from = r.s();
  const to = r.s();
  const properties = r.props();
  return { _kind: 'edge', id, type, from, to, properties, uuid: trailer(r) };
}

/** PATH: nodeCount:u16·(len:u32·nodeData)…·edgeCount:u16·(len:u32·edgeData)…. */
function path(data) {
  const r = new Reader(data);
  const nodes = [];
  const nodeCount = r.u16();
  for (let i = 0; i < nodeCount; i += 1) {
    const n = r.u32();
    nodes.push(node(r.d.subarray(r.p, r.p + n)));
    r.p += n;
  }
  const edges = [];
  const edgeCount = r.u16();
  for (let i = 0; i < edgeCount; i += 1) {
    const n = r.u32();
    edges.push(edge(r.d.subarray(r.p, r.p + n)));
    r.p += n;
  }
  return { _kind: 'path', nodes, edges };
}

// ── dispatch ────────────────────────────────────────────────────────

/** Decode a raw property/value payload of a given PropertyType. */
function scalar(type, data) {
  const num = NUMERIC[type];
  if (num) {
    const [size, read] = num;
    return data.length >= size ? read(data) : null;
  }
  if (STRINGY.has(type)) return data.toString('utf8');
  if (type === PT.BOOL) return !!(data.length && data[0]);
  if (type === PT.NULL || type === PT.UNSET) return null;
  if (type === PT.BLOB) return toBuffer(data);
  if (type === PT.DECIMAL) return data.toString('utf8'); // precision-preserving string
  if (type === PT.DATE) return date(data);
  if (type === PT.DATETIME || type === PT.LOCAL_DATETIME) return localDatetime(data);
  if (type === PT.ZONED_DATETIME) return zonedDatetime(data);
  if (type === PT.TIMESTAMP) return timestamp(data);
  if (type === PT.LOCAL_TIME) return localTime(data);
  if (type === PT.ZONED_TIME) return zonedTime(data);
  if (type === PT.YEAR_TO_MONTH) {
    return { months: data.length >= 4 ? data.readInt32LE(0) : 0 };
  }
  if (type === PT.DAY_TO_SECOND) {
    if (data.length >= 12) {
      return { seconds: intFromBig(data.readBigInt64LE(0)), nanoseconds: data.readUInt32LE(8) };
    }
    return { seconds: 0, nanoseconds: 0 };
  }
  if (type === PT.POINT) return point(data);
  if (type === PT.POINT3D) return point3d(data);
  if (type === PT.VECTOR) return vector(data);
  if (type === PT.LIST || type === PT.SET) return list(data);
  if (type === PT.MAP || type === PT.RECORD) return new Reader(data).props();
  if (type === PT.TABLE) return table(data);
  if (type === PT.NODE) return node(data);
  if (type === PT.EDGE) return edge(data);
  if (type === PT.PATH) return path(data);
  if (type === PT.ERROR) return error(data);
  return toBuffer(data); // future types not yet mapped: raw bytes
}

/** gqldb.TypedValue -> a JS value (null for null; object for node/edge/...). */
export function decode(tv) {
  const type = Number(tv.type);
  if (tv.is_null || type === PT.NULL || type === PT.UNSET) {
    return null;
  }
  return scalar(type, toBuffer(tv.data));
}

/** A JS value -> gqldb.TypedValue, for query parameters. */
export function encode(value) {
  if (value === null || value === undefined) {
    return { type: PT.NULL, data: Buffer.alloc(0), is_null: true };
  }
  if (typeof value === 'boolean') {
    return { type: PT.BOOL, data: Buffer.from([value ? 1 : 0]) };
  }
  if (typeof value === 'bigint') {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(value);
    return { type: PT.INT64, data: b };
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      const b = Buffer.alloc(8);
      b.writeBigInt64LE(BigInt(value));
      return { type: PT.INT64, data: b };
    }
    const b = Buffer.alloc(8);
    b.writeDoubleLE(value);
    return { type: PT.DOUBLE, data: b };
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { type: PT.BLOB, data: Buffer.from(value) };
  }
  // str and anything else -> UTF-8 string.
  return { type: PT.STRING, data: Buffer.from(String(value), 'utf8') };
}
