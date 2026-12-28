import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_ROUTES } from "./agent-api.ts";
import { AUTH_ROUTES, routePath } from "./auth-api.ts";
import { CHAT_ROUTES } from "./chat-api.ts";
import { decodeClientEvent, decodeEvent } from "./decode.ts";
import {
  AnswerDecisionRequestSchema,
  AnswerDecisionResponseSchema,
  CreateDecisionRequestSchema,
  CreateDecisionResponseSchema,
  DECISION_CHOICES,
  DECISION_COUNT_LIMITS,
  DECISION_LIFETIME_MS,
  DECISION_ROUTE_ERRORS,
  DECISION_ROUTES,
  DecisionListResponseSchema,
  DecisionSchema,
} from "./decision-api.ts";
import {
  isApproverEventType,
  SERVER_EVENT_AUDIENCES,
  SERVER_ONLY_EVENT_TYPES,
} from "./envelope.ts";
import {
  decodeClientMessage,
  decodeServerMessage,
  MAX_FRAME_BYTES,
} from "./frames.ts";
import { GRANT_ROUTE_ERRORS, GRANT_ROUTES } from "./grant-api.ts";
import { MEMBERSHIP_ROUTES } from "./membership-api.ts";
import {
  API_ERROR_CODES,
  API_ERROR_STATUS,
  type ApiErrorCode,
  DECISION_STATES,
  LIMITS,
  MAX_ANSWER_LIST_ITEMS,
  RECENT_CLOSED_DECISIONS,
} from "./model.ts";
import { PROJECT_ROUTES } from "./project-api.ts";
import { PROVIDER_CONNECTION_ROUTES } from "./provider-connection-api.ts";
import { REPOSITORY_ROUTES } from "./repository-api.ts";
import { RUN_ROUTE_ERRORS, RUN_ROUTES } from "./run-api.ts";

const WORKSPACE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a1";
const PROJECT_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b1";
const OTHER_PROJECT_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192b2";
const AGENT_ID = "0192f2a0-7c3e-7e00-8000-000000000005";
const RUN_ID = "0192f2a0-7c3e-7b00-8000-000000000001";
const DECISION_ID = "0192f2a0-7c3e-7b00-8000-0000000000d1";
const OTHER_DECISION_ID = "0192f2a0-7c3e-7b00-8000-0000000000d2";
const MEMBER_ID = "0192f2a0-7c3e-7b00-8000-0000000000e1";
const OTHER_MEMBER_ID = "0192f2a0-7c3e-7b00-8000-0000000000e2";
const USER_ID = "0192f2a0-7c3e-7f00-a000-000000000002";
const DEVICE_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192a3";
const EVENT_ID = "0192f2a0-7c3e-7a1b-8c4d-5e6f708192e1";
const CREATED = "2026-12-24T12:00:00.000Z";
const LATER = "2026-12-24T13:00:00.000Z";
const EXPIRES = "2026-12-25T12:00:00.000Z";

type Json = Record<string, unknown>;

/** An open decision as every member reads it. */
function open(fields: Json = {}): Json {
  return {
    id: DECISION_ID,
    projectId: PROJECT_ID,
    runId: RUN_ID,
    agentId: AGENT_ID,
    question: "Which database?\n\tThe tests need one.",
    choices: ["SQLite", "PostgreSQL"],
    answererMemberId: MEMBER_ID,
    createdAt: CREATED,
    expiresAt: EXPIRES,
    state: "open",
    closedAt: null,
    answer: null,
    ...fields,
  };
}

const answer = { body: "PostgreSQL", memberId: MEMBER_ID, answeredAt: LATER };

const answered = (fields: Json = {}) =>
  open({ state: "answered", closedAt: LATER, answer, ...fields });
const expired = (fields: Json = {}) =>
  open({ state: "expired", closedAt: EXPIRES, ...fields });
const ended = (fields: Json = {}) =>
  open({ state: "ended", closedAt: LATER, ...fields });

function event(type: string, payload: Json): Json {
  return {
    protocolVersion: 0,
    id: EVENT_ID,
    type,
    occurredAt: CREATED,
    workspaceId: WORKSPACE_ID,
    actor: { kind: "system" },
    deviceId: null,
    payload,
  };
}

const created = (decision: Json = open()) =>
  event("workspace.decision.created", { decision });
const answeredEvent = (decision: Json = answered()) =>
  event("workspace.decision.answered", { decision });

/** Text that a chat message may not hold either, each written as an escape. */
const UNSAFE_TEXT = [
  "",
  " \n\t ",
  "line\r\nline",
  "bell\u0007",
  "nul\u0000",
  "escape\u001b[31m",
  "right to left \u202e",
  "zero width \u200b",
  "tag \u{e0041}",
  "separator \u2028",
  "lone \ud800",
];

