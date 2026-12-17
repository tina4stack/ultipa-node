/**
 * Live, no-mock tests for the Ultipa driver against a real gqldb server.
 *
 *     TINA4_TEST_ULTIPA_URL=ultipa://admin:C8e1234!@192.168.88.99:60071 node test/test_driver.js
 *
 * Uses the existing `default` graph (the community edition caps graph count), with a
 * dedicated `Tina4TestNode` label it inserts and deletes, so it never mutates real data.
 */
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { UltipaClient, UltipaError, UltipaConnectError } from '../src/index.js';

const URL_ = process.env.TINA4_TEST_ULTIPA_URL || 'ultipa://admin:C8e1234!@192.168.88.99:60071';
const GRAPH = process.env.TINA4_TEST_ULTIPA_GRAPH || 'default';
const LABEL = 'Tina4TestNode';
const VIZ_LABEL = 'Tina4VizNode';
const PATH_LABEL = 'Tina4PathNode';
const BLOB_LABEL = 'Tina4BlobNode';

async function cleanup(db) {
  try {
    await db.execute(`MATCH (n:${LABEL}) DETACH DELETE n`);
  } catch (e) {
    if (!(e instanceof UltipaError)) throw e;
  }
}

async function cleanupViz(db) {
  try {
    await db.execute(`MATCH (n:${VIZ_LABEL}) DETACH DELETE n`);
  } catch (e) {
    if (!(e instanceof UltipaError)) throw e;
  }
}

async function cleanupPath(db) {
  try {
    await db.execute(`MATCH (n:${PATH_LABEL}) DETACH DELETE n`);
  } catch (e) {
    if (!(e instanceof UltipaError)) throw e;
  }
}

async function cleanupBlob(db) {
  try {
    await db.execute(`MATCH (n:${BLOB_LABEL}) DETACH DELETE n`);
  } catch (e) {
    if (!(e instanceof UltipaError)) throw e;
  }
}

async function testScalarRoundtrip(db) {
  const r = await db.query("RETURN 1 AS n, 'hi' AS s, 3.14 AS f, true AS b");
  assert.deepStrictEqual(r.columns, ['n', 's', 'f', 'b'], JSON.stringify(r.columns));
  const row = r.rows[0];
  assert.strictEqual(row[0], 1, `n=${row[0]}`);
  assert.strictEqual(row[1], 'hi', `s=${row[1]}`);
  assert.ok(Math.abs(row[2] - 3.14) < 1e-9, `f=${row[2]}`);
  assert.strictEqual(row[3], true, `b=${row[3]}`);
  console.log(`PASS scalar-roundtrip  (server ${db.serverVersion})`);
}

async function testNodeWriteRead(db) {
  const w = await db.execute(
    `INSERT (:${LABEL} {name: 'Alice', age: 30}), (:${LABEL} {name: 'Bob', age: 25})`
  );
  assert.strictEqual(w.dmlStats.inserted_nodes, 2, JSON.stringify(w.dmlStats));
  const r = await db.query(
    `MATCH (n:${LABEL}) WHERE n.name = $name RETURN n.name AS name, n.age AS age`,
    { params: { name: 'Alice' } }
  );
  assert.deepStrictEqual(r.dicts(), [{ name: 'Alice', age: 30 }], JSON.stringify(r.dicts()));
  console.log('PASS node-write-read   (INSERT 2 nodes, matched Alice/30 by param)');
}

async function testNodeDecode(db) {
  await db.execute(
    `INSERT (:${VIZ_LABEL} {name: 'Alice', age: 30}), (:${VIZ_LABEL} {name: 'Bob', age: 25})`
  );
  const r = await db.query(`MATCH (n:${VIZ_LABEL} {name: 'Alice'}) RETURN n`);
  const n = r.rows[0][0];
  assert.ok(n && typeof n === 'object', `expected an object node, got ${JSON.stringify(n)}`);
  assert.strictEqual(n._kind, 'node', `_kind=${n._kind}`);
  assert.deepStrictEqual(n.labels, [VIZ_LABEL], JSON.stringify(n.labels));
  assert.deepStrictEqual(
    n.properties,
    { name: 'Alice', age: 30 },
    JSON.stringify(n.properties)
  );
  assert.ok(typeof n.id === 'string' && n.id.length > 0, `id must be a non-empty uuid string: ${n.id}`);
  console.log(`PASS node-decode       (node ${JSON.stringify({ ...n, id: '<uuid>' })})`);
}

