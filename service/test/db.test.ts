// Needs two Postgres connection strings to an empty database:
//   TEST_OWNER_URL  the owner role (runs migrations)
//   TEST_APP_URL    a login role that is a member of registry_app
// scripts/test-db.sh starts a throwaway cluster and sets both. Skipped when absent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect, migrate, type Db } from '../src/db.ts';
import { createCharter } from '../src/charters.ts';
import { createOrganization } from '../src/organizations.ts';
import { isRegistryId } from '../src/ids.ts';

const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const skip = !ownerUrl || !appUrl ? 'TEST_OWNER_URL and TEST_APP_URL not set' : false;

const exampleText = readFileSync(new URL('./estimate-intake.charter.json', import.meta.url), 'utf8');
// The worked example is active; most tests save it as a draft under a fresh owner id.
function draft(id: string): string {
  const doc = JSON.parse(exampleText);
  doc.id = id;
  doc.state = 'draft';
  doc.activation = null;
  return JSON.stringify(doc, null, 2);
}
const BASE = 'https://charters.almma.ai';

let owner: Db;
let app: Db;
let orgId: string;

before(async () => {
  if (skip) return;
  owner = connect(ownerUrl!);
  app = connect(appUrl!);
  const applied = await migrate(owner);
  assert.ok(applied.includes('001_init.sql') || applied.length === 0);
  orgId = await createOrganization(app, 'Movers Example');
});

after(async () => {
  await owner?.end();
  await app?.end();
});

test('migrations are idempotent', { skip }, async () => {
  assert.deepEqual(await migrate(owner), []);
});

test('create stores version 1 and returns a registry ID and verify link', { skip }, async () => {
  const text = draft('chr_estimate_intake');
  const r = await createCharter(app, text, { orgId, actor: 'user:test', baseUrl: BASE });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  assert.ok(isRegistryId('chr', r.id));
  assert.equal(r.verifyUrl, `${BASE}/c/${r.id}`);
  const v = (await app.query('SELECT * FROM charter_versions WHERE charter_id = $1', [r.id])).rows[0];
  assert.equal(v.document_text, text, 'stored byte for byte');
  assert.equal(v.state, 'draft');
  assert.deepEqual(v.binding, JSON.parse(exampleText).binding, 'binding stored exactly as supplied');
  const events = (await app.query('SELECT type FROM charter_events WHERE charter_id = $1', [r.id])).rows;
  assert.deepEqual(events.map((e) => e.type), ['created']);
});

test('the same owner id twice in one organization is refused with a clear message', { skip }, async () => {
  const text = draft('chr_duplicate_check');
  assert.equal((await createCharter(app, text, { orgId, actor: 'user:test', baseUrl: BASE })).ok, true);
  const again = await createCharter(app, text, { orgId, actor: 'user:test', baseUrl: BASE });
  assert.equal(again.ok, false);
  if (!again.ok) assert.match(again.problems[0].message, /already has a charter/);
});

test('an "active" charter needs the owner\'s confirmation', { skip }, async () => {
  // The worked example is active, approved by its approval authority.
  const text = exampleText.replace('"chr_estimate_intake"', '"chr_active_check"');
  const refused = await createCharter(app, text, { orgId, actor: 'user:test', baseUrl: BASE });
  assert.equal(refused.ok, false);
  const saved = await createCharter(app, text, { orgId, actor: 'user:test', baseUrl: BASE, ownerConfirmedActive: true });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  if (!saved.ok) return;
  const events = (await app.query('SELECT type FROM charter_events WHERE charter_id = $1 ORDER BY id', [saved.id])).rows;
  assert.deepEqual(events.map((e) => e.type), ['created', 'activated']);
});

test('history cannot be changed: UPDATE, DELETE and TRUNCATE are refused for the service', { skip }, async () => {
  const r = await createCharter(app, draft('chr_history_check'), { orgId, actor: 'user:test', baseUrl: BASE });
  assert.equal(r.ok, true, JSON.stringify(r));
  if (!r.ok) return;
  for (const sql of [
    `UPDATE charter_versions SET state = 'active' WHERE charter_id = '${r.id}'`,
    `DELETE FROM charter_events WHERE charter_id = '${r.id}'`,
    `DELETE FROM charters WHERE id = '${r.id}'`,
    'TRUNCATE charter_events',
  ]) {
    await assert.rejects(app.query(sql), /permission denied|append-only/, sql);
  }
});

test('history cannot be changed even by the owner role', { skip }, async () => {
  const r = await createCharter(app, draft('chr_owner_check'), { orgId, actor: 'user:test', baseUrl: BASE });
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const sql of [
    "UPDATE charter_versions SET state = 'retired'",
    'DELETE FROM charter_versions',
    'DELETE FROM charter_events',
    'TRUNCATE binding_checks',
  ]) {
    await assert.rejects(owner.query(sql), /append-only/, sql);
  }
});

test('a charter with problems is not stored', { skip }, async () => {
  const before = (await app.query('SELECT count(*)::int AS n FROM charters')).rows[0].n;
  const r = await createCharter(app, '{"spec":"delegation-charter/0.1.3"}', { orgId, actor: 'user:test', baseUrl: BASE });
  assert.equal(r.ok, false);
  const afterN = (await app.query('SELECT count(*)::int AS n FROM charters')).rows[0].n;
  assert.equal(afterN, before);
});
