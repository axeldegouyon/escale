import { isObject, valuesAt } from '../../domain/json.ts';
import type { Comparison, Condition, Facts, Operand } from '../../domain/rules.ts';

const DAY_MS = 86_400_000;
const MAX_DEPTH = 10;

/**
 * Evaluates the rules of a procedure. A rule is data: a closed set of operators, no code.
 * A missing fact or a wrong type makes the comparison false, so an unproven rule never passes.
 */
export class RuleEvaluator {
  /** Tells whether a condition holds for the facts of a call. */
  evaluate(condition: Condition, facts: Facts, now: Date): boolean {
    return this.#check(condition, facts, now, 0) === true;
  }

  /** Gives `null` when the facts cannot tell, so that `not` does not turn the unknown into a yes. */
  #check(condition: Condition, facts: Facts, now: Date, depth: number): boolean | null {
    if (depth > MAX_DEPTH) return null;
    if ('conditions' in condition) {
      const results = condition.conditions.map((item) => this.#check(item, facts, now, depth + 1));
      if (condition.op === 'and') {
        if (results.includes(false)) return false;
        return results.length === 0 || results.includes(null) ? null : true;
      }
      if (results.includes(true)) return true;
      return results.includes(null) ? null : false;
    }
    if ('condition' in condition) {
      const result = this.#check(condition.condition, facts, now, depth + 1);
      return result === null ? null : !result;
    }
    const left = read(condition.left, facts);
    if (condition.op === 'exists') return left !== undefined && left !== null;
    if (left === undefined || left === null || !condition.right) return null;
    const right = read(condition.right, facts);
    if (right === undefined || right === null) return null;
    return compare(condition.op, left, right, now);
  }
}

/** Reads an operand: a value of the rule, or the fact a dotted path leads to. */
function read(operand: Operand, facts: Facts): unknown {
  if ('value' in operand) return operand.value;
  const [section, ...path] = operand.fact.split('.');
  if (section !== 'args' && section !== 'customer' && section !== 'results') return undefined;
  const pointer = path
    .map((part) => `/${part.replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('');
  return valuesAt(facts[section], pointer)[0];
}

/** Gives a number or the time of an ISO date, so both can be ordered. */
function ordinal(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
    const time = /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : Number.NaN;
    return Number.isNaN(time) ? null : time;
  }
  return null;
}

/** Applies one comparison; `null` means the two values cannot be compared that way. */
function compare(
  op: Exclude<Comparison, 'exists'>,
  left: unknown,
  right: unknown,
  now: Date,
): boolean | null {
  switch (op) {
    case 'eq':
      return isObject(left) || isObject(right) ? null : left === right;
    case 'ne':
      return isObject(left) || isObject(right) ? null : left !== right;
    case 'in':
      return Array.isArray(right) ? right.includes(left) : null;
    case 'not_in':
      return Array.isArray(right) ? !right.includes(left) : null;
    case 'contains':
      return Array.isArray(left) || (typeof left === 'string' && typeof right === 'string')
        ? (left as string).includes(right as string)
        : null;
    case 'within_days':
    case 'older_than_days': {
      const time = typeof left === 'string' ? ordinal(left) : null;
      if (time === null || typeof right !== 'number') return null;
      const age = now.getTime() - time;
      return op === 'within_days' ? age <= right * DAY_MS : age > right * DAY_MS;
    }
    default: {
      const [a, b] = [ordinal(left), ordinal(right)];
      if (a === null || b === null) return null;
      if (op === 'lt') return a < b;
      if (op === 'lte') return a <= b;
      if (op === 'gt') return a > b;
      return a >= b;
    }
  }
}
