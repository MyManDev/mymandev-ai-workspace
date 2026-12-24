# @mymandev/desktop

The desktop application: an Electron shell with a React renderer. It shows the product UI skeleton, the status of the local runtime in the main process, the local Git repositories mounted on this device, the sign-in of this installation, the account's devices, the account's workspaces and projects, the people of the selected workspace, and the chat, the decisions, and the agents and runs of the open project, which the renderer reads through a typed IPC contract; the permission screen grants and revokes permissions and shows what each one allows and its risk, and the tasks screen shows placeholder content. The decisions behind it are recorded in [ADR 0016](../../docs/architecture/decisions/0016-desktop-toolchain.md).

## Start locally

From the repository root, after `npm ci`:

```sh
npm run dev -w @mymandev/desktop
```

The first start downloads the Electron binary for your platform (about 130 MB on macOS) and checks it against the SHA-256 checksums that the Electron npm package ships. Later starts reuse it. electron-vite then builds the main process and the preload script, starts the Vite development server on `http://localhost:5173`, and opens the application window. A change in the renderer reloads in place. A change in the main process or the preload script takes effect after a restart; electron-vite's `--watch` option (`npm run dev -w @mymandev/desktop -- --watch`) rebuilds and restarts them on change instead. Stop it with Ctrl+C.

Some shells and tools set the environment variable `ELECTRON_RUN_AS_NODE`. With it, Electron runs as plain Node.js, and the start fails with "The requested module 'electron' does not provide an export named". Unset it before `npm run dev`, for example with `unset ELECTRON_RUN_AS_NODE` on Linux and macOS, or `Remove-Item Env:ELECTRON_RUN_AS_NODE` in PowerShell.

## Documentation

| Area                                                                           | Contents                                                                                                                                                          |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [The application shell and its windows](docs/shell.md)                         | The package layout, the screens of the shell, the local runtime, closing at quit, the local data folder, and the security settings of the window and the session. |
| [Visual design](docs/visual-design.md)                                         | The direction, the color tokens of both themes, the type and spacing, the layout, the base components, and the accessibility rules.                               |
| [Signing in and the device key](docs/sign-in.md)                               | Signing in on this installation, renewing the sign-in, the two-factor note, the sign-in listener, and the device key store.                                       |
| [The account and its devices](docs/account-and-devices.md)                     | The account panel, the account's devices on the account screen, and the device list service.                                                                      |
| [The device session and the connection](docs/session-and-connection.md)        | The device session in the main process and the connection client that holds this device on the cloud API's gateway.                                               |
| [Workspaces and creating them](docs/workspaces.md)                             | The workspaces of the account, creating a workspace and a project, the creates in the main process, and the workspace resync.                                     |
| [The people of a workspace](docs/people.md)                                    | The people screen of the selected workspace and the actions it offers.                                                                                            |
| [Invitations, join requests and claims](docs/invitations-and-join-requests.md) | The join screen, invitations, join requests, this account's own join requests, and claim notices.                                                                 |
| [Projects, the chat and the agent panel](docs/projects-and-chat.md)            | The project chat, requesting a run from it, creating an agent, the agent panel's activity, the chat timeline and chat service, and the decision service.          |
| [Repositories and their links](docs/repositories.md)                           | The local Git repositories mounted on this device, their inspection, and the links between a project and a repository.                                            |
| [Provider connections and keys](docs/providers.md)                             | This device's AI provider connections, the provider keys stored on it, and the provider connection service.                                                       |
| [Permission enforcement and the records on the device](docs/permissions.md)    | The permission screen, the enforcement point, the records it writes on the device, and the grant store.                                                           |
| [Tool execution](docs/tool-execution.md)                                       | The dispatcher and the read, write, Git, and shell tools of an agent's run, with the path rules and the deny list.                                                |
| [The run context and the provider adapters](docs/run-context-and-adapters.md)  | The context built for a run and the Claude and Codex adapters that run it against the provider's model.                                                           |
| [The host run supervisor and run requests](docs/host-runs.md)                  | The host run model and the supervisor that starts, advances, and finishes a run on this device.                                                                   |
| [The IPC contract and the preload bridge](docs/ipc-contract.md)                | Every channel of the typed IPC contract, what the main process checks, and the `window.desktop` bridge the preload script exposes.                                |
| [Development and testing](docs/development-and-testing.md)                     | The package scripts, the development agent switch, what the tests cover, and what is not included yet.                                                            |
