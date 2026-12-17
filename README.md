<p align="center">
  <img src="https://tina4.com/logo.svg" alt="Tina4" height="88">
  &nbsp;&nbsp;<span>&times;</span>&nbsp;&nbsp;
  <img src="https://www.ultipa.com/assets/ultipa-logo.svg" alt="Ultipa" height="40">
</p>

<h1 align="center">tina4-ultipa</h1>
<h3 align="center">The Ultipa graph driver for Node.js</h3>

<p align="center">
  A full-fidelity gRPC client for the <a href="https://www.ultipa.com">Ultipa</a>
  graph database — every GQL type decoded, no Tina4 lock-in.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/tina4-ultipa"><img src="https://img.shields.io/npm/v/tina4-ultipa?color=ed5034&label=npm" alt="npm"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-2f9e44?logo=node.js&logoColor=white" alt="Node">
  <img src="https://img.shields.io/badge/tests-live%20%C2%B7%20no%20mocks-2f9e44" alt="Tests">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT">
  <a href="https://www.ultipa.com"><img src="https://img.shields.io/badge/for-Ultipa%20gqldb-ed5034" alt="Ultipa"></a>
  <a href="https://tina4.com"><img src="https://img.shields.io/badge/part%20of-Tina4-ed5034" alt="Tina4"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="#type-support">Type Support</a> &bull;
  <a href="https://www.ultipa.com/docs">Ultipa Docs</a> &bull;
  <a href="PROTOCOL.md">Protocol</a> &bull;
  <a href="https://tina4.com">tina4.com</a>
</p>

---

