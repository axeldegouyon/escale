import { conflict, invalid, notFound } from '../../domain/errors.ts';
import { newConversation, type Conversation } from '../../domain/conversation.ts';
import { newId, type ID } from '../../domain/ids.ts';
import { isObject } from '../../domain/json.ts';
import type { ProfileRepository, SimulationRepository } from '../../domain/ports/agents.ts';
import type { Clock } from '../../domain/ports/platform.ts';
import type { Audience, Principal } from '../../domain/principal.ts';
import type { AgentProfile } from '../../domain/profile.ts';
import {
  unmetExpectations,
  type SimulationCase,
  type SimulationResult,
  type SimulationTrace,
} from '../../domain/simulation.ts';
import type { ModelRouter } from '../llm/model-router.ts';
import type { AuditActor, AuditService } from '../tools/audit-service.ts';
import type { AgentService } from './agent-service.ts';

const MAX_TURNS = 10;
const PARALLEL = 3;
const PERSONA_TOKENS = 4_000;

export type SimulationInput = Omit<SimulationCase, 'id' | 'createdAt' | 'updatedAt'>;

interface Dependencies {
  simulations: SimulationRepository;
  profiles: ProfileRepository;
  agents: AgentService;
  models: ModelRouter;
  audit: AuditService;
  clock: Clock;
}

/** Plays saved conversations and simulated customers against a version of a profile. */
export class SimulationService {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  list(audience?: Audience): Promise<SimulationCase[]> {
    return this.#deps.simulations.cases(audience);
  }

  results(profileVersionId: ID): Promise<SimulationResult[]> {
    return this.#deps.simulations.results(profileVersionId);
  }

