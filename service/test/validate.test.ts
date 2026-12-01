import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateCharter } from '../src/validate.ts';
import { findSecrets } from '../src/secrets.ts';

const exampleText = readFileSync(new URL('./estimate-intake.charter.json', import.meta.url), 'utf8');
const example = () => JSON.parse(exampleText);

test('the spec worked example (v0.1.3) is valid', () => {
  const r = validateCharter(exampleText);
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.equal(r.spec, 'delegation-charter/0.1.3');
});

test('a missing required field is named in plain language', () => {
  const doc = example();
  delete doc.owner;
  const r = validateCharter(doc);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.path === 'owner' && p.message === '"owner" is required and missing.'), JSON.stringify(r.problems));
});

test('a wrong enum value lists the allowed values', () => {
  const doc = example();
  doc.state = 'live';
  const r = validateCharter(doc);
  assert.ok(r.problems.some((p) => p.path === 'state' && p.message.startsWith('Must be one of: "draft"')), JSON.stringify(r.problems));
});

test('an empty never-do list is refused', () => {
  const doc = example();
  doc.scope.never_do = [];
  const r = validateCharter(doc);
  assert.ok(r.problems.some((p) => p.path === 'scope.never_do'), JSON.stringify(r.problems));
});

test('invalid JSON and unsupported versions are explained, not thrown', () => {
  assert.match(validateCharter('{not json').problems[0].message, /not valid JSON/);
  const doc = example();
  doc.spec = 'delegation-charter/9.9';
  assert.match(validateCharter(doc).problems[0].message, /not a version this registry accepts/);
});

test('a pasted API key stops the save and is never echoed back', () => {
  const doc = example();
  const fake = 'sk-proj-' + 'A'.repeat(40);
  doc.description = `Uses key ${fake}`;
  const r = validateCharter(doc);
  assert.equal(r.ok, false);
  const p = r.problems.find((x) => x.path === 'description');
  assert.ok(p, JSON.stringify(r.problems));
  assert.match(p.message, /OpenAI API key/);
  assert.ok(!JSON.stringify(r).includes(fake));
});

test('credential-named fields are flagged, other fields are not', () => {
  assert.deepEqual(findSecrets({ settings: { api_key: 'x1' } }), [{ path: 'settings.api_key', kind: 'a field named "api_key"' }]);
  assert.deepEqual(findSecrets({ settings: { api_key: '' }, purpose: 'Answers password-reset questions' }), []);
  assert.equal(findSecrets({ url: 'postgres://app:hunter2@db:5432/x' })[0].kind, 'connection string with a password');
});

test('the v0.1.2 example shape is still accepted', () => {
  const doc = example();
  doc.spec = 'delegation-charter/0.1.2';
  delete doc.binding;
  const r = validateCharter(doc);
  assert.deepEqual(r.problems, []);
});