A thin, standalone **gRPC driver for the [Ultipa](https://www.ultipa.com) graph
database** (`ultipa-gqldb`). It is the Ultipa driver behind
[Tina4](https://tina4.com)'s graph data layer — but has **no Tina4 dependency** and
is perfectly usable on its own. Tina4's core stays zero-dependency; this driver is
an *optional* package loaded only for `ultipa://` connections, speaking gRPC directly
through [`@grpc/grpc-js`](https://www.npmjs.com/package/@grpc/grpc-js) and
[`@grpc/proto-loader`](https://www.npmjs.com/package/@grpc/proto-loader) — both pure
JavaScript, no native build step.

> **Ultipa** is a high-performance graph database with a GQL (ISO/IEC 39075) query
> surface. Learn more at **[ultipa.com](https://www.ultipa.com)** · docs at
> **[ultipa.com/docs](https://www.ultipa.com/docs)**.

## Why this driver

- **Complete value decoding.** Every gqldb `PropertyType` is decoded to a natural
  JavaScript value — including the composites and temporals most thin clients skip
  (see [Type support](#type-support)).
- **Real gRPC, no codegen.** The `.proto` (`proto/gqldb.proto`) is loaded dynamically
  at runtime via `@grpc/proto-loader`, so there is no reflection round-trip and no
  build step at install time.
- **Fails loud.** A bad statement rejects; it never resolves to a falsy value you
  might miss. An unreachable host rejects within your `connectTimeout`.
- **Cross-language parity.** The same driver exists for
  [Python](https://github.com/tina4stack/ultipa-python),
  [Node.js](https://github.com/tina4stack/ultipa-node),
  [Ruby](https://github.com/tina4stack/ultipa-ruby) and
  [PHP](https://github.com/tina4stack/ultipa-php), decoding byte-for-byte identically.

## Install

```bash
npm install tina4-ultipa
```

## Quick start

```js
import { UltipaClient } from 'tina4-ultipa';

// from a URL...
const db = UltipaClient.fromUrl('ultipa://admin:password@localhost:60061/mygraph');
// ...or explicitly
const db2 = new UltipaClient({
  host: 'localhost',
  port: 60061,
  username: 'admin',
  password: 'password',
  graph: 'mygraph',
});

await db.connect();

// read — GQL text + optional named params
const res = await db.query(
  'MATCH (n:Person) WHERE n.age > $min RETURN n.name AS name',
  { params: { min: 21 } }
);
for (const row of res) {
  console.log(row.name);
}

// write — dml stats on success, rejects on a bad statement
const w = await db.execute("INSERT (:Person {name: 'Alice', age: 30})");
console.log(w.dmlStats.inserted_nodes); // 1

db.close();
```

`query()` runs a read, `execute()` a write — both take GQL and optional `params`
and resolve to an `UltipaResult`:

| Member | Meaning |
|---|---|
| `.columns` | array of column names |
| `.rows` | decoded rows (arrays of JS values) |
| `.dicts()` | rows as objects keyed by column |
| `.scalar()` | first cell of the first row |
| `.rowsAffected`, `.dmlStats`, `.warnings` | write metadata |

The result is iterable (`for (const row of res)` yields the `dicts()` objects) and
exposes a `.length`.

**Large results.** gqldb 6.3 refuses a result too big for one response on the plain
call ("result set too large, use streaming API"). `query()` then reads it through
`QueryService.GqlStream` and joins the batches, so a whole-graph read just works;
a write is never run twice. To work through a large result without holding it all,
use `stream()`, an async iterator that yields rows as objects a server batch at a
time:

```js
for await (const row of db.stream('MATCH (a)-[e]->(b) RETURN e')) {
  // ...
}
```

Errors: a bad statement rejects with `UltipaError`; an
unreachable host rejects with `UltipaConnectError` within `connectTimeout`, naming
host, port and elapsed seconds.

## Type support

Every gqldb `PropertyType` decodes to a natural JavaScript value:

| Category | Types | Decodes to |
|---|---|---|
| Numeric | int32/uint32/int64/uint64, float, double | `number` (large int64 stays a `bigint`) |
| Text | string, text | `string` |
| Boolean / null | bool, null, unset | `boolean` / `null` |
| Binary | **blob** | `Buffer` (e.g. an image, round-trips intact) |
| Decimal | decimal | `string` (precision-preserving) |
| Temporal | date, local/zoned time, local/zoned datetime, timestamp | ISO-8601 `string` |
| Interval | year-to-month, day-to-second | `{ months }` / `{ seconds, nanoseconds }` |
| Spatial | point, point3d | `{ x, y[, z], srid }` object |
| Vector | vector | `number[]` |
| Graph | **node**, **edge**, **path** | object (`_kind` node/edge/path; nodes/edges carry `id`, `labels`/`type`, `properties`, internal `uuid`) |
| Tabular | list, set, map, record, table | `Array` / `object` |
| Error | error | `{ code, message }` |

Node/edge objects include the 8-byte internal-id (`uuid`) trailer emitted by
gqldb 6.1.147+.

## Protocol

`ultipa-gqldb` speaks gRPC (default port `60061`, protobuf package `gqldb`). The
driver authenticates with `SessionService.Login`, passes the returned `session_id`
on every call as the **`session-id`** metadata header, then runs
`QueryService.Gql`. Each value is a `TypedValue{type, bytes}`; all multi-byte
integers are little-endian. The full byte-level encoding is documented in
**[PROTOCOL.md](PROTOCOL.md)** — grounded in Ultipa's official gqldb SDK and proto,
and verified live against gqldb-grpc 6.2.130 CE.

## Sample data pack

Get a real graph into your community-edition instance in seconds — 10 people (with
photos), 3 companies, 3 projects, 5 skills and 62 relationships:

```bash
node examples/seed.js ultipa://admin:PASSWORD@HOST:60061
# graph defaults to "default"; override with TINA4_ULTIPA_GRAPH
```

Then explore it:

```sql
MATCH (n:Person)-[e]->(m) RETURN n, e, m LIMIT 100
RETURN db.overview()
```

The pack lives in [`examples/`](examples/) — `people.json` describes the graph and
`sample_data/faces/*.jpg` are 64px portraits of **AI-generated, non-existent people**
([thispersondoesnotexist.com](https://thispersondoesnotexist.com)) stored as **BLOB**
properties, so it also demonstrates binary round-tripping through gqldb. Re-running is
safe — it clears the demo labels (Person/Company/Project/Skill) first.

## Testing

Real, no-mock tests run against a live server:

```bash
TINA4_TEST_ULTIPA_URL=ultipa://admin:password@host:60061 node test/test_driver.js
```

They cover scalars, node/edge/list/map decoding, the full temporal/spatial/interval
set, path decoding, and a BLOB image round-trip.

## Links

- **Ultipa** — website [ultipa.com](https://www.ultipa.com) · docs [ultipa.com/docs](https://www.ultipa.com/docs) · GQL query language reference in the docs
- **Tina4** — [tina4.com](https://tina4.com) · the framework this driver powers
- **This driver** — [github.com/tina4stack/ultipa-node](https://github.com/tina4stack/ultipa-node) · sibling drivers for [Python](https://github.com/tina4stack/ultipa-python), [Ruby](https://github.com/tina4stack/ultipa-ruby), [PHP](https://github.com/tina4stack/ultipa-php)

## License

MIT. Note: the Ultipa community-edition server is licensed by Ultipa for personal /
non-commercial use — review [Ultipa's terms](https://www.ultipa.com) before you
deploy it. This driver is an independent client and may not be officially supported
by Ultipa.

---

Sponsored by [Code Infinity](https://codeinfinity.co.za) · part of the
[Tina4](https://tina4.com) stack.
