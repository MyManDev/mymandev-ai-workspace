import type {
  AgentView,
  ProjectRepositoryView,
  ProviderConnectionView,
} from "../shared/ipc-contract.ts";
import { numberedNames } from "../shared/numbered-names.ts";
import { PROVIDER_KIND_NAMES } from "./provider-connection-view.ts";

// The names of repositories, agents, and provider connections are not
// unique. Where the person chooses one of them or confirms the choice,
// two with the same name must not read the same.

/**
 * What to call each of a project's repositories, by its ID. The run form,
 * the permission screen, and the Repositories panel take their labels from
 * here, over every registered repository of the project and not only those
 * that they offer, so that one label means the same repository on all of
 * them (the Project Manager's decision of 2026-12-24).
 */
export function repositoryLabels(
  repositories: readonly ProjectRepositoryView[],
): ReadonlyMap<string, string> {
  return numberedNames(
    repositories.map(({ repositoryId, name }) => ({ id: repositoryId, name })),
  );
}

/**
 * What to call each of the account's own agents among a project's
 * `agents`, by its ID, in the run form and on the permission screen. All of
 * the own ones count, also those not offered, so a number does not move
 * when an agent is disabled.
 */
export function ownAgentLabels(
  agents: readonly AgentView[],
): ReadonlyMap<string, string> {
  return numberedNames(agents.filter((agent) => agent.ownedByMe));
}

/**
 * What to call each of this device's provider connections, by its ID, in
 * the run form and on the permission screen: "label (provider)", because
 * the provider is where a run may send a repository's content. A number
 * follows only when both repeat.
 */
export function connectionLabels(
  connections: readonly ProviderConnectionView[],
): ReadonlyMap<string, string> {
  return numberedNames(
    connections.map(({ id, kind, label }) => ({
      id,
      name: `${label} (${PROVIDER_KIND_NAMES[kind]})`,
    })),
  );
}
