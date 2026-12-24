# MyManDev user guide

This guide is for people who use the MyManDev desktop application. It describes what the application does today. The application is still in development, so some screens are placeholders, and this guide grows with it.

## Pages

- [Account and devices](account-and-devices.md): signing in with GitHub, renewing the sign-in, signing out, managing the devices of your account, and adding the AI providers that your agents use.
- [Workspaces and projects](workspaces-and-projects.md): creating a workspace and a project, and opening them.
- [People and roles](people-and-roles.md): the owner, the admins, and the members, what each may do, handing over the ownership, removing a person, and leaving.
- [Inviting people and answering join requests](inviting-people.md): invitation codes, approving, denying, or blocking a request to join, and checking who joined recently.
- [Joining a workspace](joining-a-workspace.md): joining with an invitation code, and asking to join with a workspace ID.

## The screens

The sidebar on the left lists the screens of the selected workspace: "Home", "Account", "People", "Join", and "About". Below them it lists your workspaces, and the projects of the selected workspace.

- "Home" shows the selected workspace and its projects: choose a project to open it. It also says when new claims are on the "People" screen. While this device is not signed in, "Home" asks you to sign in, and while you have no workspace, it offers to create one or to join one.
- "Account" shows this device and its sign-in, every device of your account, and the AI provider connections of this device.
- "People" shows the people of the selected workspace, and for the owner and the admins also the recent claims, the open invitations, and the join requests.
- "Join" lets you join a workspace with an invitation code, or ask to join one with its ID.

When you open a project, its screens appear: "Chat", "Tasks", "Decisions", and "Permissions". "Tasks" has no content today. "Decisions" shows the questions that agents ask, and the number beside its name says how many wait for an answer from this computer. Only the agent's owner can answer, on the computer that hosts the agent.

A project also has a side panel with two tabs. "Agents" lists the runs in progress, the project's agents with what each one does now, and the finished runs: "New agent" creates an agent that runs on this computer, and "Stop run" stops one of its runs. "Repositories" lists Git repositories on this computer: "Add a repository" adds one, and the panel shows its branch and its changes. The panel only reads repositories. An agent changes files in a repository only with a permission that you grant on the "Permissions" screen. The list of repositories on this computer is not kept after the application restarts.

## Keep your GitHub account safe

You sign in to MyManDev with your GitHub account. MyManDev has no password of its own: whoever can sign in to that GitHub account can use your MyManDev account. Turn on two-factor authentication for that GitHub account in GitHub's settings. The "Account" screen shows the same recommendation.

## Not available yet

- The content of "Tasks".
- Renaming or archiving a workspace or a project, and removing a project.
- Choosing how long an invitation lasts: every invitation lasts 7 days.