async function testEdgeDecode(db) {
  await db.execute(
    `MATCH (a:${VIZ_LABEL} {name: 'Alice'}), (b:${VIZ_LABEL} {name: 'Bob'}) ` +
      `INSERT (a)-[:KNOWS {since: 2020}]->(b)`
  );
  const r = await db.query(
    `MATCH (:${VIZ_LABEL})-[e:KNOWS]->(:${VIZ_LABEL}) RETURN e`
  );
  const e = r.rows[0][0];
  assert.ok(e && typeof e === 'object', `expected an object edge, got ${JSON.stringify(e)}`);
  assert.strictEqual(e._kind, 'edge', `_kind=${e._kind}`);
  assert.strictEqual(e.type, 'KNOWS', `type=${e.type}`);
  assert.deepStrictEqual(e.properties, { since: 2020 }, JSON.stringify(e.properties));
  assert.ok(typeof e.from === 'string' && e.from.length > 0, `from must be a uuid string: ${e.from}`);
  assert.ok(typeof e.to === 'string' && e.to.length > 0, `to must be a uuid string: ${e.to}`);
  assert.ok(typeof e.id === 'string' && e.id.length > 0, `id must be a string: ${e.id}`);
  console.log(`PASS edge-decode       (edge ${JSON.stringify({ ...e, id: '<id>', from: '<uuid>', to: '<uuid>' })})`);
}

async function testListDecode(db) {
  // A literal list decodes into a real JS array of decoded scalars.
  const lit = await db.query("RETURN [1, 'two', 3.0] AS list");
  const cell = lit.rows[0][0];
  assert.ok(Array.isArray(cell), `expected an Array, got ${JSON.stringify(cell)}`);
  assert.deepStrictEqual(cell, [1, 'two', 3], JSON.stringify(cell));

  // SHOW NODE LABELS returns a `label` column of type LIST (one-element lists).
  const r = await db.query('SHOW NODE LABELS');
  const li = r.columns.indexOf('label');
  assert.ok(li >= 0, `expected a 'label' column, got ${JSON.stringify(r.columns)}`);
  const label = r.rows[0][li];
  assert.ok(Array.isArray(label), `label cell must be an Array, got ${JSON.stringify(label)}`);
  assert.ok(
    typeof label[0] === 'string' && label[0].length > 0,
    `first element must be a non-empty string, got ${JSON.stringify(label[0])}`
  );
  console.log(`PASS list-decode       (literal ${JSON.stringify(cell)}, label ${JSON.stringify(label)})`);
}

