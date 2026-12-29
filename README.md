# payroll-engine-ca

A payroll calculation engine for Canada (federal and New Brunswick) and a pay-run ledger that cannot be rewritten after people have been paid.

> **Demo. Do not use it to pay anyone.** It has not been compared with CRA's online calculator (PDOC), and it leaves out a lot that real payroll needs. See [Limits](#limits).

![Output of the demo: three invented employees, the run history, a refused edit and a matching replay](docs/demo.png)

## What it shows

- **Correct to the cent, and repeatable.** Money is integer cents and rates are integer fractions, so no floating-point number touches an amount. The calculation has no clock and no I/O.
- **Tax rules are versioned data.** Each ruleset has the CRA edition it came from, its dates and a SHA-256 hash. The pay date alone picks the rules. A pay run pins its ruleset, so next year's rates cannot change last year's cheque.
- **The database protects itself.** SQLite triggers, not only application code, refuse to edit a calculated run, skip a step, or change the history.
- **Mistakes are corrected, not hidden.** A locked run can only be reversed by its exact opposite and followed by a new run.
- **Year-to-date cannot drift.** It is the sum of what was locked, and it moves in the same transaction as the lock. A run calculated from old totals is refused.
- **Replay for auditors.** Any run can be recalculated from its stored inputs and compared amount by amount. This catches a changed figure even if someone removed the triggers.

## Run it

You need Node.js 22.13 or later. There is nothing to install.

```sh
npm test
npm run -s demo
npm run -s stub -- --gross 1300 --rrsp 80 --date 2026-07-03
```

## How a pay run moves

```
DRAFT -> CALCULATED -> REVIEWED -> APPROVED -> LOCKED -> PAID
  ^          |             |           |          |
  +----------+-------------+-----------+          +-> reversal run
             reopen
```

Every step records who took it and when. `LOCKED` is the point of no return.

## Use it as a library

```js
import { calculatePay, rulesetForPayDate } from './src/index.js';

const rules = rulesetForPayDate('2027-01-08');
const pay = calculatePay({ frequency: 'BIWEEKLY', grossCents: 310000 }, rules);
// pay.cppCents, pay.eiCents, pay.federalTaxCents, pay.provincialTaxCents, pay.netCents
```

## What it covers

| | |
|---|---|
| Rules | CRA T4127, 123rd edition (from 2026-07-01) and 124th edition (from 2027-01-01) |
| Deductions | CPP, CPP2, EI, federal tax, New Brunswick tax, extra tax asked for by the employee, RRSP |
| Pay periods | Weekly (52 or 53), biweekly (26 or 27), semi-monthly, monthly |

## How it was checked

The tests use the worked examples in CRA's guide T4032-NB for 2026:

- $1,300 a week with an RRSP contribution: CPP, EI and taxable income match exactly, annual taxes within 2 cents, and tax per week within 1 cent.
- $1,600 a week after the CPP and EI maximums: annual taxes match exactly, and tax per week within 1 cent.
- $1,024 a week from the printed tables: the published figures fall inside the range that this engine gives for that row.

Other tests run a full year to check that CPP, CPP2 and EI stop exactly at their maximums, that more pay never means less take-home pay, and that every cent of gross is accounted for.

## Limits

- Not compared with PDOC, and there is no official test data for 2027 in the tests.
- Salary and wages only. No bonuses, commissions, vacation pay, taxable benefits, CPP exemptions or part-year CPP.
- New Brunswick only. No Quebec rules.
- For an income exactly on a tax threshold, this engine uses the lower bracket. That is an assumption. The other choice changes the tax by about a dollar a year at most.
- No slips (T4, ROE) and no remittance.
- `node:sqlite` is still marked experimental in Node.js 22.

## License

MIT. See [LICENSE](LICENSE).
