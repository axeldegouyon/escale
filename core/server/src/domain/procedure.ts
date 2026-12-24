import type { ID } from './ids.ts';
import type { Condition } from './rules.ts';

export interface ProcedureStep {
  title: string;
  instructions: string;
  /** Names of the tools allowed during the step; `null` allows the tools of the profile. */
  tools: string[] | null;
}

export interface ProcedureRule {
  /** Name of the tool the rule guards. */
  tool: string;
  /** Must be true for the tool to run. */
  condition: Condition;
  /** The policy in plain words, for the agent to explain. */
  message: string;
  onRefusal: 'explain' | 'handover';
}

/** A playbook for one kind of request, versioned with its profile. */
export interface Procedure {
  id: ID;
  name: string;
  trigger: string;
  steps: ProcedureStep[];
  rules: ProcedureRule[];
  position: number;
  enabled: boolean;
}

export type ProcedureInput = Omit<Procedure, 'id' | 'position'>;
