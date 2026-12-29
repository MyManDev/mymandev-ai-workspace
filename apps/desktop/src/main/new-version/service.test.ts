import { afterEach, expect, test, vi } from "vitest";
import type { ApiFetch } from "../session/api-call.ts";
import {
  CHECK_HEADERS,
  CHECK_INTERVAL_MS,
  CHECK_TIMEOUT_MS,
  createNewVersionService,
  FIRST_CHECK_DELAY_MS,
  LATEST_RELEASE_URL,
  MAX_RELEASE_ANSWER_BYTES,
  type NewVersionServiceDeps,
} from "./service.ts";

const INSTALLED = "1.1.0";

/** Timers on a clock that only the test moves. */
function fakeClock() {
  let now = 0;
  const timers = new Set<{ at: number; callback: () => void }>();
  return {
    schedule: (callback: () => void, delayMs: number) => {
      const timer = { at: now + delayMs, callback };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    pending: () => [...timers].map(({ at }) => at - now),
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers]
          .filter(({ at }) => at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (due === undefined) {
          break;
        }
        timers.delete(due);
        now = due.at;
        due.callback();
        await settle();
      }
      now = end;
      await settle();
    },
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function release(tag: unknown, change: Record<string, unknown> = {}): Response {
  return Response.json({
    tag_name: tag,
    draft: false,
    prerelease: false,
    html_url: "https://example.invalid/other-page",
    ...change,
  });
}

/** A `fetch` that waits until its request is aborted. */
const neverAnswers: ApiFetch = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () =>
      reject(new Error("The request was aborted.")),
    );
  });

function setUp(
  answer: ApiFetch,
  change: Partial<Omit<NewVersionServiceDeps, "fetch">> = {},
) {
  const clock = fakeClock();
  const requests: { url: string; init: RequestInit }[] = [];
  const opened: string[] = [];
  let answerNow = answer;
  const service = createNewVersionService({
    isPackaged: true,
    installedVersion: INSTALLED,
    fetch: (url, init) => {
      requests.push({ url, init });
      return answerNow(url, init);
    },
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve(true);
    },
    scheduleTimer: clock.schedule,
    ...change,
  });
  let changes = 0;
  const unlisten = service.onChange(() => {
    changes += 1;
  });
  return {
    service,
    clock,
    requests,
    opened,
    unlisten,
    changes: () => changes,
    answerWith(next: ApiFetch) {
      answerNow = next;
    },
  };
}

const answers =
  (make: () => Response): ApiFetch =>
  () =>
    Promise.resolve(make());

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("a newer release gives a notice shortly after the start, frozen, and reports it once", async () => {
  const { service, clock, requests, changes } = setUp(
    answers(() => release("v1.2.0")),
  );
  expect(clock.pending()).toEqual([]);
  service.start();
  service.start();
  expect(clock.pending()).toEqual([FIRST_CHECK_DELAY_MS]);
  await clock.advance(FIRST_CHECK_DELAY_MS - 1);
  expect(requests).toEqual([]);
  expect(service.notice()).toBeNull();

  await clock.advance(1);
  expect(requests).toHaveLength(1);
  expect(service.notice()).toEqual({
    availableVersion: "1.2.0",
    installedVersion: INSTALLED,
  });
  expect(Object.isFrozen(service.notice())).toBe(true);
  expect(Object.isFrozen(service)).toBe(true);
  expect(changes()).toBe(1);
});

test("the request goes to GitHub without credentials, a cache, a redirect, or the installed version", async () => {
  const { service, clock, requests } = setUp(
    answers(() => release("v1.2.0")),
    { installedVersion: "7.8.9" },
  );
  service.start();
  await clock.advance(FIRST_CHECK_DELAY_MS);
  const [request] = requests;
  expect(request?.url).toBe(
    "https://api.github.com/repos/MyManDev/mymandev-ai-workspace/releases/latest",
  );
  expect(request?.url).toBe(LATEST_RELEASE_URL);
  const { signal, ...init } = request?.init ?? {};
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(init).toEqual({
    method: "GET",
    headers: {
      accept: "application/vnd.github+json",
      "accept-language": "en",
      "user-agent": "MyManDev-AI-Workspace",
      "x-github-api-version": "2022-11-28",
    },
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
  });
  expect(Object.isFrozen(CHECK_HEADERS)).toBe(true);
  expect(JSON.stringify(request)).not.toContain("7.8.9");
});