test("the decision routes start with the project, and no other route has their method and path", () => {
  assert.deepEqual(DECISION_ROUTES, {
    listDecisions: { method: "GET", path: "/projects/:projectId/decisions" },
    createDecision: {
      method: "POST",
      path: "/projects/:projectId/runs/:runId/decisions",
    },
    answerDecision: {
      method: "POST",
      path: "/projects/:projectId/decisions/:decisionId/answer",
    },
  });
  assert.equal(
    routePath(DECISION_ROUTES.answerDecision.path, {
      projectId: PROJECT_ID,
      decisionId: DECISION_ID,
    }),
    `/projects/${PROJECT_ID}/decisions/${DECISION_ID}/answer`,
  );
  const all = [
    AGENT_ROUTES,
    AUTH_ROUTES,
    CHAT_ROUTES,
    DECISION_ROUTES,
    GRANT_ROUTES,
    MEMBERSHIP_ROUTES,
    PROJECT_ROUTES,
    PROVIDER_CONNECTION_ROUTES,
    REPOSITORY_ROUTES,
    RUN_ROUTES,
  ].flatMap((routes) =>
    Object.values(routes).map(({ method, path }) => `${method} ${path}`),
  );
  assert.equal(new Set(all).size, all.length);
  assert.ok(Object.isFrozen(DECISION_ROUTES));
  assert.ok(Object.values(DECISION_ROUTES).every(Object.isFrozen));
});

test("every decision route lists its codes, and only a question can answer decision_limit, a 409", () => {
  const common = [
    "bad_request",
    "unauthorized",
    "rate_limited",
    "internal_error",
  ];
  assert.deepEqual(DECISION_ROUTE_ERRORS, {
    listDecisions: [...common, "not_found"],
    createDecision: [
      ...common,
      "not_found",
      "forbidden",
      "conflict",
      "decision_limit",
    ],
    answerDecision: [...common, "not_found", "forbidden", "conflict"],
  });
  assert.ok(Object.isFrozen(DECISION_ROUTE_ERRORS));
  for (const codes of Object.values(DECISION_ROUTE_ERRORS)) {
    assert.ok(Object.isFrozen(codes));
    assert.ok(codes.every((code) => API_ERROR_CODES.includes(code)));
  }
  assert.equal(API_ERROR_STATUS.decision_limit, 409);
  const others: readonly (readonly ApiErrorCode[])[] = [
    ...Object.values(RUN_ROUTE_ERRORS),
    ...Object.values(GRANT_ROUTE_ERRORS),
  ];
  assert.ok(others.every((codes) => !codes.includes("decision_limit")));
});

test("the limits are the accepted ones: 24 hours, 3 per run, 100 open per project, 2,000 and 4,000 characters, 50 closed ones listed", () => {
  assert.equal(DECISION_LIFETIME_MS, 86_400_000);
  assert.deepEqual(DECISION_COUNT_LIMITS, { perRun: 3, openPerProject: 100 });
  assert.deepEqual(DECISION_CHOICES, { min: 2, max: 4 });
  assert.ok(Object.isFrozen(DECISION_COUNT_LIMITS));
  assert.ok(Object.isFrozen(DECISION_CHOICES));
  assert.equal(LIMITS.decisionQuestion, 2_000);
  assert.equal(LIMITS.decisionChoice, 200);
  assert.equal(LIMITS.decisionAnswer, 4_000);
  assert.equal(RECENT_CLOSED_DECISIONS, 50);
  // Both lists always fit an answer, and a choice fits an answer.
  assert.ok(DECISION_COUNT_LIMITS.openPerProject <= MAX_ANSWER_LIST_ITEMS);
  assert.ok(RECENT_CLOSED_DECISIONS <= MAX_ANSWER_LIST_ITEMS);
  assert.ok(LIMITS.decisionChoice <= LIMITS.decisionAnswer);
});

test("a decision parses in each of its four states, and an account or a device in it is stripped", () => {
  const states = [open(), answered(), expired(), ended()];
  assert.deepEqual(
    states.map((decision) => decision["state"]),
    DECISION_STATES,
  );
  for (const decision of states) {
    assert.deepEqual(DecisionSchema.parse(decision), decision);
    assert.deepEqual(
      DecisionSchema.parse({
        ...decision,
        answererUserId: USER_ID,
        deviceId: DEVICE_ID,
        clientEventId: EVENT_ID,
      }),
      decision,
    );
  }
  assert.equal(
    DecisionSchema.safeParse(open({ state: "withdrawn" })).success,
    false,
  );
});

