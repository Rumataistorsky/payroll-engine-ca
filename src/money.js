// All money is integer cents. Rates are integer fractions, never floats:
// 5.95% is 595/10000. That keeps every result reproducible to the cent.

export class PayrollError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'PayrollError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function assertCents(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new PayrollError('invalid_amount', `${field} must be a non-negative integer number of cents`, { field, value });
  }
  return value;
}

/** a * num / den, rounded half up to a whole cent. Exact: goes through BigInt. */
export function mulDiv(a, num, den) {
  const n = BigInt(a) * BigInt(num);
  const d = BigInt(den);
  if (n < 0n) return -mulDiv(-a, num, den);
  return Number((2n * n + d) / (2n * d));
}

export const floorDiv = (a, den) => Math.floor(a / den);
export const atLeastZero = (n) => (n > 0 ? n : 0);

export function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${whole}.${String(abs % 100).padStart(2, '0')}`;
}
