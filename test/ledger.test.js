import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PayrollLedger } from '../src/ledger.js';

const period = { frequency: 'BIWEEKLY', periodStart: '2026-11-02', periodEnd: '2026-11-15', payDate: '2026-11-20' };

function setup() {
  const ledger = new PayrollLedger(':memory:', { now: () => '2026-11-18T12:00:00.000Z' });
  const ana = ledger.addEmployee({ name: 'Ana Sample' });
  const ben = ledger.addEmployee({ name: 'Ben Example', additionalTaxCents: 20_00 });
  return { ledger, ana, ben };
}

function runTo(ledger, state, earnings, options = {}) {
  const id = ledger.createRun({ ...period, ...options, actor: 'clerk' });
  ledger.calculate(id, earnings, 'clerk');
  if (state === 'CALCULATED') return id;
  ledger.review(id, 'reviewer');
  if (state === 'REVIEWED') return id;
  ledger.approve(id, 'owner');
  if (state === 'APPROVED') return id;
  ledger.lock(id, 'owner');
  return id;
}

test('a run goes through every state and records who moved it', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  ledger.markPaid(id, 'bank-file');
  assert.deepEqual(ledger.getEvents(id).map((e) => [e.to_state, e.actor]), [
    ['DRAFT', 'clerk'], ['CALCULATED', 'clerk'], ['REVIEWED', 'reviewer'], ['APPROVED', 'owner'], ['LOCKED', 'owner'], ['PAID', 'bank-file'],
  ]);
});

test('steps cannot be skipped', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'CALCULATED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  assert.throws(() => ledger.lock(id, 'owner'), { code: 'illegal_transition' });
  assert.throws(() => ledger.approve(id, 'owner'), { code: 'illegal_transition' });
  assert.throws(() => ledger.db.prepare("UPDATE pay_runs SET state='PAID' WHERE id=?").run(id), /illegal pay run transition/);
});

test('year-to-date moves on lock and not before', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'APPROVED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  assert.equal(ledger.ytd(ana, '2026').pensionableCents, 0);
  ledger.lock(id, 'owner');
  assert.equal(ledger.ytd(ana, '2026').pensionableCents, 2_500_00);
  assert.equal(ledger.ytd(ana, '2027').pensionableCents, 0);
});

test('a second lock is a conflict and does not count the pay twice', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  assert.throws(() => ledger.lock(id, 'owner'), { code: 'illegal_transition' });
  assert.equal(ledger.ytd(ana, '2026').pensionableCents, 2_500_00);
});

test('two connections to one file: only one of them locks the run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'payroll-'));
  const first = new PayrollLedger(join(dir, 'test.db'));
  const second = new PayrollLedger(join(dir, 'test.db'));
  try {
    const ana = first.addEmployee({ name: 'Ana Sample' });
    const id = runTo(first, 'APPROVED', [{ employeeId: ana, grossCents: 2_500_00 }]);
    second.lock(id, 'owner-2');
    assert.throws(() => first.lock(id, 'owner-1'), { code: 'illegal_transition' });
    assert.equal(first.ytd(ana, '2026').pensionableCents, 2_500_00);
  } finally {
    first.close(); second.close(); rmSync(dir, { recursive: true });
  }
});

test('a run calculated from old year-to-date totals cannot be locked', () => {
  const { ledger, ana } = setup();
  const earnings = [{ employeeId: ana, grossCents: 2_500_00 }];
  const slow = runTo(ledger, 'APPROVED', earnings);
  runTo(ledger, 'LOCKED', earnings);
  assert.throws(() => ledger.lock(slow, 'owner'), { code: 'stale_ytd' });
  assert.equal(ledger.getRun(slow).state, 'APPROVED');
  ledger.reopen(slow, 'clerk');
  ledger.calculate(slow, earnings, 'clerk');
  ledger.review(slow, 'reviewer'); ledger.approve(slow, 'owner'); ledger.lock(slow, 'owner');
  assert.equal(ledger.ytd(ana, '2026').pensionableCents, 5_000_00);
});