async function testMapDecode(db) {
  // db.overview() returns a MAP-typed cell (PROPERTY_TYPE_MAP=16), wire-identical
  // to a node/edge prop block: it must decode into a plain object, not raw bytes.
  const r = await db.query('RETURN db.overview()');
  const cell = r.rows[0][0];
  assert.ok(
    cell && typeof cell === 'object' && !Buffer.isBuffer(cell) && !Array.isArray(cell),
    `expected a decoded MAP object, got ${Buffer.isBuffer(cell) ? 'raw bytes' : JSON.stringify(cell)}`
  );

  const labelCounts = cell.labelCounts;
  assert.ok(Array.isArray(labelCounts), `labelCounts must be an array, got ${JSON.stringify(labelCounts)}`);
  assert.ok(labelCounts.length >= 1, `labelCounts must have >= 1 entry, got ${labelCounts.length}`);
  for (const lc of labelCounts) {
    assert.ok(
      lc && typeof lc === 'object' && 'label' in lc && 'count' in lc && 'type' in lc,
      `each labelCounts entry needs label/count/type, got ${JSON.stringify(lc)}`
    );
  }

  const edgePatterns = cell.edgePatterns;
  assert.ok(Array.isArray(edgePatterns), `edgePatterns must be an array, got ${JSON.stringify(edgePatterns)}`);
  for (const ep of edgePatterns) {
    assert.ok(
      ep && typeof ep === 'object' &&
        'fromLabel' in ep && 'edgeLabel' in ep && 'toLabel' in ep && 'edgeCount' in ep,
      `each edgePatterns entry needs fromLabel/edgeLabel/toLabel/edgeCount, got ${JSON.stringify(ep)}`
    );
  }

  // node-decode inserted this label, so the check needs no seeded data
  const known = labelCounts.find((lc) => lc.label === VIZ_LABEL);
  assert.ok(known, `expected the ${VIZ_LABEL} label in ${JSON.stringify(labelCounts.map((l) => l.label))}`);
  assert.strictEqual(typeof known.count, 'number', `known label count must be numeric, got ${JSON.stringify(known.count)}`);

  console.log(
    `PASS map-decode        (labelCounts=${labelCounts.length}, edgePatterns=${edgePatterns.length}, ` +
      `${known.label}.count=${known.count})`
  );
}

async function testDatetimeDecode(db) {
  // SHOW USERS returns a `created_at` column of type DATETIME/TIMESTAMP
  // (8-byte little-endian unix time). It must decode to an ISO-8601 string,
  // not raw bytes.
  const r = await db.query('SHOW USERS');
  const ci = r.columns.indexOf('created_at');
  assert.ok(ci >= 0, `expected a 'created_at' column, got ${JSON.stringify(r.columns)}`);
  const cell = r.rows[0][ci];
  assert.ok(
    typeof cell === 'string',
    `created_at must decode to a string, got ${Buffer.isBuffer(cell) ? 'raw bytes' : JSON.stringify(cell)}`
  );
  assert.ok(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(cell),
    `created_at must match YYYY-MM-DD HH:MM:SS, got ${JSON.stringify(cell)}`
  );
  console.log(`PASS datetime-decode   (created_at=${cell})`);
}

async function testDateDecimalDecode(db) {
  // DATE (PROPERTY_TYPE_DATE=21) is 4 bytes: uint16 LE year, uint8 month, uint8 day,
  // formatted "YYYY-MM-DD". DECIMAL (PROPERTY_TYPE_DECIMAL=13) is a UTF-8 string kept
  // as a string to preserve precision. Neither may come back as raw bytes.
  const r = await db.query("RETURN date('2026-08-21') AS d, cast(3.14 AS decimal) AS m");
  const di = r.columns.indexOf('d');
  const mi = r.columns.indexOf('m');
  assert.ok(di >= 0 && mi >= 0, `expected 'd' and 'm' columns, got ${JSON.stringify(r.columns)}`);
  const d = r.rows[0][di];
  const m = r.rows[0][mi];
  assert.strictEqual(
    d,
    '2026-08-21',
    `date must decode to "2026-08-21", got ${Buffer.isBuffer(d) ? 'raw bytes' : JSON.stringify(d)}`
  );
  assert.strictEqual(typeof m, 'string', `decimal must decode to a string, got ${typeof m}`);
  assert.strictEqual(
    m,
    '3.14',
    `decimal must decode to the string "3.14", got ${Buffer.isBuffer(m) ? 'raw bytes' : JSON.stringify(m)}`
  );
  console.log(`PASS date-decimal      (d=${d}, m=${JSON.stringify(m)})`);
}

