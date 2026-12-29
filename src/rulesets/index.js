import { createHash } from 'node:crypto';
import nb2026 from './ca-nb-2026-07.js';
import nb2027 from './ca-nb-2027-01.js';
import { PayrollError } from '../money.js';

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

/** JSON with sorted keys, so the same rules always give the same hash. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const hashRuleset = (ruleset) => createHash('sha256').update(canonicalJson(ruleset)).digest('hex');

export function assertNoOverlap(rulesets) {
  const sorted = [...rulesets].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  for (let i = 1; i < sorted.length; i++) {
    const [previous, next] = [sorted[i - 1], sorted[i]];
    if (previous.jurisdiction === next.jurisdiction && next.effectiveFrom <= previous.effectiveTo) {
      throw new PayrollError('ruleset_overlap', `${previous.id} and ${next.id} are both in force on ${next.effectiveFrom}`);
    }
  }
}

export const RULESETS = deepFreeze([nb2026, nb2027]);
assertNoOverlap(RULESETS);

/** The pay date alone picks the rules: not the period worked, and not today's date. */
export function rulesetForPayDate(payDate, jurisdiction = 'CA-NB') {
  if (!isDate(payDate)) throw new PayrollError('invalid_date', `payDate must be a real YYYY-MM-DD date, got ${payDate}`);
  const found = RULESETS.find((r) => r.jurisdiction === jurisdiction && r.effectiveFrom <= payDate && payDate <= r.effectiveTo);
  if (!found) throw new PayrollError('no_ruleset', `No ${jurisdiction} rules cover pay date ${payDate}`);
  return found;
}

export const rulesetById = (id) => RULESETS.find((r) => r.id === id);

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
