import type { ID } from '../ids.ts';
import type { Audience } from '../principal.ts';
import type { AgentProfile, AgentProfileInput } from '../profile.ts';
import type { SimulationCase, SimulationResult } from '../simulation.ts';
import type { Topic } from '../topic.ts';

export interface ProfileRepository {
  /** The version in use for an audience, if any. */
  published(audience: Audience): Promise<AgentProfile | null>;
  find(versionId: ID): Promise<AgentProfile | null>;
  versions(audience: Audience): Promise<AgentProfile[]>;
  /** Saves a new version, and the profile of the audience with the first one. */
  insert(
    audience: Audience,
    input: AgentProfileInput,
    createdBy: ID | null,
    now: Date,
  ): Promise<ID>;
  publish(profile: AgentProfile, now: Date): Promise<void>;
}

export interface TopicRepository {
  list(): Promise<Topic[]>;
  insert(topic: Topic): Promise<void>;
  update(id: ID, changes: Partial<Topic>): Promise<void>;
  /** Moves the tickets of a topic to another one. */
  moveTickets(from: ID, to: ID): Promise<void>;
}

export interface SimulationRepository {
  cases(audience?: Audience): Promise<SimulationCase[]>;
  find(id: ID): Promise<SimulationCase | null>;
  save(simulation: SimulationCase, createdBy: ID | null): Promise<void>;
  delete(id: ID): Promise<void>;
  addResult(result: SimulationResult): Promise<void>;
  results(profileVersionId: ID): Promise<SimulationResult[]>;
}
