import { conflict, DomainError, invalid, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type { CounterRepository } from '../../domain/ports/admin.ts';
import type {
  LlmConfigRepository,
  LlmUsageRow,
  StoredLlmProvider,
  TaskModel,
} from '../../domain/ports/llm-config.ts';
import type {
  LlmCapabilities,
  LlmProviderConfig,
  LlmTask,
  LLMProvider,
} from '../../domain/ports/llm.ts';
import type {
  Clock,
  EventPublisher,
  Logger,
  SecretBox,
  UnitOfWork,
} from '../../domain/ports/platform.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import { diffOf, type AuditActor, type AuditService } from '../tools/audit-service.ts';
import { testCapabilities } from './capability-test.ts';

/** One model with its prices, ready to be wrapped by the composition root. */
export interface ModelChoice {
  task: LlmTask;
  provider: LlmProviderConfig;
  model: string;
  prices: { input: number; output: number };
}

/** Builds the provider of a task: adapter, metering, fallback and redaction. */
export type ProviderComposer = (main: ModelChoice, fallback: ModelChoice | null) => LLMProvider;

export interface LlmProviderInput {
  name: string;
  kind: 'openai' | 'anthropic';
  baseUrl: string;
  apiStyle?: 'responses' | 'chat_completions' | null | undefined;
  /** Write-only: `undefined` keeps the stored key and `null` deletes it. */
  apiKey?: string | null | undefined;
  dpaUrl?: string | null | undefined;
}

const NEEDS: Record<LlmTask, readonly (keyof LlmCapabilities)[]> = {
  agent: ['chat', 'streaming', 'tools', 'parallelTools'],
  guard: ['structured'],
  summary: ['structured'],
  embedding: ['embeddings'],
  simulation: ['structured'],
};

interface Dependencies {
  config: LlmConfigRepository;
  compose: ProviderComposer;
  /** Builds a bare adapter, for the capability test. */
  adapter: (config: LlmProviderConfig, model: string) => LLMProvider;
  counters: CounterRepository;
  settings: SettingsReader;
  events: EventPublisher;
  audit: AuditService;
  tx: UnitOfWork;
  box: SecretBox;
  clock: Clock;
  logger: Logger;
}

/** Chooses the provider and the model of each task, and keeps the spending within the budget. */
export class ModelRouter {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /**
   * Gives the provider of a task.
   * @throws DomainError when no model is set for it.
   */
  async forTask(task: LlmTask): Promise<LLMProvider> {
    const model = await this.#deps.config.taskModel(task);
    if (!model) {
      throw new DomainError('unavailable', 'No model is set for this task', {
        reason: 'llm_not_configured',
      });
    }
    const { fallbackProviderId, fallbackModel } = model;
    const main = await this.#choice(task, model.providerId, model.model, {
      input: model.inputPriceMicros ?? 0,
      output: model.outputPriceMicros ?? 0,
    });
    const fallback =
      fallbackProviderId && fallbackModel
        ? await this.#choice(task, fallbackProviderId, fallbackModel, {
            input: model.fallbackInputPriceMicros ?? 0,
            output: model.fallbackOutputPriceMicros ?? 0,
          })
        : null;
    return this.#deps.compose(main, fallback);
  }

  /** Gives the provider of one embedding model, which an index keeps until it is rebuilt. */
  async embedder(providerId: ID, model: string): Promise<LLMProvider> {
    const task = await this.#deps.config.taskModel('embedding');
    const input = task?.model === model ? (task.inputPriceMicros ?? 0) : 0;
    const prices = { input, output: 0 };
    return this.#deps.compose(await this.#choice('embedding', providerId, model, prices), null);
  }

  taskModel(task: LlmTask): Promise<TaskModel | null> {
    return this.#deps.config.taskModel(task);
  }

  /**
   * Checks the monthly budget before an agent turn. Administrators are alerted once a month.
   * @throws DomainError when the budget is spent; no call to a provider must follow.
   */
  async assertBudget(): Promise<void> {
    const { settings, config, counters, events, tx, clock } = this.#deps;
    const { llmMonthlyBudgetMicros: budget } = await settings.current();
    if (budget === null || (await config.monthCost()) < budget) return;
    await tx.withinTx(async () => {
      if (await counters.oncePerMonth('budget_reached', 'all')) {
        await events.publish([{ name: 'budget.reached', occurredAt: clock.now(), data: {} }]);
      }
    });
    throw new DomainError('unavailable', 'The AI budget of the month is spent', {
      reason: 'budget_reached',
    });
  }

  usage(from: string, to: string): Promise<LlmUsageRow[]> {
    return this.#deps.config.usage(from, to);
  }

  listProviders(): Promise<StoredLlmProvider[]> {
    return this.#deps.config.providers();
  }

  taskModels(): Promise<TaskModel[]> {
    return this.#deps.config.taskModels();
  }

  /** Saves a new provider. Its key is sealed and never read back. */
  async createProvider(actor: AuditActor, input: LlmProviderInput): Promise<StoredLlmProvider> {
    const { config, box, audit, clock } = this.#deps;
    assertStyle(input.kind, input.apiStyle);
    const id = newId();
    await config.insertProvider(
      {
        id,
        name: input.name,
        kind: input.kind,
        baseUrl: assertUrl(input.baseUrl),
        apiStyle: input.kind === 'openai' ? (input.apiStyle ?? 'chat_completions') : null,
        apiKeyEncrypted: input.apiKey ? box.seal(input.apiKey, keyContext(id)) : null,
        dpaUrl: input.dpaUrl ?? null,
      },
      clock.now(),
    );
    const target = { kind: 'llm_provider', id };
    await audit.record(actor, 'llm_provider.created', target, { name: input.name });
    return this.#provider(id);
  }

  /** Changes a provider. What its models can do must then be tested again. */
  async updateProvider(
    actor: AuditActor,
    id: ID,
    input: Partial<LlmProviderInput>,
  ): Promise<StoredLlmProvider> {
    const { config, box, audit, clock } = this.#deps;
    const provider = await this.#provider(id);
    if (input.kind && input.kind !== provider.kind) throw invalid('kind', 'It cannot change');
    if (input.apiStyle !== undefined) assertStyle(provider.kind, input.apiStyle);
    const { apiKey, baseUrl, kind: _kind, ...values } = input;
    const changes: Partial<StoredLlmProvider> = {
      ...(Object.fromEntries(
        Object.entries(values).filter(([, value]) => value !== undefined),
      ) as Partial<StoredLlmProvider>),
      ...(baseUrl === undefined ? {} : { baseUrl: assertUrl(baseUrl) }),
      ...(apiKey === undefined
        ? {}
        : { apiKeyEncrypted: apiKey === null ? null : box.seal(apiKey, keyContext(id)) }),
      capabilities: null,
      testedAt: null,
    };
    await config.updateProvider(id, changes, clock.now());
    await audit.record(
      actor,
      'llm_provider.updated',
      { kind: 'llm_provider', id },
      diffOf({ ...provider }, changes),
    );
    return this.#provider(id);
  }

  /** Deletes a provider. @throws DomainError when a task still uses it. */
  async deleteProvider(actor: AuditActor, id: ID): Promise<void> {
    const { config, audit } = this.#deps;
    const provider = await this.#provider(id);
    const used = (await config.taskModels()).some(
      (model) => model.providerId === id || model.fallbackProviderId === id,
    );
    if (used) throw conflict('A task still uses this provider');
    await config.deleteProvider(id);
    const target = { kind: 'llm_provider', id };
    await audit.record(actor, 'llm_provider.deleted', target, { name: provider.name });
  }

  /** Tests what a model of a provider can do, with a few short calls, and keeps the result. */
  async testModel(id: ID, model: string, embeddings = false): Promise<LlmCapabilities> {
    const { config, adapter, clock, logger } = this.#deps;
    const provider = await this.#provider(id);
    const capabilities = await testCapabilities(
      adapter(this.#configOf(provider), model),
      embeddings,
      logger,
    );
    const known = provider.capabilities ?? {};
    await config.updateProvider(
      id,
      { capabilities: { ...known, [model]: capabilities }, testedAt: clock.now() },
      clock.now(),
    );
    return capabilities;
  }

  /**
   * Sets the model of a task, after a test of what the task needs.
   * @throws DomainError naming what the model lacks.
   */
  async setTaskModel(actor: AuditActor, model: TaskModel): Promise<TaskModel> {
    const { config, audit, clock } = this.#deps;
    await this.#assertFits(model.task, model.providerId, model.model, 'model');
    if (model.fallbackProviderId && model.fallbackModel) {
      if (model.task === 'embedding') {
        throw invalid('fallbackModel', 'Vectors of two models cannot be mixed: no fallback here');
      }
      const { task, fallbackProviderId, fallbackModel } = model;
      await this.#assertFits(task, fallbackProviderId, fallbackModel, 'fallbackModel');
    }
    const before = (await config.taskModel(model.task)) ?? {};
    await config.saveTaskModel(model, clock.now());
    await audit.record(
      actor,
      'llm_task.updated',
      { kind: 'llm_task' },
      { task: model.task, ...diffOf({ ...before }, { ...model }) },
    );
    return model;
  }

  /** Removes the model of a task, which then stops working. */
  async removeTaskModel(actor: AuditActor, task: LlmTask): Promise<void> {
    await this.#deps.config.deleteTaskModel(task);
    await this.#deps.audit.record(actor, 'llm_task.removed', { kind: 'llm_task' }, { task });
  }

  async #assertFits(task: LlmTask, providerId: ID, model: string, field: string): Promise<void> {
    const provider = await this.#provider(providerId);
    const capabilities =
      provider.capabilities?.[model] ??
      (await this.testModel(providerId, model, task === 'embedding'));
    const missing = NEEDS[task].filter((need) => !capabilities[need]);
    if (missing.length === 0) return;
    // A model without the parallel calls still works, one call after the other
    if (missing.every((need) => need === 'parallelTools')) return;
    throw invalid(field, `This model lacks what the task needs: ${missing.join(', ')}`);
  }

  async #choice(
    task: LlmTask,
    providerId: ID,
    model: string,
    prices: ModelChoice['prices'],
  ): Promise<ModelChoice> {
    return { task, provider: this.#configOf(await this.#provider(providerId)), model, prices };
  }

  async #provider(id: ID): Promise<StoredLlmProvider> {
    const provider = await this.#deps.config.findProvider(id);
    if (!provider) throw notFound('LLM provider');
    return provider;
  }

  #configOf(provider: StoredLlmProvider): LlmProviderConfig {
    const { id, name, kind, baseUrl, apiStyle, apiKeyEncrypted } = provider;
    const apiKey = apiKeyEncrypted
      ? this.#deps.box.open(apiKeyEncrypted, keyContext(id)).toString()
      : null;
    return { id, name, kind, baseUrl, apiStyle, apiKey };
  }
}

/** Context the key of a provider is sealed with. */
function keyContext(id: ID): string {
  return `llm_providers.api_key_encrypted:${id}`;
}

function assertStyle(kind: 'openai' | 'anthropic', style: string | null | undefined): void {
  if (kind === 'anthropic' && style) {
    throw invalid('apiStyle', 'Only an OpenAI-compatible provider has an API style');
  }
}

/** Accepts the HTTP address of a provider, a local server included. */
function assertUrl(value: string): string {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.search) {
    throw invalid('baseUrl', 'An HTTP or HTTPS address is needed');
  }
  return url.href.replace(/\/$/, '');
}
