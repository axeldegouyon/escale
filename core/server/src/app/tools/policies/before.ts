import type { Clock } from '../../../domain/ports/platform.ts';
import { claimOf } from '../../../domain/principal.ts';
import type { Procedure, ProcedureRule } from '../../../domain/procedure.ts';
import type { RateLimiter } from '../../../domain/rate-limiter.ts';
import { visibleInputSchema } from '../../../domain/tool.ts';
import type { JsonSchemas } from '../json-schemas.ts';
import type { RuleEvaluator } from '../rule-evaluator.ts';
import {
  CONTINUE,
  refuse,
  type PolicyVerdict,
  type ToolCallContext,
  type ToolPolicy,
} from '../tool-call.ts';

/** Tools an agent keeps in every step of a procedure, so a person always stays within reach. */
const ALWAYS_ALLOWED = new Set(['request_handover', 'contact_support']);

/** Tells whether a principal may see a tool at all. */
export function isVisible(
  call: Pick<ToolCallContext, 'principal' | 'audience' | 'definition'>,
): boolean {
  const { principal, audience, definition } = call;
  if (!definition.audiences.includes(audience)) return false;
  if (principal.kind === 'staff') return definition.roles.includes(principal.role);
  // An API key has the rights of support, and never those of a person
  if (principal.kind === 'api_key') {
    // Running the support is the work of a person: a program only reads it
    if (definition.kind === 'builtin' && definition.risk !== 'read') return false;
    return principal.scopes.includes('mcp:tools') && definition.roles.includes('support');
  }
  return true;
}

/** Step 1: the tool is made for this audience, this role and this profile. */
export class VisibilityPolicy implements ToolPolicy {
  readonly name = 'visibility';

  before(call: ToolCallContext): PolicyVerdict {
    const assigned = !call.run || call.run.toolIds.has(call.definition.toolId);
    return isVisible(call) && assigned ? CONTINUE : refuse('This tool is not available');
  }
}

/** Step 2: Escale fills the parameters that say who the requester is. */
export class BindingPolicy implements ToolPolicy {
  readonly name = 'binding';

  before(call: ToolCallContext): PolicyVerdict {
    for (const { parameter, claim } of call.definition.bindings) {
      if (!call.confirmed && Object.hasOwn(call.args, parameter)) {
        return refuse(`"${parameter}" is set by Escale and cannot be chosen`);
      }
      const value = claimOf(call.principal, claim, call.run?.conversation.id);
      if (value === undefined) return refuse('This tool needs a signed-in requester');
      call.args[parameter] = value;
    }
    return CONTINUE;
  }
}

/** Step 3: the arguments fit the input schema. */
export class SchemaPolicy implements ToolPolicy {
  readonly name = 'schema';
  readonly #schemas: JsonSchemas;

  constructor(schemas: JsonSchemas) {
    this.#schemas = schemas;
  }

  before(call: ToolCallContext): PolicyVerdict {
    const bound = new Set(call.definition.bindings.map((binding) => binding.parameter));
    const written = Object.fromEntries(
      Object.entries(call.args).filter(([name]) => !bound.has(name)),
    );
    const problems = this.#schemas.problems(visibleInputSchema(call.definition), written);
    return problems.length === 0
      ? CONTINUE
      : refuse(`The arguments are not valid: ${problems.join('; ')}`);
  }
}

/** Step 4: neither the tool nor the requester is over their limit. */
export class LimitPolicy implements ToolPolicy {
  readonly name = 'limit';
  readonly #limiter: RateLimiter;
  readonly #callsPerMinute: number;

  /** @param callsPerMinute calls one person may make, all tools together. */
  constructor(limiter: RateLimiter, callsPerMinute: number) {
    this.#limiter = limiter;
    this.#callsPerMinute = callsPerMinute;
  }

  before(call: ToolCallContext): PolicyVerdict {
    if (call.confirmed || call.run?.rehearsal) return CONTINUE;
    const who = `${call.principal.kind}:${call.principal.id}`;
    const wait =
      this.#limiter.take(
        `tool:${call.definition.toolId}:${who}`,
        call.definition.rateLimitPerMinute,
      ) || this.#limiter.take(`tools:${who}`, this.#callsPerMinute);
    return wait === 0 ? CONTINUE : refuse(`Too many calls: try again in ${wait} seconds`);
  }
}

/** Step 5: the active procedure allows the tool now, and its rules hold. */
export class ProcedurePolicy implements ToolPolicy {
  readonly name = 'procedure';
  readonly #rules: RuleEvaluator;
  readonly #clock: Clock;

  constructor(rules: RuleEvaluator, clock: Clock) {
    this.#rules = rules;
    this.#clock = clock;
  }

  before(call: ToolCallContext): PolicyVerdict {
    if (!call.run || call.confirmed) return CONTINUE;
    const { procedure: active, procedures } = call.run;
    const { name } = call.definition;
    const allowed = active?.procedure.steps[active.step]?.tools ?? null;
    if (active && allowed && !allowed.includes(name) && !ALWAYS_ALLOWED.has(name)) {
      return refuse(
        `The current step of the procedure "${active.procedure.name}" does not allow this tool`,
      );
    }
    const guards = (procedure: Procedure): boolean =>
      procedure.rules.some((rule) => rule.tool === name);
    // The model chooses the procedure: a wrong choice must not free a tool from its rules
    const guarding =
      active && guards(active.procedure) ? [active.procedure] : procedures.filter(guards);
    const broken = guarding.map((procedure) => this.#brokenRule(procedure, call));
    const [first] = broken;
    if (!first || broken.includes(null)) return CONTINUE;
    return {
      kind: 'refuse',
      reason: `Policy: ${first.message}`,
      handover: first.onRefusal === 'handover',
    };
  }

  /** Finds the first rule of a procedure that a call breaks. */
  #brokenRule(procedure: Procedure, call: ToolCallContext): ProcedureRule | null {
    const { principal, args, run, definition } = call;
    const facts = {
      args,
      customer:
        principal.kind === 'customer'
          ? { ...principal.attributes, language: principal.language }
          : {},
      results: run?.conversation.results ?? {},
    };
    const now = this.#clock.now();
    return (
      procedure.rules.find(
        (rule) =>
          rule.tool === definition.name && !this.#rules.evaluate(rule.condition, facts, now),
      ) ?? null
    );
  }
}

/** Step 6: a person agrees before data changes. The floors hold whatever the tool says. */
export class ConfirmationPolicy implements ToolPolicy {
  readonly name = 'confirmation';

  before(call: ToolCallContext): PolicyVerdict {
    const { definition, principal, confirmed, run } = call;
    if (confirmed || definition.kind === 'client') return CONTINUE;
    // Asking for a person must always work, whatever the agent has read
    if (ALWAYS_ALLOWED.has(definition.name) && definition.confirmation === 'none') return CONTINUE;
    const destructive = definition.risk === 'destructive';
    if (definition.risk === 'read' && definition.confirmation === 'none') return CONTINUE;
    if (!destructive && definition.confirmation === 'none' && !run?.conversation.tainted)
      return CONTINUE;
    const isStaff = principal.kind === 'staff';
    return {
      kind: 'confirm',
      needsApproval: definition.confirmation === 'approval' || (destructive && !isStaff),
      needsStepUp: destructive && isStaff,
    };
  }
}
