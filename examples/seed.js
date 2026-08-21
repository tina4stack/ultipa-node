#!/usr/bin/env node
/**
 * Populate an Ultipa community-edition instance with a small demo social/work graph
 * — people (with photos), companies, projects, skills and their relationships — so you
 * can try the driver and GQL queries against real data in seconds.
 *
 *     node examples/seed.js ultipa://admin:PASSWORD@HOST:60061
 *     # graph defaults to "default"; override with TINA4_ULTIPA_GRAPH
 *
 * Re-running is safe: it clears the demo labels (Person/Company/Project/Skill) first.
 * Photos are 64px JPEGs of AI-generated, non-existent people (thispersondoesnotexist.com),
 * stored as BLOB properties — a nice demo of binary round-tripping through gqldb.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { UltipaClient } from '../src/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, 'sample_data');
const LABELS = ['Person', 'Company', 'Project', 'Skill'];

const load = () => JSON.parse(readFileSync(join(DATA, 'people.json'), 'utf-8'));
const face = (name) => readFileSync(join(DATA, 'faces', name)); // raw JPEG bytes -> Buffer -> BLOB

async function main() {
  const url =
    process.argv[2] ||
    process.env.TINA4_ULTIPA_URL ||
    'ultipa://admin:C8e1234!@localhost:60061';
  const graph = process.env.TINA4_ULTIPA_GRAPH || 'default';

  const db = UltipaClient.fromUrl(url, { connectTimeout: 8 });
  await db.connect();
  db.graph = graph;
  const data = load();
  console.log(`Seeding demo graph into '${graph}' on ${db.serverVersion} …`);

  for (const lbl of LABELS) {
    // clean slate for the demo labels
    await db.execute(`MATCH (n:${lbl}) DETACH DELETE n`);
  }
  for (const c of data.companies) {
    await db.execute('INSERT (:Company {name: $n})', { params: { n: c } });
  }
  for (const pr of data.projects) {
    await db.execute('INSERT (:Project {name: $n})', { params: { n: pr } });
  }
  for (const s of data.skills) {
    await db.execute('INSERT (:Skill {name: $n})', { params: { n: s } });
  }
  for (const p of data.people) {
    // people carry a photo BLOB
    await db.execute(
      'INSERT (:Person {name: $name, title: $title, city: $city, photo: $photo})',
      { params: { name: p.name, title: p.title, city: p.city, photo: face(p.face) } }
    );
  }

  let edges = 0;
  const link = async (aLbl, a, rel, bLbl, b) => {
    await db.execute(
      `MATCH (a:${aLbl} {name: $a}), (b:${bLbl} {name: $b}) INSERT (a)-[:${rel}]->(b)`,
      { params: { a, b } }
    );
    edges += 1;
  };

  for (const p of data.people) {
    await link('Person', p.name, 'WORKS_AT', 'Company', p.company);
    for (const s of p.skills) await link('Person', p.name, 'HAS_SKILL', 'Skill', s);
    for (const pr of p.projects) await link('Person', p.name, 'CONTRIBUTES_TO', 'Project', pr);
    for (const k of p.knows) await link('Person', p.name, 'KNOWS', 'Person', k);
  }
  for (const [mgr, rep] of data.manages) {
    await link('Person', mgr, 'MANAGES', 'Person', rep);
  }

  console.log(
    `  ${data.people.length} people · ${data.companies.length} companies · ` +
      `${data.projects.length} projects · ${data.skills.length} skills · ${edges} relationships`
  );
  console.log('Done. Try:  MATCH (n:Person)-[e]->(m) RETURN n, e, m LIMIT 100');
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