test("the same version, an older one, and every answer without a checked release give no notice", async () => {
  const cases: Record<string, () => Response> = {
    same: () => release("v1.1.0"),
    older: () => release("v1.0.9"),
    "malformed tag": () => release("v1.2"),
    "tag without v": () => release("1.2.0"),
    "tag with a suffix": () => release("v1.2.0-rc.1"),
    draft: () => release("v1.2.0", { draft: true }),
    "pre-release": () => release("v1.2.0", { prerelease: true }),
    "not JSON": () => new Response("<html></html>"),
    empty: () => new Response(""),
    "not UTF-8": () => new Response(new Uint8Array([0xff, 0xfe])),
    "no release yet": () =>
      Response.json({ message: "Not Found" }, { status: 404 }),
    "rate limit with a release": () =>
      Response.json(
        { tag_name: "v1.2.0", draft: false, prerelease: false },
        { status: 403 },
      ),
    "server error": () => new Response("", { status: 503 }),
    "a redirect that was handed over": () =>
      Response.json(
        { tag_name: "v1.2.0", draft: false, prerelease: false },
        { status: 301, headers: { location: "https://example.invalid/" } },
      ),
    "another success": () =>
      Response.json(
        { tag_name: "v1.2.0", draft: false, prerelease: false },
        { status: 203 },
      ),
  };
  for (const [name, make] of Object.entries(cases)) {
    const { service, clock, requests, changes } = setUp(answers(make));
    service.start();
    await clock.advance(FIRST_CHECK_DELAY_MS);
    expect(requests, name).toHaveLength(1);
    expect(service.notice(), name).toBeNull();
    expect(changes(), name).toBe(0);
    // The next check still comes.
    expect(clock.pending(), name).toEqual([CHECK_INTERVAL_MS]);
  }
});

test("an answer beyond the limit is not read, with or without its declared length", async () => {
  const text = (size: number) =>
    JSON.stringify({
      tag_name: "v1.2.0",
      draft: false,
      prerelease: false,
      body: "",
    }).padEnd(size, " ");
  const streamed = (size: number) =>
    new Response(new Blob([text(size)]).stream());
  const declared = (size: number, length: number) =>
    new Response(text(size), { headers: { "content-length": String(length) } });
  for (const [make, shown] of [
    [() => streamed(MAX_RELEASE_ANSWER_BYTES), true],
    [() => streamed(MAX_RELEASE_ANSWER_BYTES + 1), false],
    [() => declared(200, MAX_RELEASE_ANSWER_BYTES + 1), false],
  ] as const) {
    const { service, clock } = setUp(answers(make));
    service.start();
    await clock.advance(FIRST_CHECK_DELAY_MS);
    expect(service.notice() !== null).toBe(shown);
  }
});

test("a network error, a refused redirect, a fetch that throws, and a body that breaks say nothing and are tried again after 24 hours", async () => {
  const printed = [
    vi.spyOn(console, "error"),
    vi.spyOn(console, "warn"),
    vi.spyOn(console, "info"),
    vi.spyOn(console, "log"),
  ];
  const broken: ApiFetch[] = [
    () => Promise.reject(new Error("net::ERR_INTERNET_DISCONNECTED")),
    () => Promise.reject(new TypeError("Redirect was cancelled")),
    () => {
      throw new Error("not ready");
    },
    answers(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new Error("connection lost"));
            },
          }),
        ),
    ),
  ];
  for (const fail of broken) {
    const { service, clock, requests, answerWith } = setUp(fail);
    service.start();
    await clock.advance(FIRST_CHECK_DELAY_MS);
    expect(requests).toHaveLength(1);
    expect(service.notice()).toBeNull();
    answerWith(answers(() => release("v1.2.0")));
    await clock.advance(CHECK_INTERVAL_MS - 1);
    expect(requests).toHaveLength(1);
    await clock.advance(1);
    expect(requests).toHaveLength(2);
    expect(service.notice()?.availableVersion).toBe("1.2.0");
  }
  for (const spy of printed) {
    expect(spy).not.toHaveBeenCalled();
  }
});

test("a check without an answer ends at its time limit, also while the body stalls", async () => {
  const stalls: ApiFetch = (_url, init) =>
    Promise.resolve(
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () =>
              controller.error(new Error("aborted")),
            );
          },
        }),
      ),
    );
  for (const answer of [neverAnswers, stalls]) {
    const { service, clock, requests } = setUp(answer);
    service.start();
    await clock.advance(FIRST_CHECK_DELAY_MS);
    const signal = requests[0]?.init.signal;
    await clock.advance(CHECK_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await clock.advance(1);
    expect(signal?.aborted).toBe(true);
    expect(service.notice()).toBeNull();
    expect(clock.pending()).toEqual([CHECK_INTERVAL_MS - CHECK_TIMEOUT_MS]);
  }
});

test("the checks go on every 24 hours, a failure keeps the notice, and a withdrawn release ends it", async () => {
  expect(CHECK_INTERVAL_MS).toBe(86_400_000);
  const { service, clock, requests, answerWith, changes } = setUp(
    answers(() => release("v1.2.0")),
  );
  service.start();
  await clock.advance(FIRST_CHECK_DELAY_MS);
  await clock.advance(CHECK_INTERVAL_MS);
  await clock.advance(CHECK_INTERVAL_MS);
  expect(requests).toHaveLength(3);
  expect(changes()).toBe(1);

  answerWith(() => Promise.reject(new Error("offline")));
  await clock.advance(CHECK_INTERVAL_MS);
  expect(service.notice()?.availableVersion).toBe("1.2.0");

  answerWith(answers(() => release("v1.1.0")));
  await clock.advance(CHECK_INTERVAL_MS);
  expect(requests).toHaveLength(5);
  expect(service.notice()).toBeNull();
  expect(changes()).toBe(2);
});