test('the database refuses to edit a run once it is calculated', () => {
  const { ledger, ana, ben } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  const attempts = [
    ['UPDATE pay_run_lines SET net = net + 1 WHERE run_id = ?', [id], /only while the run is a draft/],
    ['DELETE FROM pay_run_lines WHERE run_id = ?', [id], /only while the run is a draft/],
    [`INSERT INTO pay_run_lines SELECT run_id, ${ben}, input_json, gross, pretax, cpp, cpp2, ei, federal_tax, provincial_tax, additional_tax, net, employer_cpp, employer_cpp2, employer_ei, insurable FROM pay_run_lines WHERE run_id = ?`, [id], /only while the run is a draft/],
    ["UPDATE pay_runs SET pay_date = '2026-12-31' WHERE id = ?", [id], /header never changes/],
    ["UPDATE pay_runs SET state = 'DRAFT' WHERE id = ?", [id], /illegal pay run transition/],
    ['DELETE FROM pay_runs WHERE id = ?', [id], /never deleted/],
    ['UPDATE ytd_entries SET cpp = 0 WHERE run_id = ?', [id], /append-only/],
    ['DELETE FROM run_events WHERE run_id = ?', [id], /append-only/],
  ];
  for (const [sql, params, message] of attempts) assert.throws(() => ledger.db.prepare(sql).run(...params), message, sql);
});

test('a reversal is the exact opposite and brings year-to-date back', () => {
  const { ledger, ana, ben } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }, { employeeId: ben, grossCents: 3_100_00 }]);
  const reversal = ledger.createReversal(id, 'clerk', 'wrong hours');
  ledger.review(reversal, 'reviewer'); ledger.approve(reversal, 'owner'); ledger.lock(reversal, 'owner');
  for (const employee of [ana, ben]) assert.ok(Object.values(ledger.ytd(employee, '2026')).every((v) => v === 0));
  const [before] = ledger.getLines(id);
  const [after] = ledger.getLines(reversal);
  assert.equal(before.net + after.net, 0);
  assert.equal(ledger.replay(reversal).status, 'matched');
});

test('a run can be reversed once, and a reversal cannot be reopened or reversed', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  const reversal = ledger.createReversal(id, 'clerk');
  assert.throws(() => ledger.createReversal(id, 'clerk'), { code: 'already_reversed' });
  assert.throws(() => ledger.reopen(reversal, 'clerk'), { code: 'illegal_transition' });
  ledger.review(reversal, 'reviewer'); ledger.approve(reversal, 'owner'); ledger.lock(reversal, 'owner');
  assert.throws(() => ledger.createReversal(reversal, 'clerk'), { code: 'not_reversible' });
});

test('a failure part-way through leaves nothing behind', () => {
  const { ledger, ana } = setup();
  const id = ledger.createRun({ ...period, actor: 'clerk' });
  assert.throws(() => ledger.calculate(id, [{ employeeId: ana, grossCents: 2_500_00 }, { employeeId: 999, grossCents: 1 }], 'clerk'), { code: 'employee_not_found' });
  assert.equal(ledger.getLines(id).length, 0);
  assert.equal(ledger.getRun(id).state, 'DRAFT');
});

test('replay gives the same cents, even after the employee changes their TD1', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  ledger.db.prepare('UPDATE employees SET federal_claim = 0 WHERE id = ?').run(ana);
  assert.equal(ledger.replay(id).status, 'matched');
});

test('replay finds a changed amount even if someone removed the protection', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  ledger.db.exec('DROP TRIGGER lines_frozen_update');
  ledger.db.prepare('UPDATE pay_run_lines SET federal_tax = federal_tax - 5000, net = net + 5000 WHERE run_id = ?').run(id);
  const result = ledger.replay(id);
  assert.equal(result.status, 'mismatch');
  assert.deepEqual(result.lines[0].differences.map((d) => [d.amount, d.recalculated - d.stored]), [['federal_tax', 50_00], ['net', -50_00]]);
});

test('replay refuses rules or an engine it does not have, instead of guessing', () => {
  const { ledger, ana } = setup();
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  ledger.db.exec('DROP TRIGGER runs_header_frozen');
  ledger.db.prepare("UPDATE pay_runs SET engine_version = '0.9.0' WHERE id = ?").run(id);
  assert.equal(ledger.replay(id).status, 'engine_version_unavailable');
  ledger.db.prepare("UPDATE pay_runs SET engine_version = '1.0.0', ruleset_hash = 'other' WHERE id = ?").run(id);
  assert.equal(ledger.replay(id).status, 'ruleset_changed');
});

test('a December pay period paid in January uses January rules and a new year-to-date', () => {
  const { ledger, ana } = setup();
  runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }]);
  const id = runTo(ledger, 'LOCKED', [{ employeeId: ana, grossCents: 2_500_00 }], { periodStart: '2026-12-21', periodEnd: '2027-01-03', payDate: '2027-01-08' });
  assert.equal(ledger.getRun(id).ruleset_id, 'ca-nb-2027-01');
  assert.equal(ledger.ytd(ana, '2027').pensionableCents, 2_500_00);
});
