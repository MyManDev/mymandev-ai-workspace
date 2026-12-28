# Repositories

An agent can work with a Git repository that is in a folder on your computer. MyManDev does not copy the repository to its server. The workspace knows only the repository's name, and your computer knows which folder belongs to it.

You find both in the project's side panel, on the "Repositories" tab:

- "In this project" lists the repositories of the project by name. Everyone in the workspace sees the same names.
- "On this device" lists the folders that you added on this computer. Only you see this list.

## Set up a repository for your agents

There are three steps. The second one is needed only once for the project. Each person does the others on their own computer.

### 1. Add the folder on this computer

Under "On this device", choose "Add a repository" and select the folder. It must be the top-level folder of a Git repository, with its working files. The application needs Git 2.15 or later on this computer. If the folder cannot be added, the panel says why.

You can add at most 16 repositories. **The list is empty again after every start of the application**, so add the folder again before you ask for a run with it. The link of step 3 is kept.

### 2. Register the repository in the project

Under "In this project", enter a name at "Register a repository" and choose "Register". Skip this step if the repository is already in the list.

Only the name is sent to the server, not the folder, the address of a remote, or any file. The name has at most 100 characters and no slash or backslash. Everyone in the workspace sees it.

A project has at most 20 repositories, and you can register at most 20 in 24 hours.

### 3. Link the repository to the folder

1. At the registered repository, choose "Link to a folder".
2. Choose one of the folders that you added, and choose "Continue".
3. Your computer then shows a window with the repository's name and the full path of the folder. Check both, and choose "Link". Enter and Escape choose "Cancel" there.

The link says which folder your agents work in. It gives no agent a permission. An agent can read or change the folder only with a permission that you grant (see [Permissions](permissions.md)).

**An agent works in the linked folder itself, not in a copy.** It sees your changes that are not committed, and its own changes stand among yours. If you want to keep the two apart, link a second clone of the repository.

## What the panel shows

For each folder on this computer, the panel shows its name and path, the branch, how far it is ahead of and behind its upstream, how many files are changed, and the remotes. A user name and a password in a web address of a remote (`https://`) are not shown. The panel only reads: you cannot commit or switch branches there.

"Not watching for file changes." means that the panel does not follow this folder all the time. It reads the folder again when you come back to the application's window. To follow it again, choose "Remove" and add the folder again.

"Remove" takes a folder off the list. The folder and its files stay as they are, and so does the link. An agent cannot use the folder until you add it again.

## What the others see

|                                                    | Everyone in the workspace | Only you, on this computer |
| -------------------------------------------------- | ------------------------- | -------------------------- |
| The name of a registered repository                | Yes                       |                            |
| Whether you linked it, and to which folder         |                           | Yes                        |
| The path, the branch, the changes, and the remotes |                           | Yes                        |
| The files                                          |                           | Yes                        |

One thing can still show the others something from your repository: **an agent's answer in the chat.** Everyone in the workspace can read it, also people who have no access to the repository. An agent that may read the repository can quote its files there. An agent that works with the repository also sends parts of it to the AI provider (see [What is sent to the AI provider](permissions.md#what-is-sent-to-the-ai-provider)).

## Unlink or remove a repository

- "Unlink" ends the link on this computer at once. The folder and its files stay as they are. After that, an agent can start nothing new through this link. But a command that is already running goes on, and so does the run, with what the agent already read. To end both, stop the run (see [Stop a run](agents-and-runs.md#stop-a-run)).
- "Remove from the project" removes the repository for everyone, and the application asks first. All permissions on it end, and every computer drops its link. Nothing in any folder changes. Only the person who registered it, the workspace's owner, and the admins can do this. It cannot be undone: a repository that is registered again with the same name is a new one, which everyone links again and for which permissions are granted again.

## When a folder cannot be linked or used

- **It is linked already.** A folder can belong to one registered repository only, also across your projects. A folder inside another linked folder, or around it, is refused as well. Unlink the other one first. If its repository was removed, open that project once, then try again.
- **The folder is a symbolic link or a junction.** Add the repository from its real folder.
- **The folder was replaced.** If you delete the folder and clone the repository again at the same place, the old link usually no longer works. Link it again.
- **The panel says that the linked folder is not in the list.** Choose "Add a repository" and select it again. This is normal after a start of the application.

## Not possible today

- Keeping the list of folders after the application restarts.
- Renaming a registered repository.
- Seeing the files or the changes themselves in the application.
