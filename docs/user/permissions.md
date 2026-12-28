# Permissions

A new agent has no permissions. You decide what it may do, one permission at a time, on the project's "Permissions" screen. Each permission is for one agent, and for one repository or one AI provider connection.

Only the agent's owner grants permissions, and only on the computer that runs the agent. The role in the workspace does not matter: the workspace's owner and the admins cannot grant permissions to your agent, and the application does not show them its permissions.

## What each permission allows

| Permission         | In plain words                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider.use`     | Send requests to the AI provider with your API key. Every run needs it, and the provider may charge you for the requests.                    |
| `repo.read`        | List and read the files of the repository, and see its Git status and changes. Every other permission on a repository needs it to be of use. |
| `repo.write`       | Create, change, move, and delete files in the linked folder.                                                                                 |
| `git.commit`       | Create commits on the current branch, in your name.                                                                                          |
| `git.push`         | Push the current branch to its upstream, with your Git access.                                                                               |
| `terminal.execute` | Run any command on your computer, as you. **This is not limited to the repository.**                                                         |

No permission includes another one. An agent with `repo.write` alone cannot read, and in practice it cannot write either: without `repo.read` on the chosen repository, the agent gets nothing to work with there.

A useful start is `provider.use` and `repo.read`: the agent can then answer questions about the repository and change nothing.

### What an agent can and cannot read

With `repo.read`, an agent can read any text file in the linked folder, also files that Git ignores and changes that you have not committed. It reads at most the first 128 KiB of a file.

It cannot read these:

- The `.git` folder, symbolic links, and files that have another hard link.
- Files and folders whose name usually means a secret, for example `.env` and names that start with it (but `.env.example` and `.env.sample` can be read), `.npmrc`, `.netrc`, `credentials.json`, `.ssh`, `.aws`, `.kube`, files that end in `.pem`, `.key`, `.pfx`, or `.tfstate`, and SSH keys such as `id_rsa`.

**These files are recognised by their name only.** A password in an ordinary file, for example in a source file or a settings file, is read like any other text and sent to the AI provider. Keep such files out of a folder that an agent may read.

### What an agent cannot write

With `repo.write`, an agent also cannot change the files listed above, nor files that usually make a computer run something: Git hooks, `package.json`, `Makefile`, `Dockerfile`, files that start with `docker-compose`, everything in a folder `scripts`, `.githooks`, `.husky`, `.devcontainer`, `.claude`, or `.circleci`, the workflows and actions of GitHub and its `CODEOWNERS` file in `.github`, `.gitlab-ci.yml`, `tasks.json` and `launch.json` in `.vscode`, and some settings of test and build tools.

This list cannot be complete. A changed source file or test also runs when you, or your build server, run the project. **Read the changes before you run, commit, or push them.** The application keeps no copy of the earlier files and has no undo.

### Commits and pushes

- A commit has your name and e-mail address, as Git on your computer has them for this repository. Without them, the commit is refused. The application does not mark the commit as made by an agent.
- An agent can commit the files that it names, or everything that is staged. That includes what you staged yourself, so do not leave changes staged that should not be committed.
- A push goes only to the upstream of the current branch, and never with force. It uses the Git access that is set up on your computer. It is refused when the upstream has commits that the branch does not have.
- A push is refused when the repository's own configuration in `.git/config` holds one of a list of settings that can start a program or change where the push goes, for example `core.sshCommand`, any `credential` setting except `username` and `useHttpPath`, or a separate push address for the remote that the push goes to. A deploy key that you set up for one repository in this way does not work for an agent's push. The same settings in your global Git configuration keep working.
- A push goes to the address that the repository has for its remote. On a repository folder that you got from somebody else, check that address before you grant `git.push`.
- The Git hooks of the linked repository, and those of your own Git configuration, do not run for these commits and pushes. A check in a hook does not protect you here.
- The commit is refused when the agent names a file that a Git filter on your computer stores in another form, for example with Git LFS or git-crypt. Commit such a file yourself, or stage it and let the agent commit what is staged. The file `.gitattributes` decides which files have a filter, and an agent that may write files can change it, so review a change of that file.

### Commands on your computer

The screen marks `terminal.execute` with "Highest risk", and the others with "Standard risk". A command starts in the repository, but nothing keeps it there. It can do what you can do on this computer:

- Read and change files outside the repository.
- Read the files that `repo.read` refuses, and write the files that `repo.write` refuses.
- Read passwords and keys that are stored for you, also those of AI providers.
- Use the network, and so send files and keys to anywhere.
- Commit and push, also when the agent does not have `git.commit` or `git.push`.

What an agent reads can mislead it, and a text in a repository can have been written for that purpose. Grant `terminal.execute` only for a repository whose content you trust, and for as short a time as you need. While a command runs, you see it and can stop it (see [Stop a command](agents-and-runs.md#stop-a-command)).

## Grant a permission

1. On the project's "Permissions" screen, under "Grant a permission", choose the agent.
2. Choose the permission.
3. Choose the repository or the AI provider connection.
4. At "Expires", choose when the permission ends: "Does not expire", "1 hour", "1 day", "7 days", or "30 days".
5. Choose "Grant".

For `terminal.execute`, the button is "Grant after confirming". The screen then says once more what this permission allows, and "Confirm and grant" grants it. This permission always ends: "1 day" is proposed, and 30 days is the longest.

"Permissions of this agent" lists what the agent has and when each permission ends. Wait until a new permission stands there before you ask for a run, because a run that starts earlier can fail. An expired permission stays in the list with the word "Expired" and allows nothing. If the agent still needs it, grant it once more.

An agent can have at most 100 permissions, and you can grant at most 200 in 24 hours.

## Take a permission away

At the permission, choose "Revoke". The application does not ask first. You can grant the permission again at any time.

You can revoke on any of your computers. The list of agents marks an agent that runs on another one with "(on another device)". For such an agent you can only revoke permissions, not grant new ones.

A permission also ends by itself:

- When it expires.
- When the repository is removed from the project, or the AI provider connection is removed.
- When the agent is disabled, for example because you leave the workspace or remove the agent's computer from your account.

## What happens when a permission ends

The application checks the permission again before every action of an agent, so the agent can start nothing new with it.

- **Work in progress stops.** If the agent is doing something with this permission at that moment, for example running a command, that is stopped, and the run ends as "Cancelled".
- **Without `provider.use`, the run ends**, because the agent can send nothing more to the AI provider.
- **Without `repo.read`, the run ends** if the agent already did something in the repository, for example read a file or ran a command. If it had only the list of files, the run goes on. The list is not sent again, but the agent can still use its other permissions there. With `terminal.execute`, for example, a command can still read files.
- **A run that waits for your answer goes on waiting** (see [Questions of an agent](agents-and-runs.md#questions-of-an-agent)). It ends for one of these reasons only after you have answered. To end it at once, stop it.
- **Without another permission, the run can go on.** The agent can still do what its other permissions allow. While it has `terminal.execute`, revoking `repo.write`, `git.commit`, or `git.push` does not keep it from changing files, committing, or pushing.

**Revoking does not undo or take back anything:**

- Changed files, commits, and pushes stay.
- What was sent to the AI provider stays there, under the rules of that provider.
- Answers in the chat stay, with everything that they quote.
- What a command did stays: copies of files, programs that it installed or left running, and everything that it sent over the network.

If an agent had `terminal.execute` and you no longer trust what it did, revoking is not enough. Look for programs that still run, and replace the passwords and keys that are stored on this computer.

## What is sent to the AI provider

Your computer sends the following directly to the AI provider of the connection that you chose for the run. It does not go through the MyManDev server.

- The message from which you asked for the run.
- With `repo.read`: the names of the repository's files, the content of every file that the agent reads, and the Git status and changes that it looks at.
- The output of the commands that the agent runs. The path of the repository's folder is taken out of it. Other paths, names, and secrets in the output are not.
- What the agent did earlier in the same run, also its questions to you and your answers. A run has several steps, and each one sends the earlier ones again.
- Fixed instructions of the application, for example which tools the agent has. They hold nothing about you or your project.

The agent decides which files it looks at. You cannot choose single files, and the application does not ask before a file is sent. What the provider does with the data depends on your agreement with that provider.

The MyManDev server gets the agent's answer, because it is a chat message, and the agent's questions to you with your answers, but not the files that the agent read. Your API key goes only to its provider.

The rest of the chat, the names of the people, and other repositories are not sent, unless they stand in a file or an output that the agent looks at.

## Who sees what

- The application shows the permissions of an agent only to its owner. But the server also sends the applications of the others in the workspace which permission an agent got, for which repository, and until when, and that it lost one. No screen shows this to them today.
- Your computer keeps a record of what your agents did with their permissions, and of what was refused, in files on this computer. They hold the beginning of each command, so a password in a command can be in them. No screen shows this record today.

## Not possible today

- Granting a permission for single files or folders.
- Confirming each action of an agent before it happens.
- Seeing in the application what an agent changed, or which files it read.
