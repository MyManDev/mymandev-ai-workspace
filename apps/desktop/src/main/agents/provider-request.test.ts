// The tests of the provider-neutral request hardening (`provider-request.ts`),
// on its own surface rather than through a provider's client: the `fetch`
// adapter of a session, and the in-memory partition that only the requests to
// the provider use. The Claude adapter's tests cover the same hardening as the
// SDK's client applies it (`claude-client.test.ts`), and they stay as they
// are; these are the tests of the one copy that every provider adapter calls.
import { expect, test } from "vitest";
import { ANTHROPIC_API_ORIGIN } from "./claude-client.ts";
import {
  PROVIDER_SESSION_PARTITION,
  providerFetchFrom,
  providerSessionFetch,
  type ProviderSession,
  type TextResourceFetch,
} from "./provider-request.ts";

test("providerFetchFrom passes a URL as its href, and every other resource and the request's options as they are", async () => {
  const calls: { input: string | Request; init: RequestInit | undefined }[] =
    [];
  const textFetch: TextResourceFetch = async (input, init) => {
    calls.push({ input, init });
    return new Response("{}");
  };
  const fetch = providerFetchFrom(textFetch);
  const init: RequestInit = { method: "POST", body: "{}" };
  const request = new Request(`${ANTHROPIC_API_ORIGIN}/v1/models`);
  await fetch(new URL(`${ANTHROPIC_API_ORIGIN}/v1/messages?beta=true`), init);
  await fetch(`${ANTHROPIC_API_ORIGIN}/v1/messages`, init);
  await fetch(request);
  expect(calls).toHaveLength(3);
  expect(calls[0]?.input).toBe(`${ANTHROPIC_API_ORIGIN}/v1/messages?beta=true`);
  expect(calls[0]?.init).toBe(init);
  expect(calls[1]?.input).toBe(`${ANTHROPIC_API_ORIGIN}/v1/messages`);
  expect(calls[1]?.init).toBe(init);
  expect(calls[2]?.input).toBe(request);
  expect(calls[2]?.init).toBeUndefined();
});

test("the provider requests' session is an in-memory partition of its own, taken once at the first request, and its fetch sends every request", async () => {
  expect(PROVIDER_SESSION_PARTITION).not.toBe("");
  expect(PROVIDER_SESSION_PARTITION.startsWith("persist:")).toBe(false);
  const partitions: string[] = [];
  const calls: { input: string | Request; init: RequestInit | undefined }[] =
    [];
  const ses: ProviderSession = {
    fetch: async (input, init) => {
      calls.push({ input, init });
      return new Response("{}");
    },
  };
  const fetch = providerSessionFetch((partition) => {
    partitions.push(partition);
    return ses;
  });
  // Nothing is taken from Electron before the first request: it gives a
  // session only once the application is ready.
  expect(partitions).toEqual([]);
  const init: RequestInit = { method: "POST" };
  await fetch(`${ANTHROPIC_API_ORIGIN}/v1/messages`, init);
  await fetch(`${ANTHROPIC_API_ORIGIN}/v1/messages`);
  expect(partitions).toEqual([PROVIDER_SESSION_PARTITION]);
  expect(calls).toEqual([
    { input: `${ANTHROPIC_API_ORIGIN}/v1/messages`, init },
    { input: `${ANTHROPIC_API_ORIGIN}/v1/messages`, init: undefined },
  ]);
});
