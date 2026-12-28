# Agents and runs

An agent does work that you ask for in a project's chat, with the help of an AI provider, and answers there. With your permission it can also read a repository, change files, commit, push, and run commands. It never starts by itself: each time you ask it for something, that is one run.

An agent runs on the computer on which it was created, with the AI provider connection and the API key of that computer. It does not run on the MyManDev server. It works only while that computer is awake and the application is open and connected there.

## Before the first run

1. Add an AI provider connection on the "Account" screen, with an API key and a model (see [AI providers](account-and-devices.md#ai-providers)).
2. Create an agent in the project, on the same computer.
3. On the project's "Permissions" screen, grant the agent `provider.use` on that connection. Without it, every run fails before it starts.
4. If the agent should work with a repository, add, register, and link the repository (see [Repositories](repositories.md)), and grant the agent `repo.read` on it. Without `repo.read`, the agent cannot use any other permission on that repository either (see [Permissions](permissions.md)).

## Create an agent

In the project's side panel, on the "Agents" tab, choose "New agent". Enter a name and choose "Create agent".

- You own the agent. Only you can ask it for a run, grant it permissions, and stop its runs.
- Everyone in the workspace sees the agent, its owner, and its runs.
- Every member of the workspace can create agents.
- The agent stays on this computer. It cannot be moved to another one, also not to another computer of yours.
- A new agent has no permissions. "Open Permissions" takes you to the screen where you grant them.
- A name has at most 64 characters, and two agents can have the same name.

A project has at most 20 agents that are in use, and you can create at most 20 agents in 24 hours.

An agent cannot be renamed, switched off, or removed in the application today. It is disabled when its owner leaves the workspace or is removed from it, and when its computer is removed or revoked in the owner's account. A disabled agent does not run again, and its permissions end. Signing out does not disable it.

## Ask for a run

You ask for a run from one of your own messages, on the computer that runs the agent.

1. Write what the agent should do as a chat message and send it.
2. At that message, choose "Run with agent".
3. Choose the agent and the AI provider connection.
4. Choose a repository, or "No repository". The list has only the project's repositories that you linked to a folder on this computer. If the list has only one, and its folder is added on this computer now, it is already chosen.
5. Choose "Continue", check what the screen shows, and choose "Request run".

The run then waits in the queue. It starts by itself when all of this is true:

- The project is open in the application on this computer. A screen outside the project, such as "Home" or "Account", closes it, and a run in the queue then waits until you open the project again. A run that has started goes on when you leave the project, but **it ends when you select another workspace**, unless it waits for your answer. The application asks before it ends a run in this way.
- This computer is signed in and connected.
- The agent has no other run in progress, also not one that waits for your answer. An agent does one run at a time, the oldest first.

If the screen says that it is not known whether the run was created, look at the "Agents" tab before you ask again. Asking again creates another run.

### What the agent knows

**The agent gets only the message from which you asked.** It does not get the rest of the chat, earlier runs, or who wrote the message. Put everything that it needs into that one message.

If you chose a repository and the agent has `repo.read` on it, the agent also gets a list of the repository's files and can read them. The list names at most 1,000 files, and the agent can find others by looking into folders. After every start of the application, the folder must first be added again with "Add a repository". Otherwise the run goes without the repository, and the form says so.

[What is sent to the AI provider](permissions.md#what-is-sent-to-the-ai-provider) says what goes to the AI provider during a run.

### What you get back

The agent's answer appears in the chat as a message of the agent. Everyone in the workspace can read it, also what it quotes from your repository. An answer that is too long for a message is cut, and says so. Lists, tables, code, and other formats show as such, and an address in it is text that you can copy, not a link.

Changes that the agent made to files are in the linked folder on your computer. Look at them with Git, as you would look at the changes of another person, before you commit, push, or run anything.

## Follow a run

The "Agents" tab shows three lists.

- "Runs in progress" shows each run that is not finished, with its state and when it was created. The list is there only while there is such a run.
- "Agents" shows each agent, its owner, and what it does now. "No run" means that it has nothing to do.
- "Recently finished runs" shows how the last runs ended and when.

| State               | What it means                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| "Queued"            | The run was requested and has not started.                                                                    |
| "Running"           | The agent is at work.                                                                                         |
| "Waiting for input" | The run waits for an answer from the agent's owner (see [Questions of an agent](#questions-of-an-agent)).     |
| "Completed"         | The agent finished, and its answer is in the chat.                                                            |
| "Failed"            | The run could not finish. The reason stands below.                                                            |
| "Cancelled"         | The run was stopped, for example by the agent's owner or because a permission ended. The reason stands below. |

Everyone in the workspace sees these states and reasons.

## What ends a run

The reason of a run is a sentence that says what happened and what you can do. These are the usual ones:

- **A permission is missing or ended.** "Failed before the run started because the agent may not use this AI provider connection" means that `provider.use` is missing. "Stopped because a permission that the run relied on was revoked or expired" means that it ended during the run. Grant it on the "Permissions" screen and ask again.
- **The computer stopped working on it.** The run ends when the application quits, the computer restarts or goes to sleep, or the connection to the server is lost, also for a short time. It also ends when you sign out or your sign-in ends.
- **You selected another workspace.** The application can check the permissions of an agent only in the selected workspace, so it asks before you leave the workspace of an agent at work. When you switch all the same, the run shows as "Failed". Select the workspace again, ask again, and stay in it while the run works. Only a run that waits for your answer goes on waiting.
- **The AI provider said no.** The API key was not accepted, there is a billing problem, the provider is overloaded, or it could not be reached. The sentence says which.
- **The run reached a limit.** In one run an agent can ask the AI provider at most 30 times and use at most 400,000 tokens. Ask for something smaller, or split the work into several requests. An agent can also use its tools at most 100 times in a run. After that it gets no more from them, but the run goes on. A question to you counts as one use of a tool, and going on after it takes one more of the 30 requests.
- **You did not answer in time.** The run fails when a question of the agent has no answer after 24 hours.
- **The answer may be missing.** "The agent finished, but it is not known whether its answer reached the chat" means that you should look in the chat before you ask again.
- **The agent or its owner is gone.** The run is cancelled when the agent is disabled, for example because its owner was removed from the workspace.

**A run never continues after it ended.** Ask again to start a new one. What the ended run already did stays: changed files, commits, and pushes are not undone. So look at the repository before you ask for the same work again.

## Stop a run

As the agent's owner, on the computer that runs the agent, choose "Stop run" in "Runs in progress". The application does not ask first. The run shows as "Cancelled" once the server confirms it. A run that is still in the queue does not start, and one that waits for your answer ends without it.

Stopping ends the request to the AI provider and stops the commands that the run started. **It does not undo anything:**

- Files that the agent changed stay changed, and its commits stay. A push that reached the remote stays there, and one that was on its way may still arrive.
- What was sent to the AI provider stays sent.
- An answer that was already on its way can still appear in the chat.
- A program that a command left running in the background may go on. Look for it yourself if you are not sure.
- If a commit was interrupted, Git may say that another Git process seems to be running. Make sure that none is, then delete the file `index.lock` in the repository's Git folder.

If you quit the application before the server confirmed the stop, the stop can be lost. A run that was in the queue then starts later. A run that was at work shows as "Failed".

## Stop a command

An agent with the permission `terminal.execute` can run commands on this computer. While one runs, "Commands running now" stands at the top of every screen, with the text of each command and when it started.

"Stop" ends that command and the programs that it started. It does not end the run: the agent learns that the command was stopped, goes on, and may run another command. To end everything, use "Stop run".

"Stop" does not undo what the command already did, and a program that it left running in the background may not be reached. A long command is shown only in part, and one with hidden characters shows as "This command cannot be shown.". You can stop both.

The application also ends a command after 10 minutes, or when it has written more than 256 KiB of output.

## Questions of an agent

An agent can ask you a question in the middle of a run, when it cannot go on well without a decision from you. The run then shows as "Waiting for input", and it goes on when you have answered. The agent itself decides whether it asks. In one run it can ask at most 3 questions, one after the other.

**You find the question on the project's "Decisions" screen**, under "Waiting for an answer". A number beside "Decisions", at the top of the project, says how many questions of the open project wait for an answer from this computer. The application does not notify you in another way.

To answer, choose one of the answers that the agent offers, if it offers any, or write your own with at most 4,000 characters. Then choose "Send answer". You cannot change an answer later.

- **Only the agent's owner can answer**, and only on the computer that runs the agent. On your other computers, and for the other people, the screen shows the question without a way to answer it.
- **You have 24 hours.** Without an answer in that time, the run fails.
- **An answer gives the agent no permission.** Also after a "Yes", it can do only what its permissions allow. You give those on the "Permissions" screen alone (see [Permissions](permissions.md)).
- **Everyone in the workspace can read the question and your answer.** Never write a password, a key, or another secret into an answer, also when the agent asks for one.
- **Your answer goes to the agent's AI provider.** To go on with it, the agent asks the provider once more, and you pay for that request like for every other one.

Leave the application open and connected while a question waits. The run ends when the application quits, the computer restarts or goes to sleep, the connection to the server is lost, also for a short time, or you sign out. It also ends when your sign-in ends or you renew it, so answer first. Your answer then does not reach the agent any more, and the question moves to "Earlier decisions" once the application is connected again and the project is open. Until then, or until the 24 hours have passed, it still shows as waiting. You can open other screens, projects, and workspaces meanwhile, and come back to answer.

If a permission that the run needs ends while a question waits, the run goes on waiting and fails only after your answer. Grant the permission again before you answer, or stop the run. The run also fails after your answer when you removed the API key meanwhile. When you replaced the key or changed the model, it goes on with the new one.

If you do not want to answer, stop the run (see [Stop a run](#stop-a-run)).

## Limits

- An agent has at most 10 runs that are not finished, and gets at most 100 new runs in 24 hours.
- Runs with a Codex connection have only been tested with a simulated provider, not with OpenAI's real service, so they can still fail.
- Questions of an agent have only been tested with a simulated provider as well, for every AI provider.

## Not possible today

- Renaming, switching off, or removing an agent, and moving it to another computer.
- Asking another person's agent for a run.
- Continuing a run that ended.
