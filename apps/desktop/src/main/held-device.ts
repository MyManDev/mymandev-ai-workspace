// Which device the services of the main process work for, as the account
// status names it. They hold what belongs to that device's account, for
// example the selected workspace and the chat messages that wait, and drop
// all of it as soon as `heldDevice` answers another device or none.
//
// The device of a signed-in account is `unavailable` while its record cannot
// be read, mostly for a second, because another program holds the file. That
// is a pause and no sign-out: the connection is closed and the account
// service holds the reads and writes back, but the person is still signed in
// on this device, so what the services hold stays until it goes on. Whatever
// else the status names ends it at once: no account, one that a sign-out
// hides, another device, or a device that is removed, revoked, or refused.
// A device belongs to one account, so another account is another device.
//
// The device ID is only compared; it never reaches a state or a log.
import type { AccountStatus } from "../shared/ipc-contract.ts";

/** The device of the account that the status names, with the key ready. */
function accountDevice(status: AccountStatus): string | null {
  return status.apiOrigin === "set" &&
    status.deviceKey === "ready" &&
    status.account.kind === "signed_in"
    ? status.account.deviceId
    : null;
}

/**
 * The signed-in device, or null: the same condition under which the
 * connection client connects.
 */
export function signedInDevice(status: AccountStatus): string | null {
  return status.device === "signed_in" ? accountDevice(status) : null;
}

/** The device of a signed-in account that is paused, or null. */
export function pausedDevice(status: AccountStatus): string | null {
  return status.device === "unavailable" ? accountDevice(status) : null;
}

/**
 * The device that a service which holds `held` works for now: the signed-in
 * one, or `held` while it is paused. A service that holds none waits for a
 * signed-in device.
 */
export function heldDevice(
  held: string | null,
  status: AccountStatus,
): string | null {
  return (
    signedInDevice(status) ?? (pausedDevice(status) === held ? held : null)
  );
}
