import type { SystemKeyProtection } from "@mymandev/desktop/src/main/device-key/store.ts";
import { SECRET_SERVICE_CIPHERTEXT_PREFIX } from "@mymandev/desktop/src/main/device-key/store.ts";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Desktop, startDesktop } from "./desktop.ts";
import { createNetwork, type Network } from "./network.ts";
import { type AgentRuns, recordRuns } from "./runs.ts";
import type { JointServer, Person } from "./server.ts";
import { until } from "./wait.ts";

export interface Computer {
  /** The person at this computer, also in its browser. */
  readonly person: Person;
  /** The application that runs now. */
  readonly desktop: Desktop;
  readonly network: Network;
  /** The agent runs that this computer hosts. */
  readonly runs: AgentRuns;
  /** The names of the files that the application keeps, sorted. */
  readonly files: () => Promise<readonly string[]>;
  /** Ends the application and starts it again over the same files. */
  readonly restart: () => Promise<void>;
  /** Signs in with GitHub through the browser and waits until it ends. */
  readonly signIn: () => Promise<void>;
  /** Cuts the network, as when a laptop leaves the building. */
  readonly goOffline: () => Promise<void>;
  /** Brings the network back and tells the application, as a resume does. */
  readonly goOnline: () => Promise<void>;
}

/**
 * Electron's `safeStorage`, which protects the key files with the system.
 * The prefix is what a confirmed Linux secret service writes; Windows and
 * macOS do not look at it.
 */
const systemProtection: SystemKeyProtection = {
  isAsyncEncryptionAvailable: async () => true,
  getSelectedStorageBackend: () => "gnome_libsecret",
  encryptStringAsync: async (text) =>
    Buffer.from(
      SECRET_SERVICE_CIPHERTEXT_PREFIX +
        Buffer.from(text, "utf8").toString("base64"),
      "latin1",
    ),
  decryptStringAsync: async (encrypted) => {
    const text = encrypted.toString("latin1");
    assert.ok(text.startsWith(SECRET_SERVICE_CIPHERTEXT_PREFIX));
    const sealed = text.slice(SECRET_SERVICE_CIPHERTEXT_PREFIX.length);
    return {
      shouldReEncrypt: false,
      result: Buffer.from(sealed, "base64").toString("utf8"),
    };
  },
};

/**
 * A computer with the desktop application installed and started: a folder
 * with the application's real files, a network of its own, and the real
 * main-process services over both. Nobody is signed in yet.
 */
export async function newComputer(
  server: JointServer,
  person: Person,
): Promise<Computer> {
  const folder = await mkdtemp(path.join(tmpdir(), "joint-tests-"));
  const network = createNetwork(server.base);
  const runs = recordRuns();
  const start = () =>
    startDesktop({
      folder,
      network,
      systemProtection,
      executor: runs.executor,
      clock: server.clock,
      openBrowser: (url) => server.browse(url, person),
    });
  let desktop = await start();
  server.beforeClose(async () => {
    await desktop.quit();
    network.cut();
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  const connected = () =>
    until(
      () => desktop.connection.status().state === "connected",
      () => `${person.name} is connected; ${desktop.describe()}`,
    );

  return {
    person,
    get desktop() {
      return desktop;
    },
    network,
    runs,
    files: async () => (await readdir(folder)).sort(),
    restart: async () => {
      await desktop.quit();
      desktop = await start();
    },
    signIn: async () => {
      const started = await desktop.account.startSignIn({
        browser: "default",
      });
      assert.deepEqual(started, { outcome: "started" });
      await until(
        () => desktop.account.status().signIn.kind === "idle",
        () => `the sign-in of ${person.name} ends; ${desktop.describe()}`,
      );
    },
    goOffline: async () => {
      network.cut();
      await until(
        () => desktop.connection.status().state !== "connected",
        `${person.name} is offline`,
      );
    },
    goOnline: async () => {
      network.restore();
      desktop.systemResumed();
      await connected();
    },
  };
}

/** A computer whose person has signed in and is connected. */
export async function signedInComputer(
  server: JointServer,
  person: Person,
): Promise<Computer> {
  const computer = await newComputer(server, person);
  await computer.signIn();
  await until(
    () => computer.desktop.connection.status().state === "connected",
    () => `${person.name} is connected; ${computer.desktop.describe()}`,
  );
  return computer;
}
