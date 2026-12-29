import type { DesktopBridge } from "../src/shared/desktop-bridge.ts";
import {
  AccountStatusSchema,
  ConnectionStatusSchema,
  DeviceListViewSchema,
  NewVersionViewSchema,
  PROVIDER_MODEL_VIEWS,
  ProviderConnectionListViewSchema,
  RuntimeStatusSchema,
  type AccountStatus,
  type ProviderConnectionItemView,
  type ConnectionStatus,
  type DeviceListView,
  type NewVersionView,
  type ProviderConnectionListView,
  type RuntimeStatus,
} from "../src/shared/ipc-contract.ts";
import { answer, later, LOADING, OK, refused } from "./answers.ts";
import { noDeviceStatus, signedInStatus } from "./sample-account.ts";
import type { Store } from "./store.ts";
import { inDays, isConnected, isSignedIn, newId, type World } from "./world.ts";

/** How long a sign-in that the person started waits for the browser. */
const BROWSER_MS = 8_000;

const SIGN_IN_ADDRESS = "https://api.example/v1/auth/github?request=sample";
const SIGN_IN_WARNING =
  "Open this address only in a browser on this computer, and do not share it.";

type AccountParts = Pick<
  DesktopBridge,
  | "runtime"
  | "account"
  | "connection"
  | "devices"
  | "providerConnections"
  | "newVersion"
>;

