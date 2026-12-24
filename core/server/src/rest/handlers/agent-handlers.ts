import type { AgentProfileService } from '../../app/agents/profile-service.ts';
import type { SimulationInput, SimulationService } from '../../app/agents/simulation-service.ts';
import { auditActor } from '../../app/tools/audit-service.ts';
import type { AgentProfileInput } from '../../domain/profile.ts';
import { requester } from '../access.ts';
import type { HandlersOf, Schemas } from '../types.ts';
import { agentView, simulationView } from '../views.ts';

/** Versions of the agents, and the simulations that guard them. */
export function agentHandlers({
  profiles,
  simulations,
}: {
  profiles: AgentProfileService;
  simulations: SimulationService;
}): HandlersOf<
  | 'listAgentVersions'
  | 'saveAgent'
  | 'getAgentVersion'
  | 'publishAgent'
  | 'listSimulationResults'
  | 'runSimulations'
  | 'listSimulations'
  | 'createSimulation'
  | 'updateSimulation'
  | 'deleteSimulation'
> {
  const caseOf = ({ customer, ...input }: Schemas['SimulationInput']): SimulationInput => ({
    ...input,
    customer: customer ?? undefined,
  });
  return {
    async listAgentVersions({ path }) {
      return { items: (await profiles.versions(path.audience)).map(agentView) };
    },
    async saveAgent(request) {
      const { path, body } = request;
      const actor = auditActor(requester(request));
      return agentView(await profiles.saveDraft(actor, path.audience, body as AgentProfileInput));
    },
    async getAgentVersion({ path }) {
      return agentView(await profiles.get(path.id));
    },
    async publishAgent(request) {
      const { path, body } = request;
      const actor = auditActor(requester(request));
      const { profile, results } = await profiles.publish(actor, path.id, body.override);
      return { version: agentView(profile), results };
    },
    async listSimulationResults({ path }) {
      return { items: await simulations.results(path.id) };
    },
    async runSimulations({ path, body }) {
      return { items: await simulations.run(path.id, body.caseIds) };
    },
    async listSimulations({ query }) {
      return { items: (await simulations.list(query.audience)).map(simulationView) };
    },
    async createSimulation(request) {
      const actor = auditActor(requester(request));
      return simulationView(await simulations.save(actor, null, caseOf(request.body)));
    },
    async updateSimulation(request) {
      const { path, body } = request;
      const actor = auditActor(requester(request));
      return simulationView(await simulations.save(actor, path.id, caseOf(body)));
    },
    deleteSimulation: (request) =>
      simulations.delete(auditActor(requester(request)), request.path.id),
  };
}
