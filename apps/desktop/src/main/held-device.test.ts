import { expect, test } from "vitest";
import {
  type AccountStatus,
  DEVICE_KEY_STATES,
  DEVICE_STATES,
} from "../shared/ipc-contract.ts";
import { heldDevice, pausedDevice, signedInDevice } from "./held-device.ts";

const DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000004";
const OTHER_DEVICE_ID = "0192f0a0-7b3c-7d4e-8f50-000000000014";

function status(
  overrides: Partial<AccountStatus> = {},
  deviceId: string = DEVICE_ID,
): AccountStatus {
  return Object.freeze({
    revision: 1,
    account: Object.freeze({
      kind: "signed_in",
      login: "octocat",
      displayName: "The Octocat",
      deviceId,
      signInExpiresAt: "2026-12-02T10:00:00.000Z",
    }),
    signIn: Object.freeze({ kind: "idle" }),
    lastOutcome: null,
    deviceKey: "ready",
    replacementPending: false,
    apiOrigin: "set",
    device: "signed_in",
    ...overrides,
  }) as AccountStatus;
}

test("the signed-in device is held, and every other state than unavailable ends it at once", () => {
  for (const device of DEVICE_STATES) {
    const next = status({ device });
    expect(signedInDevice(next), device).toBe(
      device === "signed_in" ? DEVICE_ID : null,
    );
    expect(pausedDevice(next), device).toBe(
      device === "unavailable" ? DEVICE_ID : null,
    );
    expect(heldDevice(DEVICE_ID, next), device).toBe(
      device === "signed_in" || device === "unavailable" ? DEVICE_ID : null,
    );
  }
});

test("a paused device is held only by a service that held it before", () => {
  const paused = status({ device: "unavailable" });
  expect(heldDevice(null, paused)).toBeNull();
  expect(heldDevice(OTHER_DEVICE_ID, paused)).toBeNull();
  expect(heldDevice(null, status())).toBe(DEVICE_ID);
  expect(heldDevice(DEVICE_ID, status({}, OTHER_DEVICE_ID))).toBe(
    OTHER_DEVICE_ID,
  );
});

test("without the account, with a sign-out that hides it, without a ready key, or without a server, no device is held or paused", () => {
  const overrides: Partial<AccountStatus>[] = [
    { account: { kind: "signed_out" } },
    { account: { kind: "hidden" } },
    { apiOrigin: "unset" },
    { apiOrigin: "invalid" },
    ...DEVICE_KEY_STATES.filter((deviceKey) => deviceKey !== "ready").map(
      (deviceKey) => ({ deviceKey }),
    ),
  ];
  for (const override of overrides) {
    for (const device of ["signed_in", "unavailable"] as const) {
      const next = status({ ...override, device });
      const name = JSON.stringify({ ...override, device });
      expect(signedInDevice(next), name).toBeNull();
      expect(pausedDevice(next), name).toBeNull();
      expect(heldDevice(DEVICE_ID, next), name).toBeNull();
    }
  }
});
