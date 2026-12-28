import type {
  AgentView,
  ProjectRepositoryView,
  ProviderConnectionView,
} from "../shared/ipc-contract.ts";
import { numberedNames } from "../shared/numbered-names.ts";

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
 * `agents`, by its ID, in the run form, on the permission screen, and in the
 * agent panel. All of the own ones count, also those not offered, so a
 * number does not move when an agent is disabled. The main process counts
 * them the same way for the Decisions screen, which gets no agent ID
 * (`agentLabel`).
 */
export function ownAgentLabels(
  agents: readonly AgentView[],
): ReadonlyMap<string, string> {
  return numberedNames(agents.filter((agent) => agent.ownedByMe));
}

/** The names of the providers. */
export const PROVIDER_KIND_NAMES: Readonly<
  Record<ProviderConnectionView["kind"], string>
> = Object.freeze({
  claude: "Claude",
  codex: "Codex",
});

/**
 * A provider connection's name before any number: "label (provider)",
 * because the provider is where a run may send a repository's content.
 */
export function connectionName({
  kind,
  label,
}: ProviderConnectionView): string {
  return `${label} (${PROVIDER_KIND_NAMES[kind]})`;
}

/**
 * What to call each of this device's provider connections, by its ID, in
 * the run form, on the permission screen, and, where a number applies, in
 * the Account screen's AI providers section: its name (`connectionName`),
 * with a number only when its label and its provider both repeat.
 */
export function connectionLabels(
  connections: readonly ProviderConnectionView[],
): ReadonlyMap<string, string> {
  return numberedNames(
    connections.map((connection) => ({
      id: connection.id,
      name: connectionName(connection),
    })),
  );
}
