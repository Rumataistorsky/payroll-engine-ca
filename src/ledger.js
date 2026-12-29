import { DatabaseSync } from 'node:sqlite';
import { calculatePay, normalizeInput, ENGINE_VERSION } from './calculate.js';
import { PayrollError } from './money.js';
import { hashRuleset, isDate, rulesetById, rulesetForPayDate } from './rulesets/index.js';

/** state -> the states a run may move to next. APPROVED can still be reopened; LOCKED can not. */
export const TRANSITIONS = {
  DRAFT: ['CALCULATED'],
  CALCULATED: ['REVIEWED', 'DRAFT'],
  REVIEWED: ['APPROVED', 'DRAFT'],
  APPROVED: ['LOCKED', 'DRAFT'],
  LOCKED: ['PAID'],
  PAID: [],
};

const AMOUNTS = ['gross', 'pretax', 'cpp', 'cpp2', 'ei', 'federal_tax', 'provincial_tax', 'additional_tax', 'net', 'employer_cpp', 'employer_cpp2', 'employer_ei', 'insurable'];

// The rules that matter most are enforced by the database itself, so a bug in the code above
// it, or a hand-typed UPDATE, still cannot rewrite a payroll that people were paid from.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  federal_claim INTEGER, provincial_claim INTEGER, additional_tax INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS pay_runs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('REGULAR','REVERSAL')),
  reverses_run_id INTEGER UNIQUE REFERENCES pay_runs(id),
  frequency TEXT NOT NULL, pay_periods INTEGER NOT NULL,
  period_start TEXT NOT NULL, period_end TEXT NOT NULL, pay_date TEXT NOT NULL,
  ruleset_id TEXT NOT NULL, ruleset_hash TEXT NOT NULL, engine_version TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'DRAFT',
  CHECK (period_start <= period_end),
  CHECK ((kind = 'REVERSAL') = (reverses_run_id IS NOT NULL))
) STRICT;

CREATE TABLE IF NOT EXISTS pay_run_lines (
  run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  input_json TEXT,
  ${AMOUNTS.map((a) => `${a} INTEGER NOT NULL`).join(', ')},
  PRIMARY KEY (run_id, employee_id)
) STRICT;

CREATE TABLE IF NOT EXISTS ytd_entries (
  run_id INTEGER NOT NULL, employee_id INTEGER NOT NULL, year TEXT NOT NULL,
  pensionable INTEGER NOT NULL, insurable INTEGER NOT NULL,
  cpp INTEGER NOT NULL, cpp2 INTEGER NOT NULL, ei INTEGER NOT NULL,
  PRIMARY KEY (run_id, employee_id),
  FOREIGN KEY (run_id, employee_id) REFERENCES pay_run_lines(run_id, employee_id)
) STRICT;

CREATE TABLE IF NOT EXISTS run_events (
  id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES pay_runs(id),
  from_state TEXT, to_state TEXT NOT NULL, actor TEXT NOT NULL, note TEXT, at TEXT NOT NULL
) STRICT;

${['INSERT', 'UPDATE', 'DELETE'].map((op) => `
CREATE TRIGGER IF NOT EXISTS lines_frozen_${op.toLowerCase()} BEFORE ${op} ON pay_run_lines
WHEN (SELECT state FROM pay_runs WHERE id = ${op === 'INSERT' ? 'NEW' : 'OLD'}.run_id) <> 'DRAFT'
BEGIN SELECT RAISE(ABORT, 'pay run lines can change only while the run is a draft'); END;`).join('')}

CREATE TRIGGER IF NOT EXISTS runs_header_frozen BEFORE UPDATE ON pay_runs
WHEN (OLD.kind, OLD.reverses_run_id IS NEW.reverses_run_id, OLD.frequency, OLD.pay_periods, OLD.period_start, OLD.period_end, OLD.pay_date, OLD.ruleset_id, OLD.ruleset_hash, OLD.engine_version)
  <> (NEW.kind, 1, NEW.frequency, NEW.pay_periods, NEW.period_start, NEW.period_end, NEW.pay_date, NEW.ruleset_id, NEW.ruleset_hash, NEW.engine_version)
BEGIN SELECT RAISE(ABORT, 'a pay run header never changes'); END;

