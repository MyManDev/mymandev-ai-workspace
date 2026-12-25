# MyManDev AI Workspace

Local-first multi-agent development workspace for MyManDev.

This project coordinates developers, repositories, AI agents, permissions, tasks, decisions, and real-time project activity.

## User guide

The [user guide](docs/user/README.md) explains how to use the desktop application: signing in, devices, workspaces, people, invitations, join requests, chat, agents, repositories, and permissions.

## Branches

- `develop` is the integration branch.
- `main` is the release branch.
- Development happens on topic branches through pull requests.

## Development

Requirements: Node.js 24 (24.16.0 or newer) and npm 11 (11.12.1 or newer).

```sh
npm ci
npm run check
```

See [docs/development/WORKSPACE.md](docs/development/WORKSPACE.md) for setup details, root scripts, line endings, workspace layout, and package boundaries.

## Team

MyManDev.

## License

MyManDev AI Workspace is licensed under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). See [LICENSE](LICENSE) for the terms.

In short: you may use, change, and share the code. If you distribute a changed version, or let people use a changed version over a network, you must offer them its source code under the same license.

Contributions will require the [contributor license agreement](CLA.md) once it takes effect. It lets the project offer the code under other licenses as well, including commercial and proprietary licenses, while each contribution is also licensed under the license or licenses the project uses on the date the contribution is submitted, today `AGPL-3.0-only`. See [CONTRIBUTING.md](CONTRIBUTING.md#contributor-license-agreement) for why it exists, when it takes effect, and how to sign it.