test("a hidden notice stays hidden for its version and an older one, and a still newer version shows again", async () => {
  const { service, clock, answerWith, changes } = setUp(
    answers(() => release("v1.3.0")),
  );
  expect(service.dismiss()).toBe(false);
  service.start();
  await clock.advance(FIRST_CHECK_DELAY_MS);
  expect(service.dismiss()).toBe(true);
  expect(service.dismiss()).toBe(false);
  expect(service.notice()).toBeNull();
  expect(changes()).toBe(2);

  await clock.advance(CHECK_INTERVAL_MS);
  expect(service.notice()).toBeNull();
  answerWith(answers(() => release("v1.2.0")));
  await clock.advance(CHECK_INTERVAL_MS);
  expect(service.notice()).toBeNull();
  answerWith(answers(() => release("v1.3.1")));
  await clock.advance(CHECK_INTERVAL_MS);
  expect(service.notice()?.availableVersion).toBe("1.3.1");
  expect(changes()).toBe(3);
});

test("a development run and an installed version of another form contact nothing", async () => {
  for (const change of [
    { isPackaged: false },
    { installedVersion: "1.1.0-dev" },
    { installedVersion: "v1.1.0" },
    { installedVersion: "" },
  ]) {
    const { service, clock, requests } = setUp(
      answers(() => release("v1.2.0")),
      change,
    );
    service.start();
    expect(clock.pending()).toEqual([]);
    await clock.advance(2 * CHECK_INTERVAL_MS);
    expect(requests).toEqual([]);
    expect(service.notice()).toBeNull();
  }
});

test("the page opens at the constant address of the shown version, never at one of the answer, and only while a notice shows", async () => {
  const { service, clock, opened } = setUp(answers(() => release("v1.2.0")));
  await expect(service.openPage()).resolves.toBe(false);
  service.start();
  await clock.advance(FIRST_CHECK_DELAY_MS);
  await expect(service.openPage()).resolves.toBe(true);
  expect(opened).toEqual([
    "https://github.com/MyManDev/mymandev-ai-workspace/releases/tag/v1.2.0",
  ]);
  service.dismiss();
  await expect(service.openPage()).resolves.toBe(false);
  expect(opened).toHaveLength(1);
});

test("a browser that does not open is answered with false", async () => {
  for (const openExternal of [
    () => Promise.resolve(false),
    () => Promise.reject(new Error("no browser")),
  ]) {
    const { service, clock } = setUp(
      answers(() => release("v1.2.0")),
      { openExternal },
    );
    service.start();
    await clock.advance(FIRST_CHECK_DELAY_MS);
    await expect(service.openPage()).resolves.toBe(false);
  }
});

test("close ends the waiting timer, and no check follows", async () => {
  for (const wait of [0, FIRST_CHECK_DELAY_MS]) {
    const { service, clock, requests } = setUp(
      answers(() => release("v1.2.0")),
    );
    service.start();
    await clock.advance(wait);
    const made = requests.length;
    service.close();
    service.close();
    service.start();
    expect(clock.pending()).toEqual([]);
    await clock.advance(2 * CHECK_INTERVAL_MS);
    expect(requests).toHaveLength(made);
  }
});

test("close before start plans nothing", () => {
  const { service, clock } = setUp(answers(() => release("v1.2.0")));
  service.close();
  service.start();
  expect(clock.pending()).toEqual([]);
});

test("close aborts a check that runs, and an answer that still comes changes nothing", async () => {
  const running = setUp(neverAnswers);
  running.service.start();
  await running.clock.advance(FIRST_CHECK_DELAY_MS);
  running.service.close();
  expect(running.requests[0]?.init.signal?.aborted).toBe(true);
  await settle();
  expect(running.clock.pending()).toEqual([]);

  let resolve: (response: Response) => void = () => undefined;
  const late = setUp(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  late.service.start();
  await late.clock.advance(FIRST_CHECK_DELAY_MS);
  late.service.close();
  resolve(release("v1.2.0"));
  await settle();
  expect(late.service.notice()).toBeNull();
  expect(late.changes()).toBe(0);
});

test("a listener that was removed hears nothing", async () => {
  const { service, clock, unlisten, changes } = setUp(
    answers(() => release("v1.2.0")),
  );
  unlisten();
  service.start();
  await clock.advance(FIRST_CHECK_DELAY_MS);
  expect(service.notice()).not.toBeNull();
  expect(changes()).toBe(0);
});

test("the default timer does not keep the process alive", () => {
  const real = globalThis.setTimeout;
  const timers: NodeJS.Timeout[] = [];
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    callback: () => void,
    delayMs: number,
  ) => {
    const timer = real(callback, delayMs);
    timers.push(timer);
    return timer;
  }) as typeof setTimeout);
  const service = createNewVersionService({
    isPackaged: true,
    installedVersion: INSTALLED,
    fetch: () => Promise.reject(new Error("not called")),
    openExternal: () => Promise.resolve(false),
  });
  service.start();
  expect(timers).toHaveLength(1);
  expect(timers[0]?.hasRef()).toBe(false);
  service.close();
});
