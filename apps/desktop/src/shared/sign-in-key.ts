// Which states of the device key let a GitHub sign-in start. The main process
// and the renderer both decide with these functions. This module imports
// nothing, so the renderer may import its values.

/** The part of the account status that decides (`AccountStatus`). */
interface KeyAndDevice {
  readonly deviceKey: string;
  readonly device: string;
}

/**
 * Whether a key that cannot be used is left over: no device record names it.
 * That happens when "This is not me" deleted the record and could not delete
 * the key, when the application stopped in between, or when a first sign-in
 * stored its key and got no clear answer. `no_device` says that
 * the record is missing: beside a key, a record that cannot be read and a
 * damaged one are `unavailable`. A key of a newer version, one that waits
 * for its passphrase, and one that could not be read are not left over.
 */
export function isLeftOverKey({ deviceKey, device }: KeyAndDevice): boolean {
  return (
    device === "no_device" &&
    (deviceKey === "corrupt" || deviceKey === "unreadable")
  );
}

/**
 * Whether the device key lets a GitHub sign-in start: a ready key, or a
 * left-over one, which the sign-in deletes.
 */
export function keyAllowsSignIn(status: KeyAndDevice): boolean {
  return status.deviceKey === "ready" || isLeftOverKey(status);
}
