// The hardening of every request that a provider adapter sends (#30, #31):
// the options of each request, the wait for its whole answer, and the
// Electron session that only those requests use. One copy, so that every
// provider adapter sends its requests the same way; a second copy would be a
// second place where a redirect, a session's credentials, or a cache can come
// back.
//
// This module offers the hardening; it does not impose it. Both of its
// producers, `providerSessionFetch` and `providerFetchFrom`, return a `fetch`
// that is not hardened yet. `withProviderRequestOptions` is what puts
// `PROVIDER_REQUEST_OPTIONS` over whatever a provider SDK or its caller set,
// so that no redirect is followed, no cookie or other credential of a session
// goes with the request, and no cache is read or written. Each adapter's
// client factory must apply it last, over the `fetch` it was given and over
// the global `fetch` it falls back to, as the Claude adapter's does
// (`claude-client.ts`). A factory that takes a `fetch` from here and leaves
// that call out sends its provider's requests unhardened, and no type and no
// lint rule would catch it, so `provider-request.test.ts` holds each client
// module it names to the call. An adapter's client module belongs next to that
// test and is called `<provider>-client.ts`; both that guard and the import
// boundary of `eslint.config.mjs` read that shape, so a module placed or named
// otherwise is covered by neither. `withWholeAnswer` is offered in the same
// way, and the same guard holds each client module to it.
//
// In production the `fetch` is the one of an in-memory Electron session that
// only the requests to the provider use (`providerSessionFetch`), never the
// default session's.
//
// Nothing here knows a provider. A `fetch` is typed as `ProviderFetch`, the
// shape that a provider SDK's option takes, and each adapter checks the
// hand-off against its own SDK's type where it builds the client (the Claude
// adapter's `ClaudeFetch`, `claude-client.ts`). This module must not import a
// provider SDK.

/**
 * A `fetch` as a provider SDK's option takes it, written here rather than
 * derived from an SDK: this module imports none. Each adapter keeps its own
 * type derived from its SDK and passes a `ProviderFetch` to the client it
 * builds, so the compiler checks that hand-off against the SDK's own option.
 */
export type ProviderFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/**
 * The options of every request to the provider, set over the SDK's and its
 * caller's, as the API calls of the device session set them
 * (`session/api-call.ts`): a redirect fails the request instead of taking
 * the key to another URL, no cookie or HTTP authentication of a session
 * goes with it (and a `401` asks for no login), and nothing is read from or
 * written to a cache.
 */
export const PROVIDER_REQUEST_OPTIONS = Object.freeze({
  redirect: "error",
  credentials: "omit",
  cache: "no-store",
} as const satisfies RequestInit);

/** `fetch` with `PROVIDER_REQUEST_OPTIONS` over the options of each request. */
export function withProviderRequestOptions(
  fetch: ProviderFetch,
): ProviderFetch {
  return (input, init) =>
    fetch(input, { ...init, ...PROVIDER_REQUEST_OPTIONS });
}

/**
 * `fetch` that resolves only once the whole body of the answer is here, so
 * that the time limit of a provider SDK covers the body as well. An SDK stops
 * its timer when its `fetch` resolves, which is at the headers, so that an
 * answer whose body then stalls could be waited for without an end. With this
 * `fetch`, the SDK's own timer, abort, and retries hold until the body is
 * here, and nothing here adds a timer or a listener. Only for requests that
 * are not streamed.
 *
 * The answer is the one of the given `fetch`, with its body still to be read:
 * what is read here is a clone. When its body fails without an abort:
 *
 * - A good answer rejects with that failure, as a `fetch` does whose
 *   connection is lost before the headers. The SDK then sends the request
 *   again as often as after any lost connection, and says at the end that
 *   the connection failed. Left to itself, the Anthropic SDK does so only
 *   for a `TypeError`, which Electron's `fetch` does not give here, and the
 *   OpenAI SDK never. An answer that was produced and lost is produced, and
 *   may be paid, again (default until the Project Manager decides, #450).
 * - A good answer that forbids another attempt (`x-should-retry: false`,
 *   which both SDKs obey for a refusal) is returned, and fails again where
 *   the SDK reads it, which then sends nothing again.
 * - A refusal keeps its status and its headers but loses its body: an SDK
 *   cancels the body of a refusal before it sends the request again, and a
 *   failed body cannot be cancelled. So the SDK decides by the status.
 *
 * A refusal is waited for as well, also one after which the SDK sends the
 * request again: when its body stalls, the next attempt starts only once the
 * time limit of this one has ended.
 */
export function withWholeAnswer(fetch: ProviderFetch): ProviderFetch {
  return async (input, init) => {
    const response = await fetch(input, init);
    try {
      await response.clone().arrayBuffer();
    } catch (error) {
      init?.signal?.throwIfAborted();
      if (!response.ok) {
        return new Response(null, response);
      }
      if (response.headers.get("x-should-retry") !== "false") {
        throw error;
      }
    }
    init?.signal?.throwIfAborted();
    return response;
  };
}

/**
 * The partition of the Electron session that only the requests to the
 * provider use. It has no `persist:` prefix, so the session lives in memory
 * only: none of its cookies, cache, or HTTP authentication reaches the disk
 * or any other session, and the default session's never reach it. Like the
 * default session, it is given no proxy configuration (no `setProxy`), so
 * Electron takes the proxy settings of the operating system for it, unless
 * a command-line switch sets a proxy (Electron's `ProxyConfig`), which the
 * application never does.
 */
export const PROVIDER_SESSION_PARTITION = "mymandev-provider-requests";

/** The part of an Electron `Session` that `providerSessionFetch` uses. */
export interface ProviderSession {
  readonly fetch: TextResourceFetch;
}

/**
 * The `fetch` of the provider requests' session: `fromPartition` (Electron's
 * `session.fromPartition`) is called with `PROVIDER_SESSION_PARTITION` at
 * the first request, never before, because Electron gives a session only
 * once the application is ready, and its session is then kept for every
 * later request.
 */
export function providerSessionFetch(
  fromPartition: (partition: string) => ProviderSession,
): TextResourceFetch {
  let held: ProviderSession | null = null;
  return (input, init) => {
    held ??= fromPartition(PROVIDER_SESSION_PARTITION);
    return held.fetch(input, init);
  };
}

/**
 * A `fetch` that takes its resource as text or a `Request` only, such as
 * Electron's `net.fetch`, whose type does not take a `URL`.
 */
export type TextResourceFetch = (
  input: string | Request,
  init?: RequestInit,
) => Promise<Response>;

/**
 * A provider SDK's `fetch` from `fetch`: a `URL` goes to it as its `href`,
 * every other resource and `init` as they are. The SDK builds each request's
 * URL as text, so this changes the type only.
 */
export function providerFetchFrom(fetch: TextResourceFetch): ProviderFetch {
  return (input, init) =>
    fetch(input instanceof URL ? input.href : input, init);
}
