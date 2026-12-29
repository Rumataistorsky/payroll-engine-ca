import { PayrollError, assertCents, atLeastZero, floorDiv, mulDiv } from './money.js';

export const ENGINE_VERSION = '1.0.0';

const PAY_PERIODS = { WEEKLY: [52, 53], BIWEEKLY: [26, 27], SEMIMONTHLY: [24], MONTHLY: [12] };
const BP = 10_000;

/**
 * One employee, one pay period. Pure: no clock, no I/O, no hidden state, so the
 * same input and rules give the same cents today and in ten years.
 *
 * @param {object} input
 * @param {'WEEKLY'|'BIWEEKLY'|'SEMIMONTHLY'|'MONTHLY'} input.frequency
 * @param {number} [input.payPeriods]  52 or 53 for weekly, 26 or 27 for biweekly
 * @param {number} input.grossCents
 * @param {number} [input.pretaxDeductionsCents]  RRSP and similar: lowers income tax, not CPP or EI
 * @param {number} [input.federalClaimCents]      TD1 total; defaults to the basic personal amount
 * @param {number} [input.provincialClaimCents]   TD1NB total; same default
 * @param {number} [input.additionalTaxCents]     extra tax the employee asked for
 * @param {object} [input.ytd]  totals already paid this year, before this pay
 */
export function calculatePay(input, rules) {
  const pay = normalizeInput(input);
  const cpp = calculateCpp(pay, rules);
  const ei = calculateEi(pay, rules);
  const tax = calculateIncomeTax(pay, cpp, ei, rules);
  const deductions = cpp.employee + cpp.second + ei.employee + tax.total + pay.pretaxDeductionsCents;
  if (deductions > pay.grossCents) {
    throw new PayrollError('deductions_exceed_gross', 'Deductions are larger than gross pay', { deductions, gross: pay.grossCents });
  }

  return {
    grossCents: pay.grossCents,
    pretaxDeductionsCents: pay.pretaxDeductionsCents,
    cppCents: cpp.employee,
    cpp2Cents: cpp.second,
    eiCents: ei.employee,
    federalTaxCents: tax.federal,
    provincialTaxCents: tax.provincial,
    additionalTaxCents: pay.additionalTaxCents,
    netCents: pay.grossCents - deductions,
    employer: { cppCents: cpp.employee, cpp2Cents: cpp.second, eiCents: ei.employer },
    ytdAfter: {
      pensionableCents: pay.ytd.pensionableCents + pay.grossCents,
      insurableCents: pay.ytd.insurableCents + ei.insurable,
      cppCents: pay.ytd.cppCents + cpp.employee,
      cpp2Cents: pay.ytd.cpp2Cents + cpp.second,
      eiCents: pay.ytd.eiCents + ei.employee,
    },
    trace: { exemptionCents: cpp.exemption, ...tax.trace },
  };
}

export function normalizeInput(input) {
  const allowed = PAY_PERIODS[input.frequency];
  if (!allowed) throw new PayrollError('unsupported_pay_frequency', `Unsupported pay frequency: ${input.frequency}`);
  const payPeriods = input.payPeriods ?? allowed[0];
  if (!allowed.includes(payPeriods)) {
    throw new PayrollError('invalid_pay_periods_per_year', `${input.frequency} pay cannot have ${payPeriods} periods a year`);
  }
  const ytd = input.ytd ?? {};
  return {
    frequency: input.frequency,
    payPeriods,
    grossCents: assertCents(input.grossCents, 'grossCents'),
    pretaxDeductionsCents: assertCents(input.pretaxDeductionsCents ?? 0, 'pretaxDeductionsCents'),
    federalClaimCents: input.federalClaimCents == null ? null : assertCents(input.federalClaimCents, 'federalClaimCents'),
    provincialClaimCents: input.provincialClaimCents == null ? null : assertCents(input.provincialClaimCents, 'provincialClaimCents'),
    additionalTaxCents: assertCents(input.additionalTaxCents ?? 0, 'additionalTaxCents'),
    ytd: Object.fromEntries(['pensionableCents', 'insurableCents', 'cppCents', 'cpp2Cents', 'eiCents']
      .map((key) => [key, assertCents(ytd[key] ?? 0, `ytd.${key}`)])),
  };
}