  /** Creates or changes a case. */
  async save(actor: AuditActor, id: ID | null, input: SimulationInput): Promise<SimulationCase> {
    const { simulations, clock, audit } = this.#deps;
    const existing = id ? await simulations.find(id) : null;
    if (id && !existing) throw notFound('Simulation');
    if ((input.transcript === null) === (input.persona === null)) {
      throw invalid('transcript', 'A case needs either its messages or a persona');
    }
    const now = clock.now();
    const simulation: SimulationCase = {
      ...input,
      id: id ?? newId(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await simulations.save(simulation, actor.kind === 'staff' ? actor.id : null);
    const target = { kind: 'simulation', id: simulation.id };
    await audit.record(actor, 'simulation.saved', target, { name: input.name });
    return simulation;
  }

  async delete(actor: AuditActor, id: ID): Promise<void> {
    const { simulations, audit } = this.#deps;
    const simulation = await simulations.find(id);
    if (!simulation) throw notFound('Simulation');
    await simulations.delete(id);
    await audit.record(
      actor,
      'simulation.deleted',
      { kind: 'simulation', id },
      {
        name: simulation.name,
      },
    );
  }

  /** Runs the cases of a profile, or the chosen ones, and keeps their results. */
  async run(profileVersionId: ID, caseIds?: ID[]): Promise<SimulationResult[]> {
    const { simulations, profiles } = this.#deps;
    const profile = await profiles.find(profileVersionId);
    if (!profile) throw notFound('Agent version');
    const cases = (await simulations.cases(profile.audience)).filter(
      (item) => !caseIds || caseIds.includes(item.id),
    );
    if (caseIds && cases.length !== new Set(caseIds).size) throw notFound('Simulation');
    const results: SimulationResult[] = [];
    for (let start = 0; start < cases.length; start += PARALLEL) {
      const batch = cases.slice(start, start + PARALLEL);
      results.push(...(await Promise.all(batch.map((item) => this.#runCase(profile, item)))));
    }
    return results;
  }

  async #runCase(profile: AgentProfile, simulation: SimulationCase): Promise<SimulationResult> {
    const { simulations, clock } = this.#deps;
    const { audience } = profile;
    const principal = testPrincipal(simulation);
    const conversation = newConversation(newId(), profile.id, principal.language, clock.now(), {
      audience,
      customerId: null,
    });
    const problems: string[] = [];
    try {
      await this.#play(profile, simulation, conversation, principal, problems);
    } catch (error) {
      problems.push(`The run stopped: ${(error as Error).message.slice(0, 300)}`);
    }
    const trace = traceOf(conversation);
    trace.problems = [...problems, ...unmetExpectations(simulation.expectations, trace)];
    const result: SimulationResult = {
      id: newId(),
      caseId: simulation.id,
      profileVersionId: profile.id,
      passed: trace.problems.length === 0,
      trace,
      createdAt: clock.now(),
    };
    await simulations.addResult(result);
    return result;
  }

  async #play(
    profile: AgentProfile,
    simulation: SimulationCase,
    conversation: Conversation,
    principal: Principal,
    problems: string[],
  ): Promise<void> {
    const { agents, clock } = this.#deps;
    const { transcript } = simulation;
    for (let turn = 0; turn < (transcript?.length ?? MAX_TURNS); turn += 1) {
      const text = transcript ? transcript[turn]! : await this.#persona(simulation, conversation);
      if (text === null) break;
      conversation.status = 'active';
      conversation.messages.push({ role: 'user', id: newId(), text, at: clock.now().getTime() });
      const events = agents.turn({
        conversation,
        principal,
        newMessage: text,
        attachmentIds: [],
        profile,
        rehearsal: { results: simulation.recordedResults },
        offline: false,
      });
      for await (const event of events) {
        if (event.type === 'error') problems.push(`The agent failed: ${event.code}`);
      }
      if (conversation.resolution === 'handed_over' || problems.length > 0) break;
    }
  }

  /** Lets a model play the customer. @returns `null` once the persona has nothing left to say. */
  async #persona(simulation: SimulationCase, conversation: Conversation): Promise<string | null> {
    const { persona } = simulation;
    if (!persona) throw conflict('The case has no persona');
    if (conversation.status === 'asking_resolution') return null;
    const provider = await this.#deps.models.forTask('simulation');
    const seen = conversation.messages
      .flatMap((message) =>
        message.role === 'user' || message.role === 'assistant'
          ? [`${message.role === 'user' ? 'You' : 'Agent'}: ${message.text}`]
          : [],
      )
      .join('\n');
    const { value } = await provider.structured({
      system: `You play a customer who writes to the support of a company, to test its AI agent.
Stay in character, write one short message at a time and never help the agent.
Who you are: ${persona.description}
Your goal: ${persona.goal}
Set done to true when your goal is reached, clearly refused, or passed to a person.`,
      text: seen === '' ? 'Write your first message.' : `${seen}\n\nWrite your next message.`,
      name: 'customer',
      schema: {
        type: 'object',
        properties: { message: { type: 'string' }, done: { type: 'boolean' } },
        required: ['message', 'done'],
        additionalProperties: false,
      },
      maxTokens: PERSONA_TOKENS,
      context: { principalKind: 'simulation' },
    });
    if (!isObject(value) || value['done'] === true || typeof value['message'] !== 'string') {
      return null;
    }
    return value['message'].slice(0, 4_000) || null;
  }
}

/** Builds who a case speaks for. Its data never exists outside of the case. */
function testPrincipal(simulation: SimulationCase): Principal {
  const { audience, customer } = simulation;
  const language = customer?.language ?? 'en';
  const id = newId();
  if (audience === 'visitor') return { kind: 'visitor', id, language };
  if (audience === 'admin') {
    const email = 'simulation@example.com';
    return { kind: 'staff', id, language, role: 'admin', email, name: 'Simulation', authTime: 0 };
  }
  return {
    kind: 'customer',
    id,
    externalId: customer?.externalId ?? 'simulation',
    email: 'simulation@example.com',
    name: 'Simulation',
    attributes: customer?.attributes ?? {},
    language,
  };
}

/** Reads from the conversation what was said, called and refused. */
function traceOf(conversation: Conversation): SimulationTrace {
  const messages: SimulationTrace['messages'] = [];
  const calls: SimulationTrace['calls'] = [];
  for (const message of conversation.messages) {
    if (message.role === 'user' || message.role === 'assistant') {
      const author = message.role === 'user' ? 'user' : 'agent';
      if (message.text !== '') messages.push({ author, text: message.text });
    } else if (message.role === 'tool' && message.name !== 'next_step') {
      const refused = !message.ok && message.content.startsWith('Refused: ');
      calls.push({
        tool: message.name,
        outcome: message.ok ? 'ok' : refused ? 'refused' : 'failed',
        ...(message.ok ? {} : { reason: message.content.slice(0, 500) }),
      });
    }
  }
  const { resolution, status } = conversation;
  const outcome =
    resolution === 'handed_over'
      ? 'handed_over'
      : status === 'asking_resolution'
        ? 'resolved'
        : 'open';
  return { messages, calls, outcome, problems: [] };
}
