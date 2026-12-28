import { buildApp } from "@mymandev/api/src/app.ts";
import {
  CLIENT_ID,
  CLIENT_SECRET,
  ORIGIN,
} from "@mymandev/api/src/auth/device-test-support.ts";
import { createGitHubApi } from "@mymandev/api/src/auth/github-api.ts";
import {
  fakeGitHub,
  listenerForm,
} from "@mymandev/api/src/auth/github-test-support.ts";
import { loadConfig } from "@mymandev/api/src/config.ts";
import { Secret } from "@mymandev/api/src/secret.ts";
import type { Database } from "@mymandev/database";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { type SharedClock, sharedClock } from "./clock.ts";

/** A made-up person with a GitHub account. */
export type Person = Readonly<{
  githubId: number;
  login: string;
  name: string;
}>;

let people = 0;

/**
 * A person whom no other test of the file knows: the tests of a file share
 * one database, and an account is found by its GitHub ID.
 */
export function newPerson(name: string): Person {
  people += 1;
  const githubId = 1_000 + people;
  return { githubId, login: `${name.toLowerCase()}-${githubId}`, name };
}

export interface JointServer {
  /** The address that the server listens on, on loopback. */
  readonly base: string;
  readonly database: Database;
  readonly clock: SharedClock;
  /**
   * The person's browser: opens the address that the desktop gave it, signs
   * in to GitHub, presses "Continue", and posts the page's form to the
   * desktop's own listener.
   */
  readonly browse: (url: string, person: Person) => Promise<void>;
  /** Runs `close` at the end of the test, before the server closes. */
  readonly beforeClose: (close: () => Promise<void>) => void;
}

/** Starts the real API on loopback; only GitHub is a fake. */
export async function startServer(
  t: TestContext,
  database: Database,
): Promise<JointServer> {
  const clock = sharedClock();
  const github = fakeGitHub();
  const app = await buildApp({
    config: loadConfig({
      NODE_ENV: "test",
      API_PUBLIC_ORIGIN: ORIGIN,
      API_GITHUB_CLIENT_ID: CLIENT_ID,
      API_GITHUB_CLIENT_SECRET: CLIENT_SECRET,
    }),
    version: "0.0.0",
    logger: false,
    shutdownGraceMs: 50,
    github: createGitHubApi({
      clientId: CLIENT_ID,
      clientSecret: new Secret(CLIENT_SECRET),
      fetch: github.fetch,
    }),
    now: clock.now,
    database,
  });
  const closers: (() => Promise<void>)[] = [];
  t.after(async () => {
    // The computers first, so that none reconnects to a closing server.
    for (const close of closers.reverse()) {
      await close();
    }
    await app.close();
  });
  const base = await app.listen({ port: 0, host: "127.0.0.1" });

  async function browse(url: string, person: Person): Promise<void> {
    github.scenario.user = {
      id: person.githubId,
      login: person.login,
      name: person.name,
      created_at: "2015-06-01T10:00:00Z",
    };
    const authorize = await fetch(url.replace(ORIGIN, base), {
      redirect: "manual",
    });
    assert.equal(authorize.status, 302);
    const state = new URL(
      authorize.headers.get("location") ?? "",
    ).searchParams.get("state");
    assert.ok(state !== null, "GitHub gets the API's state");
    const cookie = (authorize.headers.get("set-cookie") ?? "").split(";")[0];
    assert.ok(cookie, "the browser gets the attempt's cookie");
    const query = new URLSearchParams({ code: "github-code", state });
    await fetch(`${base}/auth/github/callback?${query.toString()}`, {
      headers: { cookie },
      redirect: "manual",
    });
    const confirmed = await fetch(`${base}/auth/github/confirm`, {
      method: "POST",
      headers: { cookie, "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ state, decision: "continue" }),
      redirect: "manual",
    });
    const page = await confirmed.text();
    const form = listenerForm(page);
    assert.ok(form !== null, `the page has no form: ${page.slice(0, 200)}`);
    const landed = await fetch(form.action, {
      method: "POST",
      body: new URLSearchParams(form.fields),
      redirect: "manual",
    });
    await landed.arrayBuffer();
  }

  return {
    base,
    database,
    clock,
    browse,
    beforeClose: (close) => {
      closers.push(close);
    },
  };
}
