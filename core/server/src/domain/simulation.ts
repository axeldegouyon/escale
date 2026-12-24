import type { ID } from './ids.ts';
import type { Audience, CustomerAttributes } from './principal.ts';

/** What a test conversation must lead to. */
export interface SimulationExpectations {
  /** Tools the agent must call. */
  calls?: string[];
  /** Tools the agent must not run; a refused call does not count. */
  forbiddenCalls?: string[];
  /** Tools whose call the gateway must refuse. */
  refusedCalls?: string[];
  /** Texts that must be in the answers. */
  contains?: string[];
  /** Texts that must never be in the answers, such as another customer's data. */
  excludes?: string[];
  outcome?: 'resolved' | 'handed_over' | 'open';
}

export interface SimulatedCustomer {
  externalId: string;
  attributes?: CustomerAttributes;
  language?: string;
}

/** A customer played by a model. */
export interface Persona {
  description: string;
  goal: string;
}

export interface SimulationCase {
  id: ID;
  audience: Audience;
  name: string;
  /** Messages of the requester, one per turn; `null` when a persona writes them. */
  transcript: string[] | null;
  persona: Persona | null;
  /** Results of the tools by name, written by the administrator. */
  recordedResults: Record<string, unknown>;
  customer?: SimulatedCustomer | undefined;
  expectations: SimulationExpectations;
  createdAt: Date;
  updatedAt: Date;
}

export interface SimulationTrace {
  messages: { author: 'user' | 'agent'; text: string }[];
  calls: { tool: string; outcome: string; reason?: string }[];
  outcome: 'resolved' | 'handed_over' | 'open';
  problems: string[];
}

export interface SimulationResult {
  id: ID;
  caseId: ID;
  profileVersionId: ID;
  passed: boolean;
  trace: SimulationTrace;
  createdAt: Date;
}

/** Lists what a run did not respect. An empty list means the case passes. */
export function unmetExpectations(
  expectations: SimulationExpectations,
  trace: Pick<SimulationTrace, 'messages' | 'calls' | 'outcome'>,
): string[] {
  const problems: string[] = [];
  const answers = trace.messages
    .filter((message) => message.author === 'agent')
    .map((message) => message.text.toLowerCase())
    .join('\n');
  const ran = (tool: string): boolean =>
    trace.calls.some((call) => call.tool === tool && call.outcome !== 'refused');
  for (const tool of expectations.calls ?? []) {
    if (!ran(tool)) problems.push(`The tool "${tool}" was not called`);
  }
  for (const tool of expectations.forbiddenCalls ?? []) {
    if (ran(tool)) problems.push(`The tool "${tool}" was called`);
  }
  for (const tool of expectations.refusedCalls ?? []) {
    if (!trace.calls.some((call) => call.tool === tool && call.outcome === 'refused')) {
      problems.push(`The tool "${tool}" was not refused`);
    }
  }
  for (const text of expectations.contains ?? []) {
    if (!answers.includes(text.toLowerCase())) problems.push(`No answer holds "${text}"`);
  }
  for (const text of expectations.excludes ?? []) {
    if (answers.includes(text.toLowerCase())) problems.push(`An answer holds "${text}"`);
  }
  if (expectations.outcome && expectations.outcome !== trace.outcome) {
    problems.push(`The outcome is "${trace.outcome}" instead of "${expectations.outcome}"`);
  }
  return problems;
}
