# MyManDev user guide

This guide is for people who use the MyManDev desktop application. It describes what the application does today. The application is still in development, so the "Tasks" screen is a placeholder, and this guide grows with the application.

## Pages

- [Account and devices](account-and-devices.md): signing in with GitHub, renewing the sign-in, signing out, managing the devices of your account, and adding the AI providers that your agents use.
- [Workspaces and projects](workspaces-and-projects.md): creating a workspace and a project, and opening them.
- [People and roles](people-and-roles.md): the owner, the admins, and the members, what each may do, handing over the ownership, removing a person, and leaving.
- [Inviting people and answering join requests](inviting-people.md): invitation codes, approving, denying, or blocking a request to join, and checking who joined recently.
- [Joining a workspace](joining-a-workspace.md): joining with an invitation code, and asking to join with a workspace ID.
- [Chat](chat.md): writing messages, and what happens to them without a connection.
- [Agents and runs](agents-and-runs.md): creating an agent, asking it for a run, what the states and reasons of a run mean, and stopping it.
- [Repositories](repositories.md): adding a repository on this computer, registering it in the project, linking the two, and what the others see.
- [Permissions](permissions.md): what you allow an agent, the risks, revoking a permission, and what is sent to the AI provider.

## The screens

The sidebar on the left lists the screens of the selected workspace: "Home", "Account", "People", "Join", and "About". Below them it lists your workspaces, and the projects of the selected workspace.

- "Home" shows the selected workspace and its projects: choose a project to open it. It also says when new claims are on the "People" screen. While this device is not signed in, "Home" asks you to sign in, and while you have no workspace, it offers to create one or to join one.
- "Account" shows this device and its sign-in, every device of your account, and the AI provider connections of this device.
- "People" shows the people of the selected workspace, and for the owner and the admins also the recent claims, the open invitations, and the join requests.
- "Join" lets you join a workspace with an invitation code, or ask to join one with its ID.
- "About" shows the version of the application and the commit that it was built from, for example "Version 0.0.0 (commit 1a2b3c4)". Name them when you report a problem.

When you open a project, its screens appear: "Chat", "Tasks", "Decisions", and "Permissions". "Tasks" has no content today. "Decisions" is the place for the questions that agents ask during their runs, and a number beside its name says how many of them wait for an answer from this computer (see [Questions of an agent](agents-and-runs.md#questions-of-an-agent)).

A project also has a side panel with two tabs. "Agents" shows the runs in progress, the project's agents with what each one does now, and the finished runs (see [Agents and runs](agents-and-runs.md)). "Repositories" shows the project's repositories, and the Git repositories that you added on this computer (see [Repositories](repositories.md)).

At the bottom of the sidebar, "Cloud" says whether this computer is connected to the MyManDev server, for example "Cloud: Connected". With "Offline", "Waiting to reconnect", or "Stopped", it also says why. While the application waits to reconnect, "Retry now" tries again at once. When it was tried a moment ago, a note asks you to wait a little. "Local runtime" is a part of the application itself: "Running" there does not mean that an agent is at work.

## New versions

When a newer version of the application was released, a notice appears at the bottom of the sidebar, for example "Version 1.2.0 is available. Version 1.1.0 is installed."

- "Open the release page" opens the page of that version on GitHub in your browser. There you can read what changed and download it.
- "Hide this notice" hides the notice until you start the application again, or until a still newer version is found.

The application downloads and installs nothing by itself. To use the new version, install it yourself.

To look for a new version, the installed application asks GitHub which version is the latest, about 10 seconds after each start and then every 24 hours while it runs. GitHub sees the IP address that the request comes from and that it comes from this application. The request names no account, not even while you are signed in, and it does not say which version you have. If GitHub cannot be reached, the application says nothing and asks again 24 hours later, or after the next start.

## Keep your GitHub account safe

You sign in to MyManDev with your GitHub account. MyManDev has no password of its own: whoever can sign in to that GitHub account can use your MyManDev account. Turn on two-factor authentication for that GitHub account in GitHub's settings. The "Account" screen shows the same recommendation.

## Not available yet

- The content of "Tasks".
- Renaming or archiving a workspace or a project, and removing a project.
- Choosing how long an invitation lasts: every invitation lasts 7 days.