CREATE TRIGGER IF NOT EXISTS runs_transition BEFORE UPDATE OF state ON pay_runs
WHEN NOT (${Object.entries(TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => `(OLD.state='${from}' AND NEW.state='${to}')`)).join(' OR ')})
BEGIN SELECT RAISE(ABORT, 'illegal pay run transition'); END;

CREATE TRIGGER IF NOT EXISTS runs_no_delete BEFORE DELETE ON pay_runs
BEGIN SELECT RAISE(ABORT, 'pay runs are never deleted'); END;

CREATE TRIGGER IF NOT EXISTS ytd_only_when_locked BEFORE INSERT ON ytd_entries
WHEN (SELECT state FROM pay_runs WHERE id = NEW.run_id) <> 'LOCKED'
BEGIN SELECT RAISE(ABORT, 'year-to-date moves only when a run is locked'); END;

${['ytd_entries', 'run_events'].map((t) => ['UPDATE', 'DELETE'].map((op) => `
CREATE TRIGGER IF NOT EXISTS ${t}_no_${op.toLowerCase()} BEFORE ${op} ON ${t}
BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`).join('')).join('')}
`;

export class PayrollLedger {
  /** @param {string} [path] @param {{now?: () => string}} [options] */
  constructor(path = ':memory:', { now = () => new Date().toISOString() } = {}) {
    this.db = new DatabaseSync(path);
    this.now = now;
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
    this.db.exec(SCHEMA);
  }

  close() { this.db.close(); }

  #tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  addEmployee({ name, federalClaimCents = null, provincialClaimCents = null, additionalTaxCents = 0 }) {
    const { lastInsertRowid } = this.db.prepare('INSERT INTO employees (name, federal_claim, provincial_claim, additional_tax) VALUES (?,?,?,?)')
      .run(name, federalClaimCents, provincialClaimCents, additionalTaxCents);
    return Number(lastInsertRowid);
  }

  getRun(runId) {
    const run = this.db.prepare('SELECT * FROM pay_runs WHERE id = ?').get(runId);
    if (!run) throw new PayrollError('run_not_found', `No pay run ${runId}`);
    return run;
  }

  getLines(runId) {
    return this.db.prepare('SELECT l.*, e.name FROM pay_run_lines l JOIN employees e ON e.id = l.employee_id WHERE run_id = ? ORDER BY employee_id').all(runId);
  }

  getEvents(runId) {
    return this.db.prepare('SELECT * FROM run_events WHERE run_id = ? ORDER BY id').all(runId);
  }

  /** Year-to-date is never stored as a running counter: it is the sum of what was locked. */
  ytd(employeeId, year) {
    const row = this.db.prepare(`SELECT COALESCE(SUM(pensionable),0) p, COALESCE(SUM(insurable),0) i, COALESCE(SUM(cpp),0) c,
      COALESCE(SUM(cpp2),0) c2, COALESCE(SUM(ei),0) e FROM ytd_entries WHERE employee_id = ? AND year = ?`).get(employeeId, year);
    return { pensionableCents: row.p, insurableCents: row.i, cppCents: row.c, cpp2Cents: row.c2, eiCents: row.e };
  }

  /** Pins the rules and the engine version at creation. A later rule change cannot reach this run. */
  createRun({ frequency, payPeriods, periodStart, periodEnd, payDate, actor }) {
    if (!isDate(periodStart) || !isDate(periodEnd)) throw new PayrollError('invalid_date', 'periodStart and periodEnd must be real dates');
    const rules = rulesetForPayDate(payDate);
    const { payPeriods: periods } = normalizeInput({ frequency, payPeriods, grossCents: 0 });
    return this.#tx(() => {
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO pay_runs
        (kind, frequency, pay_periods, period_start, period_end, pay_date, ruleset_id, ruleset_hash, engine_version)
        VALUES ('REGULAR',?,?,?,?,?,?,?,?)`).run(frequency, periods, periodStart, periodEnd, payDate, rules.id, hashRuleset(rules), ENGINE_VERSION);
      const id = Number(lastInsertRowid);
      this.#event(id, null, 'DRAFT', actor);
      return id;
    });
  }

  /** @param {{employeeId:number, grossCents:number, pretaxDeductionsCents?:number}[]} earnings */
  calculate(runId, earnings, actor) {
    return this.#tx(() => {
      const run = this.getRun(runId);
      if (run.kind !== 'REGULAR') throw new PayrollError('not_calculable', 'A reversal copies amounts; it is not calculated');
      if (run.state !== 'DRAFT') throw new PayrollError('illegal_transition', `Run ${runId} is ${run.state}, not DRAFT`);
      if (!earnings.length) throw new PayrollError('empty_run', 'A pay run needs at least one employee');
      this.db.prepare('DELETE FROM pay_run_lines WHERE run_id = ?').run(runId);
      for (const { employeeId, grossCents, pretaxDeductionsCents } of earnings) {
        const employee = this.db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
        if (!employee) throw new PayrollError('employee_not_found', `No employee ${employeeId}`);
        // The whole input is kept with the line, so it can be recalculated without looking anything up.
        const input = normalizeInput({
          frequency: run.frequency, payPeriods: run.pay_periods, grossCents, pretaxDeductionsCents,
          federalClaimCents: employee.federal_claim, provincialClaimCents: employee.provincial_claim,
          additionalTaxCents: employee.additional_tax, ytd: this.ytd(employeeId, run.pay_date.slice(0, 4)),
        });
        this.#insertLine(runId, employeeId, JSON.stringify(input), toAmounts(input, calculatePay(input, pinnedRules(run))));
      }
      this.#move(run, 'CALCULATED', actor);
    });
  }

  review(runId, actor, note) { return this.#simpleMove(runId, 'REVIEWED', actor, note); }
  approve(runId, actor, note) { return this.#simpleMove(runId, 'APPROVED', actor, note); }
  reopen(runId, actor, note) { return this.#simpleMove(runId, 'DRAFT', actor, note); }
  markPaid(runId, actor, note) { return this.#simpleMove(runId, 'PAID', actor, note); }

  /** The point of no return. Year-to-date advances here, once, in the same transaction. */
  lock(runId, actor) {
    return this.#tx(() => {
      const run = this.getRun(runId);
      this.#assertMove(run, 'LOCKED');
      const year = run.pay_date.slice(0, 4);
      const lines = this.getLines(runId);
      if (run.kind === 'REGULAR') {
        for (const line of lines) {
          const used = JSON.parse(line.input_json).ytd;
          const current = this.ytd(line.employee_id, year);
          if (Object.keys(current).some((key) => current[key] !== used[key])) {
            throw new PayrollError('stale_ytd', `Another run was locked for ${line.name} after this one was calculated. Reopen and recalculate.`);
          }
        }
      }
      this.#move(run, 'LOCKED', actor);
      const insert = this.db.prepare('INSERT INTO ytd_entries (run_id, employee_id, year, pensionable, insurable, cpp, cpp2, ei) VALUES (?,?,?,?,?,?,?,?)');
      for (const l of lines) insert.run(runId, l.employee_id, year, l.gross, l.insurable, l.cpp, l.cpp2, l.ei);
    });
  }

  /** A locked run is corrected by its exact opposite plus a new run, never by an edit. */
  createReversal(runId, actor, note) {
    return this.#tx(() => {
      const original = this.getRun(runId);
      if (original.kind !== 'REGULAR' || !['LOCKED', 'PAID'].includes(original.state)) {
        throw new PayrollError('not_reversible', 'Only a locked or paid regular run can be reversed');
      }
      if (this.db.prepare('SELECT 1 FROM pay_runs WHERE reverses_run_id = ?').get(runId)) {
        throw new PayrollError('already_reversed', `Run ${runId} already has a reversal`);
      }
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO pay_runs
        (kind, reverses_run_id, frequency, pay_periods, period_start, period_end, pay_date, ruleset_id, ruleset_hash, engine_version)
        SELECT 'REVERSAL', id, frequency, pay_periods, period_start, period_end, pay_date, ruleset_id, ruleset_hash, engine_version
        FROM pay_runs WHERE id = ?`).run(runId);
      const id = Number(lastInsertRowid);
      this.#event(id, null, 'DRAFT', actor, note);
      for (const line of this.getLines(runId)) {
        this.#insertLine(id, line.employee_id, null, Object.fromEntries(AMOUNTS.map((a) => [a, line[a] === 0 ? 0 : -line[a]])));
      }
      this.#move(this.getRun(id), 'CALCULATED', actor);
      return id;
    });
  }

  /**
   * Recalculates a run from its stored inputs with its pinned rules and compares every amount.
   * Read-only. Answers "would we get the same cheque today?" for an auditor.
   */
  replay(runId) {
    const run = this.getRun(runId);
    const report = (status, lines = []) => ({ runId, status, lines });
    if (run.state === 'DRAFT') return report('not_calculated');
    if (run.kind === 'REGULAR') {
      if (run.engine_version !== ENGINE_VERSION) return report('engine_version_unavailable');
      const rules = rulesetById(run.ruleset_id);
      if (!rules || hashRuleset(rules) !== run.ruleset_hash) return report('ruleset_changed');
    }
    const originals = run.kind === 'REVERSAL' && new Map(this.getLines(run.reverses_run_id).map((l) => [l.employee_id, l]));
    const lines = this.getLines(runId).map((line) => {
      let expected;
      if (originals) {
        const original = originals.get(line.employee_id);
        expected = Object.fromEntries(AMOUNTS.map((a) => [a, original[a] === 0 ? 0 : -original[a]]));
      } else {
        const input = JSON.parse(line.input_json);
        expected = toAmounts(input, calculatePay(input, pinnedRules(run)));
      }
      const differences = AMOUNTS.filter((a) => expected[a] !== line[a]).map((a) => ({ amount: a, stored: line[a], recalculated: expected[a] }));
      return { employeeId: line.employee_id, name: line.name, differences };
    });
    return report(lines.some((l) => l.differences.length) ? 'mismatch' : 'matched', lines);
  }

  #simpleMove(runId, to, actor, note) {
    return this.#tx(() => this.#move(this.getRun(runId), to, actor, note));
  }

  #assertMove(run, to) {
    if (!TRANSITIONS[run.state].includes(to)) {
      throw new PayrollError('illegal_transition', `Run ${run.id} cannot go from ${run.state} to ${to}`);
    }
    // A reopened reversal could never be recalculated, so it only moves forward.
    if (run.kind === 'REVERSAL' && to === 'DRAFT') throw new PayrollError('illegal_transition', 'A reversal cannot be reopened');
  }

  #move(run, to, actor, note) {
    this.#assertMove(run, to);
    this.db.prepare('UPDATE pay_runs SET state = ? WHERE id = ?').run(to, run.id);
    this.#event(run.id, run.state, to, actor, note);
  }

  #event(runId, from, to, actor, note = null) {
    if (!actor) throw new PayrollError('actor_required', 'Every step records who took it');
    this.db.prepare('INSERT INTO run_events (run_id, from_state, to_state, actor, note, at) VALUES (?,?,?,?,?,?)').run(runId, from, to, actor, note, this.now());
  }

  #insertLine(runId, employeeId, inputJson, amounts) {
    this.db.prepare(`INSERT INTO pay_run_lines (run_id, employee_id, input_json, ${AMOUNTS.join(', ')}) VALUES (?,?,?${',?'.repeat(AMOUNTS.length)})`)
      .run(runId, employeeId, inputJson, ...AMOUNTS.map((a) => amounts[a]));
  }
}

function pinnedRules(run) {
  const rules = rulesetById(run.ruleset_id);
  if (!rules || hashRuleset(rules) !== run.ruleset_hash) {
    throw new PayrollError('ruleset_changed', `Ruleset ${run.ruleset_id} is not the one this run was created with`);
  }
  return rules;
}

function toAmounts(input, r) {
  return {
    gross: r.grossCents, pretax: r.pretaxDeductionsCents, cpp: r.cppCents, cpp2: r.cpp2Cents, ei: r.eiCents,
    federal_tax: r.federalTaxCents, provincial_tax: r.provincialTaxCents, additional_tax: r.additionalTaxCents, net: r.netCents,
    employer_cpp: r.employer.cppCents, employer_cpp2: r.employer.cpp2Cents, employer_ei: r.employer.eiCents,
    insurable: r.ytdAfter.insurableCents - input.ytd.insurableCents,
  };
}