test("a decision whose state, closing time, and answer do not fit each other is refused", () => {
  const cases: [label: string, decision: Json][] = [
    ["open with a closing time", open({ closedAt: LATER })],
    ["open with an answer", open({ answer })],
    ["answered without an answer", answered({ answer: null })],
    ["answered without a closing time", answered({ closedAt: null })],
    ["answered and closed at another time", answered({ closedAt: EXPIRES })],
    [
      "answered by another person than the named one",
      answered({ answer: { ...answer, memberId: OTHER_MEMBER_ID } }),
    ],
    ["expired with an answer", expired({ answer })],
    ["expired without a closing time", expired({ closedAt: null })],
    ["expired before its time ended", expired({ closedAt: LATER })],
    ["ended with an answer", ended({ answer })],
    ["ended without a closing time", ended({ closedAt: null })],
    ["ended after its time ended", ended({ closedAt: EXPIRES })],
  ];
  for (const [label, decision] of cases) {
    assert.equal(DecisionSchema.safeParse(decision).success, false, label);
  }
});

test("a question carries the device's ID and the text; everything that the server sets is stripped", () => {
  const request = {
    clientEventId: EVENT_ID,
    question: "Which database?\n\tThe tests need one.",
    choices: ["SQLite", "PostgreSQL"],
  };
  assert.deepEqual(
    CreateDecisionRequestSchema.parse({
      ...request,
      id: DECISION_ID,
      projectId: OTHER_PROJECT_ID,
      runId: RUN_ID,
      answererMemberId: OTHER_MEMBER_ID,
      expiresAt: EXPIRES,
      state: "answered",
      answer,
    }),
    request,
  );
  const withoutChoices = {
    clientEventId: request.clientEventId,
    question: request.question,
  };
  assert.deepEqual(
    CreateDecisionRequestSchema.parse(withoutChoices),
    withoutChoices,
  );
  assert.deepEqual(
    CreateDecisionRequestSchema.parse({ ...request, choices: [] }).choices,
    [],
  );
  for (const clientEventId of [undefined, null, "", "not-an-id"]) {
    assert.equal(
      CreateDecisionRequestSchema.safeParse({ ...request, clientEventId })
        .success,
      false,
      String(clientEventId),
    );
  }
});

test("a question and an answer follow the text rules of a chat message, each up to its own limit", () => {
  const question = (text: unknown) =>
    CreateDecisionRequestSchema.safeParse({
      clientEventId: EVENT_ID,
      question: text,
    }).success;
  const reply = (text: unknown) =>
    AnswerDecisionRequestSchema.safeParse({
      clientEventId: EVENT_ID,
      answer: text,
    }).success;
  for (const text of [...UNSAFE_TEXT, undefined, null, 1]) {
    assert.equal(question(text), false, JSON.stringify(text));
    assert.equal(reply(text), false, JSON.stringify(text));
  }
  // The limits count code points, as the database does.
  for (const letter of ["a", "\u{1f600}"]) {
    assert.equal(question(letter.repeat(2_000)), true);
    assert.equal(question(letter.repeat(2_001)), false);
    assert.equal(reply(letter.repeat(4_000)), true);
    assert.equal(reply(letter.repeat(4_001)), false);
  }
});

test("a question has no choices, or 2 to 4 different single lines of at most 200 characters", () => {
  const accepted = (choices: unknown) =>
    CreateDecisionRequestSchema.safeParse({
      clientEventId: EVENT_ID,
      question: "Which one?",
      choices,
    }).success;
  assert.equal(accepted([]), true);
  assert.equal(accepted(["Yes", "No"]), true);
  assert.equal(accepted(["1", "2", "3", "4"]), true);
  assert.equal(accepted(["a".repeat(200), "b"]), true);
  for (const choices of [
    ["Yes"],
    ["1", "2", "3", "4", "5"],
    ["Yes", "Yes"],
    ["a".repeat(201), "b"],
    ["two\nlines", "b"],
    ["a\ttab", "b"],
    ["Yes", null],
    "Yes",
    null,
    ...UNSAFE_TEXT.map((text) => ["Yes", text]),
  ]) {
    assert.equal(accepted(choices), false, JSON.stringify(choices));
  }
});

test("an answer carries the device's ID and the text only", () => {
  const request = { clientEventId: EVENT_ID, answer: "PostgreSQL" };
  assert.deepEqual(
    AnswerDecisionRequestSchema.parse({
      ...request,
      memberId: OTHER_MEMBER_ID,
      answeredAt: LATER,
      grant: { capability: "git.push" },
    }),
    request,
  );
  assert.equal(
    AnswerDecisionRequestSchema.safeParse({ answer: "PostgreSQL" }).success,
    false,
  );
});

