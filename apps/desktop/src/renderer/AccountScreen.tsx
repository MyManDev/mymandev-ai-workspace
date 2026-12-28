import type {
  AccountBridge,
  DeviceListBridge,
  ProviderConnectionsBridge,
} from "../shared/desktop-bridge.ts";
import { AccountPanel } from "./AccountPanel.tsx";
import { DevicesSection, type HeldDeviceActions } from "./DevicesSection.tsx";
import {
  ProviderConnectionsSection,
  type HeldProviderConnectionActions,
} from "./ProviderConnectionsSection.tsx";

/**
 * The ID of the account screen's title. "Go to Account" on the home screen
 * and a sign-in started there move the focus there, because the button
 * leaves the page with the home screen; `tabIndex={-1}` lets the title take
 * the focus without putting it in the tab order.
 */
export const ACCOUNT_SCREEN_TITLE_ID = "account-screen-title";

/**
 * The account screen: the sign-in of this installation and its device,
 * with the end of the sign-in and its renewal, through the account panel,
 * the account's devices with their actions beside it, and this device's
 * AI provider connections (#32). The other account screens of #95 follow
 * here.
 */
export function AccountScreen({
  account,
  devices,
  heldDeviceActions,
  providerConnections,
  heldProviderConnectionActions,
}: {
  /** The account functions from the preload script; undefined outside Electron. */
  readonly account?: AccountBridge | undefined;
  /** The device list functions from the preload script; undefined outside Electron. */
  readonly devices?: DeviceListBridge | undefined;
  /** The device actions, which the shell holds (`useHeldDeviceActions`). */
  readonly heldDeviceActions?: HeldDeviceActions | undefined;
  /** The provider connection functions from the preload script; undefined outside Electron. */
  readonly providerConnections?: ProviderConnectionsBridge | undefined;
  /**
   * The provider connection actions, which the shell holds
   * (`useHeldProviderConnectionActions`).
   */
  readonly heldProviderConnectionActions?:
    HeldProviderConnectionActions | undefined;
}) {
  return (
    <section aria-labelledby={ACCOUNT_SCREEN_TITLE_ID}>
      <h2 id={ACCOUNT_SCREEN_TITLE_ID} tabIndex={-1}>
        Account
      </h2>
      <p>
        Sign in this device with GitHub, manage the device and its sign-in, and
        see every device of the account and the AI provider connections of this
        device.
      </p>
      <AccountPanel account={account} />
      <DevicesSection devices={devices} heldActions={heldDeviceActions} />
      <ProviderConnectionsSection
        providerConnections={providerConnections}
        heldActions={heldProviderConnectionActions}
      />
    </section>
  );
}
