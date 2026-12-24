import type {
  AgentView,
  ProjectRepositoryView,
  ProviderConnectionView,
} from "../shared/ipc-contract.ts";
import { PROVIDER_KIND_NAMES } from "./provider-connection-view.ts";

// The names of repositories, agents, and provider connections are not
// unique. Where the person chooses one of them or confirms the choice,
// two with the same name must not read the same.

/**
 * What to call each of `items`, by its ID. A name that repeats gets a
 * number in the order of `items`, "web (1)" and "web (2)"; every other name
 * stays as it is. A number that would read like the name of another item is
 * left out: beside a repository named "web (1)", two named "web" are
 * "web (2)" and "web (3)". So no two items read the same, and a name shown
 * without a number of ours is exactly the item's name.
 *
 * The numbers follow the list, so one can move to another item when the
 * list changes; what the person confirmed must then be shown again.
 */
export function numberedNames(
  items: readonly { readonly id: string; readonly name: string }[],
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const { name } of items) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const numbers = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const { id, name } of items) {
    let label = name;
    if ((counts.get(name) ?? 0) > 1) {
      let number = numbers.get(name) ?? 0;
      do {
        number += 1;
        label = `${name} (${String(number)})`;
      } while (counts.has(label));
      numbers.set(name, number);
    }
    labels.set(id, label);
  }
  return labels;
}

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