test("a stored question is answered with the decision in any state, a stored answer only with an answered one", () => {
  for (const decision of [open(), answered(), expired(), ended()]) {
    assert.deepEqual(CreateDecisionResponseSchema.parse({ decision }), {
      decision,
    });
    assert.equal(
      AnswerDecisionResponseSchema.safeParse({ decision }).success,
      decision["state"] === "answered",
      String(decision["state"]),
    );
  }
});

test("the list holds open and closed decisions of one project apart, each once", () => {
  const list = (openDecisions: Json[], closedDecisions: Json[]) =>
    DecisionListResponseSchema.safeParse({ openDecisions, closedDecisions })
      .success;
  assert.equal(list([], []), true);
  assert.equal(list([open()], [answered({ id: OTHER_DECISION_ID })]), true);
  assert.equal(list([], [expired(), ended({ id: OTHER_DECISION_ID })]), true);
  assert.equal(list([answered()], []), false, "a closed one among the open");
  assert.equal(list([], [open()]), false, "an open one among the closed");
  assert.equal(list([open()], [answered()]), false, "the same one twice");
  assert.equal(
    list(
      [open()],
      [answered({ id: OTHER_DECISION_ID, projectId: OTHER_PROJECT_ID })],
    ),
    false,
    "two projects",
  );
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      open({
        id: `0192f2a0-7c3e-7b00-8000-${index.toString(16).padStart(12, "0")}`,
      }),
    );
  assert.equal(list(many(MAX_ANSWER_LIST_ITEMS), []), true);
  assert.equal(list(many(MAX_ANSWER_LIST_ITEMS + 1), []), false);
});

test("decision events come only from the server, with a system actor and no device, and go to every member", () => {
  for (const sent of [created(), answeredEvent()]) {
    const type = String(sent["type"]);
    assert.deepEqual(decodeEvent(sent), { ok: true, event: sent }, type);
    assert.deepEqual(
      decodeServerMessage(sent),
      { ok: true, kind: "event", event: sent },
      type,
    );
    assert.ok((SERVER_ONLY_EVENT_TYPES as readonly string[]).includes(type));
    assert.equal(isApproverEventType(type), false, type);
    for (const actor of [
      { kind: "user", userId: USER_ID },
      { kind: "agent", agentId: AGENT_ID },
    ]) {
      assert.deepEqual(
        decodeEvent({ ...sent, actor }),
        { ok: false, code: "invalid_actor" },
        `${type} from a ${actor.kind}`,
      );
    }
    assert.deepEqual(
      decodeEvent({ ...sent, deviceId: DEVICE_ID }),
      { ok: false, code: "invalid_actor" },
      `${type} with a device`,
    );
    assert.deepEqual(decodeClientEvent(sent), {
      ok: false,
      code: "not_allowed_from_device",
    });
    assert.deepEqual(decodeClientMessage(sent), {
      ok: false,
      code: "not_allowed_from_device",
    });
  }
  assert.equal(SERVER_EVENT_AUDIENCES["workspace.decision.created"], "members");
  assert.equal(
    SERVER_EVENT_AUDIENCES["workspace.decision.answered"],
    "members",
  );
});

test("a created event carries an open decision and an answered event an answered one, without an account or a device", () => {
  for (const [label, sent] of [
    ["created, answered", created(answered())],
    ["created, ended", created(ended())],
    ["answered, open", answeredEvent(open())],
    ["answered, expired", answeredEvent(expired())],
    ["answered, by its ID only", event("workspace.decision.answered", {})],
  ] as const) {
    assert.deepEqual(
      decodeEvent(sent),
      { ok: false, code: "invalid_payload" },
      label,
    );
  }
  assert.deepEqual(
    decodeEvent(
      answeredEvent(
        answered({
          deviceId: DEVICE_ID,
          answer: { ...answer, userId: USER_ID },
        }),
      ),
    ),
    { ok: true, event: answeredEvent() },
  );
});

test("the largest decision event fits a frame", () => {
  const wide = (count: number) => "\u{1f600}".repeat(count);
  const largest = answeredEvent(
    answered({
      question: wide(LIMITS.decisionQuestion),
      choices: ["a", "b", "c", "d"].map(
        (letter) => wide(LIMITS.decisionChoice - 1) + letter,
      ),
      answer: { ...answer, body: wide(LIMITS.decisionAnswer) },
    }),
  );
  assert.ok(decodeServerMessage(largest).ok);
  const bytes = new TextEncoder().encode(JSON.stringify(largest)).length;
  assert.ok(bytes < 30_000, String(bytes));
  assert.ok(bytes < MAX_FRAME_BYTES);
});