function calculateCpp(pay, { cpp }) {
  // CRA truncates the per-period exemption instead of rounding it: $67.30 a week, not $67.31.
  const exemption = floorDiv(cpp.basicExemption, pay.payPeriods);
  const room = atLeastZero(cpp.max - pay.ytd.cppCents);
  const employee = Math.min(mulDiv(atLeastZero(pay.grossCents - exemption), cpp.rateBp, BP), room);

  // CPP2 applies only to earnings between the two yearly ceilings.
  const before = Math.max(pay.ytd.pensionableCents, cpp.ympe);
  const after = Math.min(pay.ytd.pensionableCents + pay.grossCents, cpp.yampe);
  const second = Math.min(mulDiv(atLeastZero(after - before), cpp.secondRateBp, BP), atLeastZero(cpp.secondMax - pay.ytd.cpp2Cents));

  return { exemption, employee, second, maxReached: pay.ytd.cppCents + employee >= cpp.max };
}

function calculateEi(pay, { ei }) {
  const insurable = Math.min(pay.grossCents, atLeastZero(ei.maxInsurable - pay.ytd.insurableCents));
  const employee = Math.min(mulDiv(insurable, ei.rateBp, BP), atLeastZero(ei.max - pay.ytd.eiCents));
  return {
    insurable,
    employee,
    employer: mulDiv(employee, ei.employerFactorBp, BP),
    maxReached: pay.ytd.eiCents + employee >= ei.max,
  };
}

/** T4127 "option 1": project this pay to a year, tax the year, divide it back. */
function calculateIncomeTax(pay, cpp, ei, rules) {
  const P = pay.payPeriods;
  const { rateBp, baseRateBp, baseMax } = rules.cpp;

  // The enhanced part of CPP, and all of CPP2, is deducted from income. The base part earns a credit.
  const enhancedCpp = mulDiv(cpp.employee, rateBp - baseRateBp, rateBp) + cpp.second;
  const annualIncome = P * atLeastZero(pay.grossCents - pay.pretaxDeductionsCents - enhancedCpp);
  const annualBaseCpp = cpp.maxReached ? baseMax : Math.min(mulDiv(P * cpp.employee, baseRateBp, rateBp), baseMax);
  const annualEi = ei.maxReached ? rules.ei.max : Math.min(P * ei.employee, rules.ei.max);

  const { federal: fed, provincial: prov } = rules;
  const federalClaim = pay.federalClaimCents ?? federalBasicAmount(annualIncome, fed.basicPersonalAmount);
  const provincialClaim = pay.provincialClaimCents ?? prov.basicPersonalAmount;
  const employmentAmount = Math.min(P * pay.grossCents, fed.employmentAmount);

  const annualFederal = atLeastZero(bracketTax(annualIncome, fed.brackets)
    - mulDiv(federalClaim + annualBaseCpp + annualEi + employmentAmount, fed.lowestRateBp, BP));
  const annualProvincial = atLeastZero(bracketTax(annualIncome, prov.brackets)
    - mulDiv(provincialClaim + annualBaseCpp + annualEi, prov.lowestRateBp, BP));

  const federal = mulDiv(annualFederal, 1, P);
  const provincial = mulDiv(annualProvincial, 1, P);
  return {
    federal,
    provincial,
    total: federal + provincial + pay.additionalTaxCents,
    trace: { enhancedCppCents: enhancedCpp, annualIncomeCents: annualIncome, annualBaseCppCents: annualBaseCpp, annualEiCents: annualEi, federalClaimCents: federalClaim, provincialClaimCents: provincialClaim, annualFederalTaxCents: annualFederal, annualProvincialTaxCents: annualProvincial },
  };
}

function bracketTax(annualIncome, brackets) {
  const bracket = brackets.findLast((b) => b.over === 0 || annualIncome > b.over);
  return atLeastZero(mulDiv(annualIncome, bracket.rateBp, BP) - bracket.constant);
}

function federalBasicAmount(annualIncome, { max, min, from, to }) {
  if (annualIncome <= from) return max;
  if (annualIncome >= to) return min;
  return max - mulDiv(annualIncome - from, max - min, to - from);
}
