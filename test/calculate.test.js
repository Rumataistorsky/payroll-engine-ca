import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePay } from '../src/calculate.js';
import { rulesetForPayDate } from '../src/rulesets/index.js';

const y2026 = rulesetForPayDate('2026-07-03');
const y2027 = rulesetForPayDate('2027-01-08');
const weekly = (grossCents, more = {}) => ({ frequency: 'WEEKLY', grossCents, ...more });
const near = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

// Expected figures below are published by the CRA in guide T4032-NB, 2026.
test('CRA guide example 1: $1,300 a week with an $80 RRSP contribution', () => {
  const r = calculatePay(weekly(1_300_00, { pretaxDeductionsCents: 80_00 }), y2026);
  assert.equal(r.cppCents, 73_35);
  assert.equal(r.eiCents, 21_19);
  assert.equal(r.trace.enhancedCppCents, 12_33);
  assert.equal(r.trace.annualIncomeCents, 62_798_84);
  near(r.trace.annualFederalTaxCents, 5_957_85, 2); // the guide rounds base CPP per week, the formula does not
  near(r.trace.annualProvincialTaxCents, 4_698_58, 2);
  near(r.federalTaxCents + r.provincialTaxCents, 204_93, 1); // two taxes rounded separately
});

test('CRA guide example 2: $1,600 a week, CPP and EI maximums already reached', () => {
  const ytd = { pensionableCents: 75_000_00, insurableCents: 68_900_00, cppCents: 4_230_45, cpp2Cents: 16_00, eiCents: 1_123_07 };
  const r = calculatePay(weekly(1_600_00, { ytd }), y2026);
  assert.equal(r.cppCents, 0);
  assert.equal(r.cpp2Cents, 64_00);
  assert.equal(r.eiCents, 0);
  assert.equal(r.trace.annualIncomeCents, 79_872_00);
  assert.equal(r.trace.annualFederalTaxCents, 9_406_39);
  assert.equal(r.trace.annualProvincialTaxCents, 7_054_27);
  near(r.federalTaxCents + r.provincialTaxCents, 316_55, 1);
});

test('CRA guide table example: $1,024 a week, claim code 1', () => {
  // The guide reads $84.45 and $64.60 from printed tables, where one figure covers a whole pay
  // range ($1,018 to $1,026). So the check is that both fall between our two ends of that range.
  const low = calculatePay(weekly(1_018_00), y2026);
  const high = calculatePay(weekly(1_026_00), y2026);
  assert.ok(low.federalTaxCents <= 84_45 && 84_45 <= high.federalTaxCents);
  assert.ok(low.provincialTaxCents <= 64_60 && 64_60 <= high.provincialTaxCents);
});

test('the per-period CPP exemption is truncated, not rounded', () => {
  assert.equal(calculatePay(weekly(500_00), y2026).trace.exemptionCents, 67_30);
  assert.equal(calculatePay({ frequency: 'BIWEEKLY', grossCents: 900_00 }, y2026).trace.exemptionCents, 134_61);
});

test('pay below the exemption has no CPP but still has EI', () => {
  const r = calculatePay(weekly(60_00), y2026);
  assert.equal(r.cppCents, 0);
  assert.equal(r.eiCents, 98);
  assert.equal(r.federalTaxCents + r.provincialTaxCents, 0);
});

