#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { calculatePay } from './calculate.js';
import { PayrollLedger } from './ledger.js';
import { PayrollError, formatCents } from './money.js';
import { rulesetForPayDate } from './rulesets/index.js';

const USAGE = `Demo only. Not for real payroll.

  node src/cli.js demo
  node src/cli.js stub --gross 1300 [--rrsp 80] [--frequency WEEKLY] [--date 2027-01-08]`;

function toCents(text, name) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text ?? '');
  if (!match) throw new PayrollError('invalid_amount', `--${name} must look like 1300 or 1300.50`);
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function table(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => (i ? String(c).padStart(widths[i]) : String(c).padEnd(widths[i]))).join('  ');
  return [line(headers), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

function stub(values) {
  const rules = rulesetForPayDate(values.date);
  const r = calculatePay({ frequency: values.frequency, grossCents: toCents(values.gross, 'gross'), pretaxDeductionsCents: toCents(values.rrsp, 'rrsp') }, rules);
  console.log(`Pay date ${values.date}, rules ${rules.id} (${rules.source})\n`);
  console.log(table(['', 'Amount'], [
    ['Gross pay', r.grossCents], ['RRSP', -r.pretaxDeductionsCents], ['CPP', -r.cppCents], ['CPP2', -r.cpp2Cents], ['EI', -r.eiCents],
    ['Federal tax', -r.federalTaxCents], ['New Brunswick tax', -r.provincialTaxCents], ['Net pay', r.netCents],
  ].map(([name, cents]) => [name, formatCents(cents)])));
}

function demo() {
  let minute = 0;
  const ledger = new PayrollLedger(':memory:', { now: () => new Date(Date.UTC(2027, 0, 6, 9, minute++)).toISOString() });
  const staff = [['Ana Sample', 1_920_00], ['Ben Example', 3_100_00], ['Cy Placeholder', 5_400_00]]
    .map(([name, grossCents]) => ({ employeeId: ledger.addEmployee({ name }), grossCents }));

  const id = ledger.createRun({ frequency: 'BIWEEKLY', periodStart: '2026-12-21', periodEnd: '2027-01-03', payDate: '2027-01-08', actor: 'clerk' });
  ledger.calculate(id, staff, 'clerk');
  const run = ledger.getRun(id);
  console.log(`Pay run ${id}, pay date ${run.pay_date}, rules ${run.ruleset_id}, hash ${run.ruleset_hash.slice(0, 12)}\n`);
  console.log(table(['Employee', 'Gross', 'CPP', 'EI', 'Federal', 'NB', 'Net'], ledger.getLines(id)
    .map((l) => [l.name, ...[l.gross, l.cpp, l.ei, l.federal_tax, l.provincial_tax, l.net].map(formatCents)])));

  ledger.review(id, 'reviewer');
  ledger.approve(id, 'owner');
  ledger.lock(id, 'owner');
  console.log('\nHistory');
  for (const e of ledger.getEvents(id)) console.log(`  ${e.at.slice(11, 16)}  ${e.to_state.padEnd(10)}  ${e.actor}`);

  console.log('\nTry to change a locked run');
  try {
    ledger.db.prepare('UPDATE pay_run_lines SET net = net + 10000 WHERE run_id = ?').run(id);
  } catch (error) {
    console.log(`  refused by the database: ${error.message}`);
  }

  console.log('\nReplay from stored inputs');
  console.log(`  ${ledger.replay(id).status}: every amount recalculated to the same cent`);

  const reversal = ledger.createReversal(id, 'clerk', 'wrong hours for Ben');
  ledger.review(reversal, 'reviewer');
  ledger.approve(reversal, 'owner');
  ledger.lock(reversal, 'owner');
  const [first] = staff;
  console.log(`\nReversed by run ${reversal}. Ana's year-to-date gross is now ${formatCents(ledger.ytd(first.employeeId, '2027').pensionableCents)}`);
  ledger.close();
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      gross: { type: 'string' }, rrsp: { type: 'string', default: '0' },
      frequency: { type: 'string', default: 'WEEKLY' }, date: { type: 'string', default: '2027-01-08' },
    },
  });
  if (positionals[0] === 'demo') demo();
  else if (positionals[0] === 'stub') stub(values);
  else console.log(USAGE);
} catch (error) {
  if (!(error instanceof PayrollError) && !String(error.code).startsWith('ERR_PARSE_ARGS')) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