async function testAllTypesDecode(db) {
  // Exercises the full extended gqldb type set in one shot: temporal, spatial,
  // vector and interval types. Each must decode to the shape the codec promises.
  const r = await db.query(
    "RETURN time('10:30:00') AS t, " +
      "zoned_datetime('2026-08-21T10:30:00+02:00') AS zdt, " +
      'point({x:1.5,y:2.5}) AS p, ' +
      'vector([1.0,2.0,3.0]) AS v, ' +
      "duration('P1Y2M') AS ym, " +
      "duration('PT1H30M') AS ds"
  );
  const row = r.dicts()[0];
  assert.strictEqual(row.t, '10:30:00', `t=${JSON.stringify(row.t)}`);
  assert.strictEqual(row.zdt, '2026-08-21 10:30:00+02:00', `zdt=${JSON.stringify(row.zdt)}`);
  assert.ok(row.p && row.p._kind === 'point', `p not a point: ${JSON.stringify(row.p)}`);
  assert.strictEqual(row.p.x, 1.5, `p.x=${row.p.x}`);
  assert.strictEqual(row.p.y, 2.5, `p.y=${row.p.y}`);
  assert.strictEqual(row.p.srid, 7203, `p.srid=${row.p.srid}`);
  assert.deepStrictEqual(row.v, [1, 2, 3], `v=${JSON.stringify(row.v)}`);
  assert.deepStrictEqual(row.ym, { months: 14 }, `ym=${JSON.stringify(row.ym)}`);
  assert.deepStrictEqual(
    row.ds,
    { seconds: 5400, nanoseconds: 0 },
    `ds=${JSON.stringify(row.ds)}`
  );
  console.log(
    `PASS all-types-decode  (t=${row.t}, zdt=${row.zdt}, p={${row.p.x},${row.p.y}}, ` +
      `v=${JSON.stringify(row.v)}, ym=${JSON.stringify(row.ym)}, ds=${JSON.stringify(row.ds)})`
  );
}

async function testPathDecode(db) {
  // Seed a 2-node/1-edge Person-KNOWS-Person path, then read it back as a PATH.
  await cleanupPath(db);
  await db.execute(
    `INSERT (:${PATH_LABEL} {name: 'PA'}), (:${PATH_LABEL} {name: 'PB'})`
  );
  await db.execute(
    `MATCH (a:${PATH_LABEL} {name: 'PA'}), (b:${PATH_LABEL} {name: 'PB'}) ` +
      `INSERT (a)-[:KNOWS {since: 2021}]->(b)`
  );
  const r = await db.query(
    `MATCH p=(n:${PATH_LABEL} {name: 'PA'})-[e:KNOWS]->(m) RETURN p LIMIT 1`
  );
  const p = r.rows[0][0];
  assert.ok(p && typeof p === 'object', `expected a path object, got ${JSON.stringify(p)}`);
  assert.strictEqual(p._kind, 'path', `_kind=${p._kind}`);
  assert.strictEqual(p.nodes.length, 2, `expected 2 nodes, got ${p.nodes.length}`);
  assert.strictEqual(p.edges.length, 1, `expected 1 edge, got ${p.edges.length}`);
  const n0 = p.nodes[0];
  assert.strictEqual(n0._kind, 'node', `path node _kind=${n0._kind}`);
  assert.ok(typeof n0.uuid === 'string' && n0.uuid.length > 0, `node.uuid must be truthy: ${JSON.stringify(n0.uuid)}`);
  assert.strictEqual(p.edges[0]._kind, 'edge', `path edge _kind=${p.edges[0]._kind}`);
  console.log(
    `PASS path-decode       (nodes=${p.nodes.length}, edges=${p.edges.length}, node.uuid=${n0.uuid})`
  );
}

async function testBlobRoundtrip(db) {
  // Round-trip raw bytes through a BLOB property: INSERT via param, read back,
  // assert byte equality, then delete the node.
  const b64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  const png = Buffer.from(b64, 'base64');
  await cleanupBlob(db);
  const w = await db.execute(`INSERT (:${BLOB_LABEL} {data: $data})`, {
    params: { data: png },
  });
  assert.strictEqual(w.dmlStats.inserted_nodes, 1, JSON.stringify(w.dmlStats));
  const r = await db.query(`MATCH (n:${BLOB_LABEL}) RETURN n.data AS data`);
  const got = r.rows[0][0];
  assert.ok(Buffer.isBuffer(got), `blob must decode to a Buffer, got ${JSON.stringify(got)}`);
  assert.ok(got.equals(png), `blob bytes differ: got ${got.length}B, want ${png.length}B`);
  const del = await db.execute(`MATCH (n:${BLOB_LABEL}) DETACH DELETE n`);
  assert.ok(del.dmlStats.deleted_nodes >= 1, `expected a deletion, got ${JSON.stringify(del.dmlStats)}`);
  console.log(`PASS blob-roundtrip    (${png.length} bytes round-tripped and deleted)`);
}

