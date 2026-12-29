// Source: CRA T4127, Payroll Deductions Formulas, 123rd edition, effective July 1, 2026.
// Amounts in cents, rates in basis points (1/100 of a percent).
export default {
  id: 'ca-nb-2026-07',
  jurisdiction: 'CA-NB',
  effectiveFrom: '2026-07-01',
  effectiveTo: '2026-12-31',
  source: 'CRA T4127(E), 123rd edition, effective 2026-07-01',
  cpp: {
    ympe: 74_600_00, yampe: 85_000_00, basicExemption: 3_500_00,
    rateBp: 595, baseRateBp: 495, max: 4_230_45, baseMax: 3_519_45,
    secondRateBp: 400, secondMax: 416_00,
  },
  ei: { maxInsurable: 68_900_00, rateBp: 163, max: 1_123_07, employerFactorBp: 14_000 },
  federal: {
    lowestRateBp: 1400,
    brackets: [
      { over: 0, rateBp: 1400, constant: 0 },
      { over: 58_523_00, rateBp: 2050, constant: 3_804_00 },
      { over: 117_045_00, rateBp: 2600, constant: 10_241_00 },
      { over: 181_440_00, rateBp: 2900, constant: 15_685_00 },
      { over: 258_482_00, rateBp: 3300, constant: 26_024_00 },
    ],
    // The basic personal amount shrinks for high incomes, between these two points.
    basicPersonalAmount: { max: 16_452_00, min: 14_829_00, from: 181_440_00, to: 258_482_00 },
    employmentAmount: 1_501_00,
  },
  provincial: {
    lowestRateBp: 940,
    brackets: [
      { over: 0, rateBp: 940, constant: 0 },
      { over: 52_333_00, rateBp: 1400, constant: 2_407_00 },
      { over: 104_666_00, rateBp: 1600, constant: 4_501_00 },
      { over: 193_861_00, rateBp: 1950, constant: 11_286_00 },
    ],
    basicPersonalAmount: 13_664_00,
  },
};