export function accountParts(store: Store): AccountParts {
  const runtime = store.topic(
    RuntimeStatusSchema,
    (_world, revision): RuntimeStatus => ({
      state: "running",
      revision,
    }),
  );
  const account = store.topic(
    AccountStatusSchema,
    (world, revision): AccountStatus => ({
      ...world.account,
      revision,
    }),
  );
  const connection = store.topic(
    ConnectionStatusSchema,
    (world, revision): ConnectionStatus =>
      isSignedIn(world)
        ? { ...world.connection, revision }
        : { state: "offline", reason: "not_signed_in", revision },
  );
  const devices = store.topic(
    DeviceListViewSchema,
    (world, revision): DeviceListView =>
      isSignedIn(world)
        ? {
            status: "ready",
            revision,
            devices: world.devices,
            registrationLockedUntil: world.registrationLockedUntil,
            newDevices: world.newDevices,
            lostDeviceAdvice: world.lostDeviceAdvice,
          }
        : {
            status: "signed_out",
            revision,
            devices: [],
            registrationLockedUntil: null,
            newDevices: [],
            lostDeviceAdvice: false,
          },
  );
  const newVersion = store.topic(
    NewVersionViewSchema,
    (world, revision): NewVersionView => ({
      revision,
      notice: world.newVersion,
    }),
  );
  const providers = store.topic(
    ProviderConnectionListViewSchema,
    (world, revision): ProviderConnectionListView => ({
      status: isSignedIn(world) ? "ready" : "signed_out",
      revision,
      connections: isSignedIn(world)
        ? world.providerConnections.map((item) =>
            isConnected(world)
              ? item
              : { ...item, status: "unknown", checkedAt: null },
          )
        : [],
    }),
  );

  const setAccount = (change: (status: AccountStatus) => AccountStatus) =>
    store.change((world) => ({ ...world, account: change(world.account) }));

  /** Grows with each start and cancel, so that an old sign-in ends nothing. */
  let signIns = 0;

  function waitForBrowser(other: boolean): void {
    signIns += 1;
    const signIn = signIns;
    setAccount((status) => ({ ...status, signIn: { kind: "starting" } }));
    later(300, () => {
      if (signIn !== signIns) {
        return;
      }
      const pairingCode = "482913";
      setAccount((status) => ({
        ...status,
        lastOutcome: null,
        signIn: other
          ? {
              kind: "waiting",
              pairingCode,
              opened: false,
              authorizeUrl: SIGN_IN_ADDRESS,
              warning: SIGN_IN_WARNING,
              browser: "other",
            }
          : { kind: "waiting", pairingCode, opened: true },
      }));
      later(BROWSER_MS, () => {
        if (signIn !== signIns) {
          return;
        }
        setAccount((status) => ({ ...status, signIn: { kind: "completing" } }));
        later(1_000, () => {
          if (signIn === signIns) {
            setAccount(() => ({
              ...signedInStatus(),
              lastOutcome: { code: "signed_in" },
            }));
          }
        });
      });
    });
  }

  /** Ends the sign-in of this device; `next` says how the account looks then. */
  function endSession(next: AccountStatus): void {
    signIns += 1;
    store.change((world) => ({ ...world, account: next, openProjectId: null }));
  }

  function changeConnection(
    id: string,
    change: (
      item: ProviderConnectionItemView,
    ) => ProviderConnectionItemView | null,
  ): boolean {
    const listed = store
      .world()
      .providerConnections.some((item) => item.id === id);
    store.change((world) => ({
      ...world,
      providerConnections: world.providerConnections.flatMap((item) => {
        const next = item.id === id ? change(item) : item;
        return next === null ? [] : [next];
      }),
    }));
    return listed;
  }

  const modelOf = (name: string | null) =>
    PROVIDER_MODEL_VIEWS.find((model) => model === name) ?? null;

  return {
    runtime: { getStatus: runtime.get, subscribeStatus: runtime.subscribe },
    account: {
      getStatus: account.get,
      subscribeStatus: account.subscribe,
      startSignIn: (options) => {
        if (store.world().account.signIn.kind !== "idle") {
          return answer({ outcome: "refused", reason: "busy" });
        }
        waitForBrowser(options?.browser === "other");
        return answer({ outcome: "started" });
      },
      cancelSignIn: () => {
        if (store.world().account.signIn.kind === "idle") {
          return answer(false);
        }
        signIns += 1;
        setAccount((status) => ({
          ...status,
          signIn: { kind: "idle" },
          lastOutcome: { code: "cancelled" },
        }));
        return answer(true);
      },
      unlockDeviceKey: () =>
        answer({ outcome: "refused", reason: "not_required" }),
      forgetAccount: () => {
        endSession(noDeviceStatus());
        return answer({ outcome: "forgotten", removedAtServer: true });
      },
      signOut: () => {
        endSession({
          ...signedInStatus(),
          account: { kind: "hidden" },
          device: "signed_out",
        });
        return answer({ outcome: "signed_out" });
      },
      removeDevice: () => {
        endSession({ ...noDeviceStatus(), device: "removed" });
        return answer({ outcome: "removed" });
      },
    },
    connection: {
      getStatus: connection.get,
      subscribeStatus: connection.subscribe,
      reconnect: () => {
        if (!isSignedIn(store.world())) {
          return answer({ outcome: "refused", reason: "not_signed_in" });
        }
        const connect = (state: "connecting" | "authenticating") =>
          store.change((world) => ({
            ...world,
            connection: { state, revision: 0 },
          }));
        connect("connecting");
        later(900, () => connect("authenticating"));
        later(1_300, () => store.change(connected));
        return answer({ outcome: "reconnecting" });
      },
    },
    devices: {
      getState: devices.get,
      subscribeState: devices.subscribe,
      load: () => {
        later(500, devices.publish);
        return answer(LOADING);
      },
      dismissNewDevices: (deviceIds) => {
        store.change((world) => ({
          ...world,
          newDevices: world.newDevices.filter(
            ({ id }) => !deviceIds.includes(id),
          ),
        }));
        return answer(true);
      },
      revokeDevice: (deviceId, reason) => {
        store.change((world) => ({
          ...world,
          devices: world.devices.map((device) =>
            device.id === deviceId
              ? { ...device, revokedAt: inDays(0) }
              : device,
          ),
          newDevices: world.newDevices.filter(({ id }) => id !== deviceId),
          ...(reason === "lost"
            ? { registrationLockedUntil: inDays(7), lostDeviceAdvice: true }
            : {}),
        }));
        return answer({ outcome: "revoked", reason });
      },
      liftRegistrationLock: () => {
        store.change((world) => ({ ...world, registrationLockedUntil: null }));
        return answer({ outcome: "lifted" });
      },
      dismissLostDeviceAdvice: () => {
        store.change((world) => ({ ...world, lostDeviceAdvice: false }));
        return answer(true);
      },
    },
    newVersion: {
      subscribeState: newVersion.subscribe,
      // No page opens in the preview.
      openPage: () => answer(false),
      dismiss: () => {
        const shown = store.world().newVersion !== null;
        store.change((world) => ({ ...world, newVersion: null }));
        return answer(shown);
      },
    },
    providerConnections: {
      getState: providers.get,
      subscribeState: providers.subscribe,
      register: (kind, label) => {
        store.change((world) => ({
          ...world,
          providerConnections: [
            ...world.providerConnections,
            {
              id: newId(),
              kind: kind === "codex" ? "codex" : "claude",
              label,
              createdAt: inDays(0),
              status: "credential_missing",
              model: null,
              checkedAt: null,
            },
          ],
        }));
        return answer(OK);
      },
      remove: (id) =>
        answer(changeConnection(id, () => null) ? OK : refused("not_listed")),
      saveKey: (id, _key, model) =>
        answer(
          changeConnection(id, (item) => ({
            ...item,
            status: "not_checked",
            model: modelOf(model),
            checkedAt: null,
          }))
            ? OK
            : refused("not_listed"),
        ),
      setModel: (id, model) =>
        answer(
          changeConnection(id, (item) => ({
            ...item,
            status: "not_checked",
            model: modelOf(model),
            checkedAt: null,
          }))
            ? OK
            : refused("not_listed"),
        ),
      removeKey: (id) =>
        answer(
          changeConnection(id, (item) => ({
            ...item,
            status: "credential_missing",
            model: null,
            checkedAt: null,
          }))
            ? OK
            : refused("not_listed"),
        ),
      check: async (id) => {
        await answer(undefined, 1_200);
        return changeConnection(id, (item) => ({
          ...item,
          status: "accepted",
          checkedAt: inDays(0),
        }))
          ? { outcome: "ok", verdict: "accepted" }
          : refused("not_listed");
      },
    },
  };
}

/** The connection is back, and the messages that waited for it are stored. */
function connected(world: World): World {
  return {
    ...world,
    connection: { state: "connected", revision: 0 },
    workspaces: world.workspaces.map((workspace) => ({
      ...workspace,
      projects: workspace.projects.map((project) => ({
        ...project,
        messages: [
          ...project.messages,
          ...project.pending
            .filter(({ status }) => status === "waiting")
            .map(({ body }, index) => ({
              id: newId(),
              seq: (project.messages.at(-1)?.seq ?? 0) + 1 + index,
              authorKind: "member" as const,
              authorName: "Ayla",
              writtenByMe: true,
              body,
              createdAt: inDays(0),
            })),
        ],
        pending: project.pending.filter(({ status }) => status !== "waiting"),
      })),
    })),
  };
}
