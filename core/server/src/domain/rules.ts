/** A value read from the facts of a call, or written in the rule. */
export type Operand = { fact: string } | { value: unknown };

export const COMPARISONS = [
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'in',
  'not_in',
  'contains',
  'exists',
  'within_days',
  'older_than_days',
] as const;
export type Comparison = (typeof COMPARISONS)[number];

/** A declarative condition. It is data: a closed set of operators and no code. */
export type Condition =
  | { op: 'and' | 'or'; conditions: Condition[] }
  | { op: 'not'; condition: Condition }
  | { op: Comparison; left: Operand; right?: Operand };

/** Facts a condition can read, by section. */
export interface Facts {
  args: unknown;
  customer: unknown;
  results: unknown;
}
