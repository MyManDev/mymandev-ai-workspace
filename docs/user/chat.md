# Chat

Every project has one chat. It is the first screen that you see when you open a project. Everyone in the workspace can read it, also the messages from before they joined, and everyone can write in it. The answers of agents appear here too (see [Agents and runs](agents-and-runs.md)).

## Read the chat

The chat opens at its newest message. Each message shows a name, "Person" or "Agent", and the time. A line with the date starts each day.

- "Load older messages" shows earlier ones. "This is the start of the chat." says that there are no more. In a very long chat, only the newest messages can be shown, at most 1,000, and the screen says that older ones are not shown.
- While you read further up, the chat stays where you are. When messages of other people or of agents arrive, "New messages" appears and takes you to them.

The message of an agent shows its format, such as headings, lists, tables, bold text, and code. Nothing in it can be clicked: a link shows as its text with the address after it, and a picture as its description and its address. A mark that has no meaning shows as the agent wrote it.

The chat does not mark which messages you have not read.

## Write a message

Write in the field "Message" and choose "Send". Enter sends the message as well, and Shift+Enter adds a line.

- A message has at most 16,000 characters.
- It is plain text. Markdown shows as you typed it, unlike in the message of an agent, and an address does not become a link.
- You cannot change or delete a message after it was sent. Do not write passwords or keys in the chat.

A text that you have not sent yet stays in the field of its project while the application runs, also when you look at another project. It is lost when you quit the application or sign out.

## When there is no connection

You can go on writing while the connection is lost. Your messages then stand under "Messages waiting to be sent", each with its state. A message can also wait there for a short time while you are connected.

| State                                                    | What it means                                                                                                                                          | What you can do      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| "Waiting for the connection"                             | It is sent by itself once you are connected again. Waiting messages go out in the order in which you wrote them.                                       | "Discard"            |
| "Waiting to be sent"                                     | You are connected, and it is sent by itself soon. The server asked to wait a little, or an earlier message goes out first.                             | "Discard"            |
| "Sending…"                                               | It is on its way.                                                                                                                                      | Wait                 |
| "Not sent"                                               | It is not sent again by itself. The reason stands beside it, for example "The server did not find this project."                                       | "Retry" or "Discard" |
| "Waiting for the connection, may have been sent already" | It went out, but the connection was lost before the server answered. The others may already see it. It is sent again by itself once you are connected. | "Discard"            |
| "Waiting to be sent again, may have been sent already"   | The same, but you are connected again, and it is sent again by itself soon.                                                                            | "Discard"            |
| "May have been sent already"                             | It went out, and no answer came. The others may already see it. It is not sent again by itself.                                                        | "Retry" or "Discard" |

A message that is not sent again by itself does not hold up the ones behind it. If you choose "Retry" later, it can stand after them in the chat.

A message that is sent again is stored only once, also when the first attempt had reached the server. Until the server answers, it can stand in the chat and among the waiting messages at the same time. "Discard" does not take a message back that was already sent.

At most 50 messages can wait.

**Waiting messages are kept in memory only.** They stay while just the connection is lost. They are gone when the application quits or crashes, when you sign out, and when you are removed from the workspace.

## Before waiting messages are discarded

The application asks before you do something that would discard waiting messages.

- When you open another project, leave the project for a screen such as "Home", or select another workspace, it asks "Discard the message that was not sent?", or the same about several messages. If one of them may have been sent already, it asks "Discard the waiting message?", and says so. "Keep the message" leaves everything as it is. The other button names what happens, for example "Discard and open project".
- When you select another workspace while an agent is at work on this computer, one question names the agent and the messages. "Stay" keeps both. "Switch workspace" ends the agent's run and discards the messages. If more messages wait by then, the application asks again before it discards them.
- When you close the window, it asks whether to close the window and discard the messages. "Keep" leaves the window open. "Close" discards them, and Enter chooses "Close".

It does not ask about a text that is still in the field. Before you close the window or quit, it does not ask when an agent is at work on this computer, although quitting ends that agent's run (see [What ends a run](agents-and-runs.md#what-ends-a-run)). On Windows and Linux, closing the window quits the application.
