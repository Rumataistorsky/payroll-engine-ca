import test from 'node:test';
import assert from 'node:assert/strict';
import { RULESETS, assertNoOverlap, canonicalJson, hashRuleset, rulesetForPayDate } from '../src/rulesets/index.js';

// If a published rule changes, this fails on purpose: add a new ruleset instead of editing an old one.
const PINNED = {
  'ca-nb-2026-07': '4a764b1b3509eceddcdfe17fa19e3b969f3701ea03c49b7a8c49519c00c036d9',
  'ca-nb-2027-01': '497411e335d06b51a5c3aa34827eba4e181a3bdb71ac221051da890d83cc3f2a',
};

test('published rulesets have not been edited', () => {
  assert.deepEqual(Object.fromEntries(RULESETS.map((r) => [r.id, hashRuleset(r)])), PINNED);
});

test('the pay date picks the rules, right up to midnight on December 31', () => {
  assert.equal(rulesetForPayDate('2026-12-31').id, 'ca-nb-2026-07');
  assert.equal(rulesetForPayDate('2027-01-01').id, 'ca-nb-2027-01');
});

test('a date with no rules, or an impossible date, is an error', () => {
  assert.throws(() => rulesetForPayDate('2026-06-30'), { code: 'no_ruleset' });
  assert.throws(() => rulesetForPayDate('2028-01-01'), { code: 'no_ruleset' });
  assert.throws(() => rulesetForPayDate('2027-02-30'), { code: 'invalid_date' });
});

test('rules cannot be changed while the program runs', () => {
  assert.throws(() => { RULESETS[0].cpp.rateBp = 1; }, TypeError);
  assert.throws(() => { RULESETS[0].federal.brackets.push({}); }, TypeError);
});

test('two rulesets may not cover the same day', () => {
  const [a] = RULESETS;
  assert.throws(() => assertNoOverlap([a, { ...a, id: 'copy', effectiveFrom: a.effectiveTo }]), { code: 'ruleset_overlap' });
});

test('the hash ignores key order', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }));
});

test('bracket constants join the brackets without a gap', () => {
  for (const { id, federal, provincial } of RULESETS) {
    for (const { brackets } of [federal, provincial]) {
      for (let i = 1; i < brackets.length; i++) {
        const { over, rateBp, constant } = brackets[i];
        const below = brackets[i - 1];
        const gap = (over * (rateBp - below.rateBp)) / 10_000 - (constant - below.constant);
        assert.ok(Math.abs(gap) <= 1_00, `${id}: gap of ${gap} cents at ${over}`); // CRA rounds constants to a dollar
      }
    }
  }
});
