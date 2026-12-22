// The tests of the provider-neutral request hardening (`provider-request.ts`),
// on its own surface rather than through a provider's client: the `fetch`
// adapter of a session, and the in-memory partition that only the requests to
// the provider use. The Claude adapter's tests cover the same hardening as the
// SDK's client applies it (`claude-client.test.ts`), and they stay as they
// are; these are the tests of the one copy that every provider adapter calls.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import {
  PROVIDER_SESSION_PARTITION,
  providerFetchFrom,
  providerSessionFetch,
  type ProviderSession,
  type TextResourceFetch,
} from "./provider-request.ts";

// A provider's own origin would make this the test of that provider: these
// tests are of the shared module, so the origin is a name that resolves
// nowhere and belongs to no provider.
const ORIGIN = "https://api.provider.invalid";

test("providerFetchFrom passes a URL as its href, and every other resource and the request's options as they are", async () => {
  const calls: { input: string | Request; init: RequestInit | undefined }[] =
    [];
  const textFetch: TextResourceFetch = async (input, init) => {
    calls.push({ input, init });
    return new Response("{}");
  };
  const fetch = providerFetchFrom(textFetch);
  const init: RequestInit = { method: "POST", body: "{}" };
  const request = new Request(`${ORIGIN}/v1/models`);
  await fetch(new URL(`${ORIGIN}/v1/messages?beta=true`), init);
  await fetch(`${ORIGIN}/v1/messages`, init);
  await fetch(request);
  expect(calls).toHaveLength(3);
  expect(calls[0]?.input).toBe(`${ORIGIN}/v1/messages?beta=true`);
  expect(calls[0]?.init).toBe(init);
  expect(calls[1]?.input).toBe(`${ORIGIN}/v1/messages`);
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
  await fetch(`${ORIGIN}/v1/messages`, init);
  await fetch(`${ORIGIN}/v1/messages`);
  expect(partitions).toEqual([PROVIDER_SESSION_PARTITION]);
  expect(calls).toEqual([
    { input: `${ORIGIN}/v1/messages`, init },
    { input: `${ORIGIN}/v1/messages`, init: undefined },
  ]);
});

// The hardening is shared, not imposed: `providerSessionFetch` and
// `providerFetchFrom` both return a `fetch` that is not hardened yet, and a
// client factory that leaves `withProviderRequestOptions` out sends its
// provider's requests with redirects followed, a session's credentials
// attached, and a cache in use. No type and no lint rule catches that
// omission, so this guard reads the source of every adapter's client module
// instead. It is why the next adapter cannot take a `fetch` from here and
// forget the call.
test("every provider client module applies the request hardening to the fetch it builds its client with", () => {
  const here = new URL(".", import.meta.url);
  const modules = readdirSync(here, { encoding: "utf8" }).filter(
    (name) => name.endsWith("-client.ts") && !name.endsWith(".test.ts"),
  );
  // A guard that matched nothing would pass while guarding nothing.
  expect(modules.length).toBeGreaterThan(0);
  for (const name of modules) {
    const source = readFileSync(new URL(name, here), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    expect(
      /\bwithProviderRequestOptions\(/.test(source),
      `${path.basename(name)} must wrap its fetch in withProviderRequestOptions`,
    ).toBe(true);
  }
});
