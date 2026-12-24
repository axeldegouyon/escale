import type { ID } from '../ids.ts';
import type { LlmCapabilities, LlmTask } from './llm.ts';

/** A provider as an administrator saved it. */
export interface StoredLlmProvider {
  id: ID;
  name: string;
  kind: 'openai' | 'anthropic';
  baseUrl: string;
  apiStyle: 'responses' | 'chat_completions' | null;
  apiKeyEncrypted: Buffer | null;
  dpaUrl: string | null;
  /** What each tested model can do. */
  capabilities: Record<string, LlmCapabilities> | null;
  testedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TaskModel {
  task: LlmTask;
  providerId: ID;
  model: string;
  /** Prices in micros per million tokens. */
  inputPriceMicros: number | null;
  outputPriceMicros: number | null;
  fallbackProviderId: ID | null;
  fallbackModel: string | null;
  fallbackInputPriceMicros: number | null;
  fallbackOutputPriceMicros: number | null;
}

export interface LlmUsageRow {
  day: string;
  task: string;
  provider: string;
  model: string;
  principalKind: string;
  calls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  costMicros: number;
}

export interface LlmConfigRepository {
  providers(): Promise<StoredLlmProvider[]>;
  findProvider(id: ID): Promise<StoredLlmProvider | null>;
  insertProvider(
    provider: Omit<StoredLlmProvider, 'capabilities' | 'testedAt' | 'createdAt' | 'updatedAt'>,
    now: Date,
  ): Promise<void>;
  updateProvider(id: ID, changes: Partial<StoredLlmProvider>, now: Date): Promise<void>;
  deleteProvider(id: ID): Promise<void>;
  taskModels(): Promise<TaskModel[]>;
  taskModel(task: LlmTask): Promise<TaskModel | null>;
  saveTaskModel(model: TaskModel, now: Date): Promise<void>;
  deleteTaskModel(task: LlmTask): Promise<void>;
  addUsage(row: Omit<LlmUsageRow, 'day'>): Promise<void>;
  usage(from: string, to: string): Promise<LlmUsageRow[]>;
  /** Cost of the current month, in micros. */
  monthCost(): Promise<number>;
}
