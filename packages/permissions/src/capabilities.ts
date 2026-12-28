import type {
  Capability,
  CAPABILITY_SCOPE as PROTOCOL_CAPABILITY_SCOPE,
  GRANT_SCOPE_KINDS as PROTOCOL_GRANT_SCOPE_KINDS,
} from "@mymandev/protocol";

// This module is also the subpath `@mymandev/permissions/capabilities`, which
// the desktop renderer imports. It imports no value, only types, so that it
// never evaluates a schema, a check, zod, or `@mymandev/protocol`.
//
// Since #75 the scope vocabulary is defined in `@mymandev/protocol`, because a
// whole grant travels on the wire. The scope types are re-exported from
// there. The two scope constants cannot be: re-exporting a value would import
// one. They are copies, which `satisfies` holds equal to the protocol's, so
// that a difference does not compile, and a test compares them; "Choices and
// their alternatives" in the protocol README says why.

export type {
  GrantScopeKind,
  ProviderConnectionCapability,
  RepositoryCapability,
} from "@mymandev/protocol";

/**
 * The kinds of scope a grant can name. Every capability has exactly one scope
 * kind, and a grant names exactly one scope of that kind. A copy of the
 * protocol's `GRANT_SCOPE_KINDS`, held equal by the type checker.
 */
export const GRANT_SCOPE_KINDS = Object.freeze([
  "repository",
  "provider_connection",
] as const satisfies typeof PROTOCOL_GRANT_SCOPE_KINDS);

/**
 * The scope kind of every capability (ADR 0015). `provider.use` is scoped to
 * one provider connection on the agent's host device; every other capability
 * is scoped to one repository. It relates a capability to a scope kind, never
 * to another capability. A copy of the protocol's `CAPABILITY_SCOPE`, held
 * equal by the type checker: a new capability, or another scope kind there,
 * does not compile until this copy says the same. The schemas and the checks
 * are built from the protocol's map, never from this copy.
 */
export const CAPABILITY_SCOPE = Object.freeze({
  "repo.read": "repository",
  "repo.write": "repository",
  "terminal.execute": "repository",
  "git.commit": "repository",
  "git.push": "repository",
  "provider.use": "provider_connection",
} as const satisfies typeof PROTOCOL_CAPABILITY_SCOPE);

/** The risk labels. They are labels, not an ordered level. */
export const CAPABILITY_RISKS = Object.freeze(["standard", "highest"] as const);
/** One risk label: `"standard"` or `"highest"`. It is not an ordered level. */
export type CapabilityRisk = (typeof CAPABILITY_RISKS)[number];

/**
 * The risk label of every capability, for presentation and confirmation only
 * (ADR 0015). `terminal.execute` is the only highest-risk capability, because
 * a shell runs as the person on the host device and can, for example, run
 * `git commit` and `git push`. No check reads this table, and it is not an
 * ordered level: nothing is inferred from it. A new capability does not
 * compile until it is classified here.
 */
export const CAPABILITY_RISK = Object.freeze({
  "repo.read": "standard",
  "repo.write": "standard",
  "terminal.execute": "highest",
  "git.commit": "standard",
  "git.push": "standard",
  "provider.use": "standard",
} as const satisfies Record<Capability, CapabilityRisk>);

/**
 * Whether an allowed action of the capability changes the device (ADR 0015,
 * and the Project Manager decision of 2026-12-07 that such an action is
 * recorded on the device before it happens): a write, a commit, a push, and
 * a shell do, a read does not, and `provider.use` sends a prompt to a
 * provider from the device and changes nothing on it. A yes or no of each
 * capability on its own, never a relation to another capability, and no
 * check reads it: the tool registry reads it to refuse a tool of a mutating
 * capability that declares no subject for the record written before its
 * action (`createToolRegistry` in the desktop's `tools/tool-dispatcher.ts`).
 * A yes or no, not a label, because there is nothing between the two: an
 * action either changes the device or it does not. A new capability does not
 * compile until it is classified here, as the risk table holds it.
 */
export const CAPABILITY_MUTATES = Object.freeze({
  "repo.read": false,
  "repo.write": true,
  "terminal.execute": true,
  "git.commit": true,
  "git.push": true,
  "provider.use": false,
} as const satisfies Record<Capability, boolean>);

/**
 * A capability whose allowed action changes the device, as
 * `CAPABILITY_MUTATES` marks it: `repo.write`, `git.commit`, `git.push`, or
 * `terminal.execute`.
 */
export type MutatingCapability = {
  [K in Capability]: (typeof CAPABILITY_MUTATES)[K] extends true ? K : never;
}[Capability];

/**
 * The capabilities that `CAPABILITY_MUTATES` marks, derived from that table,
 * so that the two can never say different things. `Object.keys` loses the
 * literal types of the table's keys, which the cast gives back.
 */
export const MUTATING_CAPABILITIES: ReadonlySet<Capability> = new Set(
  (Object.keys(CAPABILITY_MUTATES) as Capability[]).filter(
    (capability) => CAPABILITY_MUTATES[capability],
  ),
);