async function testWriteFailsLoud(db) {
  let threw = false;
  try {
    await db.execute('THIS IS NOT GQL');
  } catch (e) {
    assert.ok(e instanceof UltipaError, `expected UltipaError, got ${e}`);
    assert.ok(e.message, 'error must carry a message');
    threw = true;
  }
  assert.ok(threw, 'a bad statement must throw, not return');
  console.log('PASS write-fails-loud');
}

async function testLargeRead(db) {
  // 6.3.x refuses a result this size on the plain Gql call ("result set too large,
  // use streaming API"); query() reads it through GqlStream instead, and stream()
  // yields it a batch at a time.
  const n = 25000;
  const r = await db.query(`UNWIND range(1, ${n}) AS x RETURN x`);
  assert.strictEqual(r.length, n, `query() rows=${r.length}`);
  assert.strictEqual(r.rowCount, n, `rowCount=${r.rowCount}`);
  assert.deepStrictEqual(r.rows[0], [1], JSON.stringify(r.rows[0]));
  assert.deepStrictEqual(r.rows[n - 1], [n], JSON.stringify(r.rows[n - 1]));
  let seen = 0;
  let last = null;
  for await (const row of db.stream(`UNWIND range(1, ${n}) AS x RETURN x`)) {
    seen += 1;
    last = row;
  }
  assert.strictEqual(seen, n, `stream() rows=${seen}`);
  assert.deepStrictEqual(last, { x: n }, JSON.stringify(last));
  console.log(`PASS large-read        (${n} rows by query() and by stream())`);
}

async function testConnectTimeout() {
  const started = process.hrtime.bigint();
  let threw = false;
  try {
    await new UltipaClient({
      host: '10.255.255.1',
      port: 60061,
      username: 'admin',
      password: 'x',
      connectTimeout: 2,
    }).connect();
  } catch (e) {
    assert.ok(e instanceof UltipaConnectError, `expected UltipaConnectError, got ${e}`);
    const elapsed = Number(process.hrtime.bigint() - started) / 1e9;
    assert.ok(e.host === '10.255.255.1' && e.port === 60061, 'names host/port');
    assert.ok(elapsed < 5, `timeout not honoured: ${elapsed.toFixed(2)}s`);
    console.log(`PASS connect-timeout   (${e.message}, elapsed ${elapsed.toFixed(2)}s)`);
    threw = true;
  }
  assert.ok(threw, 'expected UltipaConnectError');
}

async function main() {
  const db = UltipaClient.fromUrl(URL_, { connectTimeout: 8 });
  await db.connect();
  db.graph = GRAPH; // data queries need a graph in RBAC mode
  await cleanup(db);
  await cleanupViz(db);
  await cleanupPath(db);
  await cleanupBlob(db);
  try {
    await testScalarRoundtrip(db);
    await testNodeWriteRead(db);
    await testNodeDecode(db);
    await testEdgeDecode(db);
    await testListDecode(db);
    await testMapDecode(db);
    await testDatetimeDecode(db);
    await testDateDecimalDecode(db);
    await testAllTypesDecode(db);
    await testPathDecode(db);
    await testBlobRoundtrip(db);
    await testWriteFailsLoud(db);
    await testLargeRead(db);
  } finally {
    await cleanup(db);
    await cleanupViz(db);
    await cleanupPath(db);
    await cleanupBlob(db);
    db.close();
  }
  await testConnectTimeout();
  console.log('\nALL DRIVER TESTS PASSED');
}

main().catch((e) => {
  console.error('\nTEST FAILURE:', e);
  process.exit(1);
});
