import { describe, expect, test } from "vitest";
import { DEVICE_KEY_STATES, DEVICE_STATES } from "./ipc-contract.ts";
import { isLeftOverKey, keyAllowsSignIn } from "./sign-in-key.ts";

describe("which device keys let a sign-in start", () => {
  test("a ready key always, and an unusable one only without a device", () => {
    const allowed: string[] = [];
    const leftOver: string[] = [];
    for (const deviceKey of DEVICE_KEY_STATES) {
      for (const device of DEVICE_STATES) {
        if (keyAllowsSignIn({ deviceKey, device })) {
          allowed.push(`${deviceKey} ${device}`);
        }
        if (isLeftOverKey({ deviceKey, device })) {
          leftOver.push(`${deviceKey} ${device}`);
        }
      }
    }
    expect(leftOver.sort()).toEqual([
      "corrupt no_device",
      "unreadable no_device",
    ]);
    expect(allowed.sort()).toEqual(
      [...leftOver, ...DEVICE_STATES.map((device) => `ready ${device}`)].sort(),
    );
  });
});
