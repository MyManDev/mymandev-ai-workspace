import { PROVIDER_KINDS } from "@mymandev/protocol";
import { expect, test } from "vitest";
import { CHECK_PROVIDER_CONNECTION_REFUSALS } from "../../shared/ipc-contract.ts";
import {
  type CheckProviderKey,
  createProviderKeyCheckRegistry,
  PROVIDER_CHECK_VERDICTS,
  PROVIDER_KEY_CHECK_ABORTED,
  PROVIDER_KEY_CHECK_REFUSALS,
  providerCheckVerdict,
  providerKeyCheckRefused,
  type ProviderKeyCheckTarget,
} from "./key-check.ts";

// The seam between the provider connection service and each kind's own key
// check (#32): one answer of a closed vocabulary, never a key and never the
// provider's own text.

const CONNECTION = "0192f0a0-7b3c-7d4e-8f50-000000000101";

function target(kind: string): ProviderKeyCheckTarget {
  return {
    providerConnectionId: CONNECTION,
    kind: kind as ProviderKeyCheckTarget["kind"],
  };
}

test("an answer is a verdict, a refusal, or aborted, each frozen and of its closed list", () => {
  expect([...PROVIDER_CHECK_VERDICTS]).toEqual([
    "accepted",
    "key_refused",
    "billing_problem",
    "model_refused",
    "failed",
  ]);
  expect(Object.isFrozen(PROVIDER_CHECK_VERDICTS)).toBe(true);
  expect(Object.isFrozen(PROVIDER_KEY_CHECK_REFUSALS)).toBe(true);
  expect(PROVIDER_KEY_CHECK_ABORTED).toEqual({ answer: "aborted" });
  expect(Object.isFrozen(PROVIDER_KEY_CHECK_ABORTED)).toBe(true);
  for (const verdict of PROVIDER_CHECK_VERDICTS) {
    // A verdict carries the model that the request named, or null for a
    // kind with no model to choose.
    const answer = providerCheckVerdict(verdict, "claude-sonnet-5-5");
    expect(answer).toEqual({
      answer: "verdict",
      verdict,
      model: "claude-sonnet-5-5",
    });
    expect(Object.isFrozen(answer)).toBe(true);
    expect(providerCheckVerdict(verdict, null)).toEqual({
      answer: "verdict",
      verdict,
      model: null,
    });
  }
  for (const reason of PROVIDER_KEY_CHECK_REFUSALS) {
    const answer = providerKeyCheckRefused(reason);
    expect(answer).toEqual({ answer: "refused", reason });
    expect(Object.isFrozen(answer)).toBe(true);
  }
  // Every reason an adapter can give is a refusal the renderer knows: the
  // service passes it on without translating it.
  for (const reason of PROVIDER_KEY_CHECK_REFUSALS) {
    expect(
      (CHECK_PROVIDER_CONNECTION_REFUSALS as readonly string[]).includes(
        reason,
      ),
      reason,
    ).toBe(true);
  }
});

test("the registry sends the check of the target's kind, with the target and the signal", async () => {
  const calls: string[] = [];
  const signal = new AbortController().signal;
  const check = createProviderKeyCheckRegistry({
    claude: (value, given) => {
      calls.push(`claude:${value.providerConnectionId}`);
      expect(given).toBe(signal);
      return Promise.resolve(
        providerCheckVerdict("accepted", "claude-sonnet-5-5"),
      );
    },
    codex: (value, given) => {
      calls.push(`codex:${value.providerConnectionId}`);
      expect(given).toBe(signal);
      return Promise.resolve(
        providerCheckVerdict("key_refused", "gpt-6.2-sol"),
      );
    },
  });
  expect(await check(target("claude"), signal)).toEqual({
    answer: "verdict",
    verdict: "accepted",
    model: "claude-sonnet-5-5",
  });
  expect(await check(target("codex"), signal)).toEqual({
    answer: "verdict",
    verdict: "key_refused",
    model: "gpt-6.2-sol",
  });
  expect(calls).toEqual([`claude:${CONNECTION}`, `codex:${CONNECTION}`]);
});

test("a kind with no adapter is unsupported, and no property of Object's prototype answers for one", async () => {
  const signal = new AbortController().signal;
  const check = createProviderKeyCheckRegistry({
    claude: () => Promise.resolve(providerCheckVerdict("accepted", null)),
  });
  const unsupported = { answer: "refused", reason: "unsupported" };
  for (const kind of [
    ...PROVIDER_KINDS.filter((value) => value !== "claude"),
    "",
    "constructor",
    "toString",
    "__proto__",
    "hasOwnProperty",
  ]) {
    expect(await check(target(kind), signal), kind).toEqual(unsupported);
  }
});

test("an adapter that rejects is left to reject: its error never becomes a verdict", async () => {
  const signal = new AbortController().signal;
  const failing: CheckProviderKey = () =>
    Promise.reject(new Error("401 invalid x-api-key"));
  const check = createProviderKeyCheckRegistry({ claude: failing });
  await expect(check(target("claude"), signal)).rejects.toThrow(
    "401 invalid x-api-key",
  );
});
