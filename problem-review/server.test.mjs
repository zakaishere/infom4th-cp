import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanVoterName, voterKey, validatePicks, findCollection } from './server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(fs.readFileSync(path.join(here, 'catalog.json'), 'utf8'));

test('voter names are trimmed, collapsed and case-insensitive as keys', () => {
  assert.equal(cleanVoterName('  Elham   Ali '), 'Elham Ali');
  assert.equal(voterKey('  Elham   Ali '), 'elham ali');
  assert.equal(cleanVoterName('   '), '');
  assert.equal(cleanVoterName('x'.repeat(61)), '');
});

test('validatePicks enforces collection membership and pick limits', () => {
  const collection = {
    maxPicks: 3,
    maxBonusPicks: 1,
    problems: [
      { slug: 'a', bonus: false },
      { slug: 'b', bonus: false },
      { slug: 'c', bonus: false },
      { slug: 'z', bonus: true }
    ]
  };
  assert.deepEqual(validatePicks(collection, ['a', 'b']), { ok: true, picks: ['a', 'b'] });
  assert.deepEqual(validatePicks(collection, ['a', 'a']), { ok: true, picks: ['a'] });
  assert.equal(validatePicks(collection, ['a', 'missing']).ok, false);
  assert.equal(validatePicks(collection, ['a', 'b', 'c', 'z']).ok, false);
  assert.equal(validatePicks(collection, ['z', 'a', 'b']).ok, true);
  assert.equal(validatePicks(null, ['a']).ok, false);
});

test('catalog has only review-safe statement fields and valid collections', () => {
  assert.ok(catalog.collections.length >= 1);
  const forbidden = new Set(['tests', 'solutions', 'referenceFile', 'referenceLanguage', 'checker', 'languages']);
  for (const collection of catalog.collections) {
    assert.ok(collection.problems.length >= 4 && collection.problems.length <= 15, collection.id);
    const bonus = collection.problems.filter(problem => problem.bonus).length;
    assert.ok(bonus >= 0 && bonus <= 2, `${collection.id} bonus=${bonus}`);
    assert.equal(bonus, collection.bonusCount);
    assert.ok(collection.maxPicks <= collection.problems.length);
    for (const problem of collection.problems) {
      assert.ok(problem.slug && problem.title && problem.statement, problem.slug);
      assert.ok(['Short', 'Medium', 'Long'].includes(problem.readingLength), `${problem.slug}.readingLength`);
      assert.ok(Array.isArray(problem.topics), `${problem.slug}.topics`);
      for (const key of forbidden) assert.equal(Object.hasOwn(problem, key), false, `${problem.slug}.${key}`);
    }
  }
});

test('catalog collection IDs are unique', () => {
  const ids = catalog.collections.map(collection => collection.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('catalog lookup finds a generated collection', () => {
  const first = catalog.collections[0];
  assert.equal(findCollection(first.id)?.title, first.title);
  assert.equal(findCollection('does-not-exist'), null);
});
