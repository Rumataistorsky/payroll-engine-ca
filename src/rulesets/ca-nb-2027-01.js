// Source: CRA T4127, Payroll Deductions Formulas, 124th edition, effective January 1, 2027.
// Amounts in cents, rates in basis points (1/100 of a percent).
export default {
  id: 'ca-nb-2027-01',
  jurisdiction: 'CA-NB',
  effectiveFrom: '2027-01-01',
  effectiveTo: '2027-12-31',
  source: 'CRA T4127(E), 124th edition, effective 2027-01-01',
  cpp: {
    ympe: 76_700_00, yampe: 87_400_00, basicExemption: 3_500_00,
    rateBp: 575, baseRateBp: 475, max: 4_209_00, baseMax: 3_477_00,
    secondRateBp: 400, secondMax: 428_00,
  },
  ei: { maxInsurable: 70_800_00, rateBp: 164, max: 1_161_12, employerFactorBp: 14_000 },
  federal: {
    lowestRateBp: 1400,
    brackets: [
      { over: 0, rateBp: 1400, constant: 0 },
      { over: 60_044_00, rateBp: 2050, constant: 3_903_00 },
      { over: 120_088_00, rateBp: 2600, constant: 10_508_00 },
      { over: 186_157_00, rateBp: 2900, constant: 16_092_00 },
      { over: 265_203_00, rateBp: 3300, constant: 26_701_00 },
    ],
    basicPersonalAmount: { max: 16_879_00, min: 15_214_00, from: 186_157_00, to: 265_203_00 },
    employmentAmount: 1_540_00,
  },
  provincial: {
    lowestRateBp: 940,
    brackets: [
      { over: 0, rateBp: 940, constant: 0 },
      { over: 53_693_00, rateBp: 1400, constant: 2_470_00 },
      { over: 107_388_00, rateBp: 1600, constant: 4_618_00 },
      { over: 198_902_00, rateBp: 1950, constant: 11_579_00 },
    ],
    basicPersonalAmount: 14_019_00,
  },
};