for (const [name, rules] of [['2026', y2026], ['2027', y2027]]) {
  test(`${name}: a full year at a high salary lands exactly on every annual maximum`, () => {
    let ytd = {};
    let previous = null;
    for (let i = 0; i < 26; i++) {
      const r = calculatePay({ frequency: 'BIWEEKLY', grossCents: 5_000_00, ytd }, rules);
      ytd = r.ytdAfter;
      previous = r;
    }
    assert.equal(ytd.cppCents, rules.cpp.max);
    assert.equal(ytd.cpp2Cents, rules.cpp.secondMax);
    assert.equal(ytd.eiCents, rules.ei.max);
    assert.equal(ytd.insurableCents, rules.ei.maxInsurable);
    assert.equal(previous.cppCents + previous.cpp2Cents + previous.eiCents, 0);
  });

  test(`${name}: more pay never means less take-home pay`, () => {
    let last = -1;
    for (let gross = 0; gross <= 12_000_00; gross += 7_31) {
      const { netCents } = calculatePay(weekly(gross), rules);
      assert.ok(netCents >= last, `net fell at gross ${gross}`);
      last = netCents;
    }
  });

  test(`${name}: every cent of gross is accounted for`, () => {
    for (let gross = 0; gross <= 9_000_00; gross += 113_57) {
      const r = calculatePay(weekly(gross, { additionalTaxCents: gross > 200_00 ? 10_00 : 0 }), rules);
      const out = r.cppCents + r.cpp2Cents + r.eiCents + r.federalTaxCents + r.provincialTaxCents + r.additionalTaxCents + r.netCents;
      assert.equal(out, r.grossCents);
    }
  });

  test(`${name}: tax does not jump at a bracket edge`, () => {
    for (const { over } of rules.federal.brackets.slice(1)) {
      const edge = Math.floor(over / 52);
      const below = calculatePay(weekly(edge - 100), rules);
      const above = calculatePay(weekly(edge + 100), rules);
      assert.ok(above.federalTaxCents - below.federalTaxCents < 100);
    }
  });
}

test('CPP2 starts part-way through the pay that crosses the first ceiling', () => {
  const ytd = { pensionableCents: 74_000_00, insurableCents: 68_900_00, cppCents: 4_200_00, cpp2Cents: 0, eiCents: 1_123_07 };
  const r = calculatePay(weekly(1_600_00, { ytd }), y2026);
  assert.equal(r.cppCents, 30_45); // only what is left under the maximum
  assert.equal(r.cpp2Cents, 40_00); // 4% of the $1,000 above $74,600
});

test('the federal basic amount shrinks for high incomes and then stops', () => {
  const claim = (gross) => calculatePay({ frequency: 'MONTHLY', grossCents: gross }, y2027).trace.federalClaimCents;
  assert.equal(claim(10_000_00), 16_879_00);
  assert.ok(claim(18_000_00) < 16_879_00 && claim(18_000_00) > 15_214_00);
  assert.equal(claim(30_000_00), 15_214_00);
});

test('a TD1 claim lowers tax and additional tax raises it', () => {
  const base = calculatePay(weekly(1_300_00), y2026);
  const claimed = calculatePay(weekly(1_300_00, { federalClaimCents: 25_000_00 }), y2026);
  const extra = calculatePay(weekly(1_300_00, { additionalTaxCents: 25_00 }), y2026);
  assert.ok(claimed.federalTaxCents < base.federalTaxCents);
  assert.equal(claimed.provincialTaxCents, base.provincialTaxCents);
  assert.equal(extra.netCents, base.netCents - 25_00);
});

test('the employer pays CPP one for one and EI at 1.4 times', () => {
  const r = calculatePay(weekly(1_300_00), y2026);
  assert.equal(r.employer.cppCents, r.cppCents);
  assert.equal(r.employer.eiCents, 29_67);
});

test('bad input is refused, never guessed at', () => {
  const code = (fn) => { try { fn(); } catch (e) { return e.code; } };
  assert.equal(code(() => calculatePay(weekly(1300.5), y2026)), 'invalid_amount');
  assert.equal(code(() => calculatePay(weekly(-1), y2026)), 'invalid_amount');
  assert.equal(code(() => calculatePay(weekly('130000'), y2026)), 'invalid_amount');
  assert.equal(code(() => calculatePay({ frequency: 'DAILY', grossCents: 1 }, y2026)), 'unsupported_pay_frequency');
  assert.equal(code(() => calculatePay(weekly(1, { payPeriods: 26 }), y2026)), 'invalid_pay_periods_per_year');
  assert.equal(code(() => calculatePay(weekly(100_00, { additionalTaxCents: 200_00 }), y2026)), 'deductions_exceed_gross');
});
