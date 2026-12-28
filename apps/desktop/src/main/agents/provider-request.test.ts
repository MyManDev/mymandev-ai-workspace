// The tests of the provider-neutral request hardening (`provider-request.ts`),
// on its own surface rather than through a provider's client: the `fetch`
// adapter of a session, and the in-memory partition that only the requests to
// the provider use. The Claude adapter's tests cover the same hardening as the
// SDK's client applies it (`claude-client.test.ts`), and they stay as they
// are; these are the tests of the one copy that every provider adapter calls.
import { readdirSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { expect, test } from "vitest";
import {
  PROVIDER_SESSION_PARTITION,
  providerFetchFrom,
  providerSessionFetch,
  withWholeAnswer,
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

test("withWholeAnswer resolves with the answer of its fetch only once the whole body is here, and leaves the body to be read", async () => {
  const body = new TransformStream<Uint8Array, Uint8Array>();
  const writer = body.writable.getWriter();
  const answer = new Response(body.readable, {
    status: 429,
    headers: { "retry-after": "1" },
  });
  const calls: unknown[][] = [];
  const fetch = withWholeAnswer(async (...request) => {
    calls.push(request);
    return answer;
  });
  const init: RequestInit = { signal: new AbortController().signal };
  let resolved = false;
  const waiting = fetch(`${ORIGIN}/v1/messages`, init).then((response) => {
    resolved = true;
    return response;
  });
  await writer.write(new TextEncoder().encode("one "));
  // The stream's own steps are microtasks, so none is left after this.
  await new Promise((resolve) => setImmediate(resolve));
  expect(resolved).toBe(false);
  await writer.write(new TextEncoder().encode("two"));
  await writer.close();
  const response = await waiting;
  expect(response).toBe(answer);
  await expect(response.text()).resolves.toBe("one two");
  expect(calls).toEqual([[`${ORIGIN}/v1/messages`, init]]);
});

test("withWholeAnswer rejects with the reason of an abort while the body is on its way, also for a body that Electron builds from a Node.js stream", async () => {
  for (const kind of ["fetch", "electron"]) {
    const controller = new AbortController();
    const { signal } = controller;
    const fetch = withWholeAnswer(async () => {
      if (kind === "electron") {
        // Electron's session destroys the stream of its answer on an abort,
        // without an error.
        const stream = new Readable({ read: () => undefined });
        stream.push("{");
        signal.addEventListener("abort", () => stream.destroy());
        return new Response(Readable.toWeb(stream) as ReadableStream);
      }
      return new Response(
        new ReadableStream({
          start: (body) => {
            signal.addEventListener("abort", () => body.error(signal.reason));
          },
        }),
      );
    });
    const waiting = fetch(ORIGIN, { signal });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(waiting, kind).rejects.toBe(signal.reason);
  }
});

test("withWholeAnswer rejects with the failure of a good answer's body, as a fetch whose connection is lost, unless the answer forbids another attempt, and returns a refusal without that body", async () => {
  const lost = new Error("net::ERR_CONNECTION_RESET");
  const failing = (status: number, headers: Record<string, string> = {}) =>
    withWholeAnswer(
      async () =>
        new Response(
          new ReadableStream({
            start: (body) => {
              body.error(lost);
            },
          }),
          {
            status,
            statusText: "text",
            headers: { "retry-after": "1", ...headers },
          },
        ),
    )(ORIGIN, { signal: new AbortController().signal });

  await expect(failing(200)).rejects.toBe(lost);
  await expect(failing(200, { "x-should-retry": "true" })).rejects.toBe(lost);

  const final = await failing(200, { "x-should-retry": "false" });
  expect(final.status).toBe(200);
  await expect(final.text()).rejects.toBe(lost);

  const refusal = await failing(503);
  expect(refusal.status).toBe(503);
  expect(refusal.statusText).toBe("text");
  expect(refusal.headers.get("retry-after")).toBe("1");
  await expect(refusal.text()).resolves.toBe("");
});

// The hardening is shared, not imposed: `providerSessionFetch` and
// `providerFetchFrom` both return a `fetch` that is not hardened yet, and a
// client factory that leaves `withProviderRequestOptions` out sends its
// provider's requests with redirects followed, a session's credentials
// attached, and a cache in use, and one that leaves `withWholeAnswer` out
// waits for a stalled answer without a limit. No type and no lint rule
// catches that omission, so this guard reads the source instead.
//
// It reads the modules it names, not every module it could find. A guard that
// took whatever matched a name shape would cover a new adapter only by luck:
// the one case it exists for, an adapter that leaves the call out, is also the
// case where a module placed or named differently matches nothing and the
// guard passes on the modules it already had. Naming them means an adapter
// cannot be added without this list being changed, which is the moment to look
// at it. Keep a client module next to this one and call it
// `<provider>-client.ts`: the import boundary of `eslint.config.mjs` reads the
// same shape.
const CLIENT_MODULES = ["claude-client.ts", "codex-client.ts"];

test("every provider client module applies the request hardening and the wait for the whole answer to the fetch it builds its client with", () => {
  const here = new URL(".", import.meta.url);
  const found = readdirSync(here, { encoding: "utf8" })
    .filter((name) => name.endsWith("-client.ts"))
    .sort();
  expect(found).toEqual(CLIENT_MODULES);
  for (const name of CLIENT_MODULES) {
    const source = readFileSync(new URL(name, here), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    expect(
      /\bwithProviderRequestOptions\(/.test(source),
      `${name} must wrap its fetch in withProviderRequestOptions`,
    ).toBe(true);
    expect(
      /\bwithWholeAnswer\(/.test(source),
      `${name} must wrap its fetch in withWholeAnswer`,
    ).toBe(true);
  }
});
