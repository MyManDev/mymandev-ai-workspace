# Two-account test on two computers

The manual test of #29 and of the device list of #95: two installations of the desktop application on two computers, signed in with two GitHub accounts, against one local API. The Project Manager ran scenarios 1 to 11 below on 2026-11-20, on Windows and macOS against PostgreSQL 18, and all passed. The [presence check](#presence-check), the [checks of newer features](#checks-of-newer-features), and the [device list checks](#device-list-checks) have not been run yet. The check with one GitHub account on two clients is in [Two clients with one account](../../packages/database/README.md#two-clients-with-one-account).

Names used below:

- "The first account" and "the second account" are the two GitHub accounts.
- "Installation 1" is the desktop on the first computer, which also runs the API and the database. It signs in with the first account.
- "Installation 2" is the desktop on the second computer. It signs in with the second account.

## Setup

The API listens on a loopback address only (`API_HOST`), and a development build of the desktop accepts `http` only on `127.0.0.1` and `localhost` (`apps/desktop/src/main/api-origin.ts`). The second computer therefore reaches the API through an SSH port forward. An API on a public HTTPS address, which two computers on different networks could reach without a forward, waits for the hosting decision (#96).

1. On the first computer, set up PostgreSQL 18, its two roles, and the migrations, as [Local PostgreSQL 18](../../packages/database/README.md#local-postgresql-18) describes.
2. Register a development GitHub App as [Register the app](GITHUB-APP.md#register-the-app) describes. The second account signs in through the same app, so the app must be public (step 6 there): a private app can be authorized only within the account that owns it. This test does not need the webhook.
3. Copy `apps/api/.env.example` to `apps/api/.env`, and set `NODE_ENV=development`, `API_PUBLIC_ORIGIN=http://127.0.0.1:3000`, `API_GITHUB_CLIENT_ID` and `API_GITHUB_CLIENT_SECRET` of the app, and `DATABASE_URL` with the application role. Start the API with `npm run dev -w @mymandev/api` ([API README](../../apps/api/README.md#start-locally)).
4. On the second computer, forward port 3000 to the first computer, for example with `ssh -L 3000:127.0.0.1:3000 <user>@<first computer>`, and keep the connection open. The second computer's desktop and browser then reach the API at `http://127.0.0.1:3000` too, which is the origin of GitHub's callback.
5. On each computer, check out the same commit, run `npm ci`, and start the desktop with `MYMANDEV_API_ORIGIN=http://127.0.0.1:3000 npm run dev -w @mymandev/desktop`. In PowerShell, set `$env:MYMANDEV_API_ORIGIN = "http://127.0.0.1:3000"` first.

An installation holds one account at a time. If one is still signed in to another GitHub account, choose "Remove this device" on its "Account" screen first.

Two operating system users on one computer, as in [Two clients with one account](../../packages/database/README.md#two-clients-with-one-account), can rehearse the steps, but #29 asks for two physical devices.

The desktop subscribes only to the selected workspace (`apps/desktop/src/main/workspace/service.ts`), so changes in a workspace arrive live only while it is selected. What the API sends to the account arrives whichever workspace is selected, for example the approval of a join request or the removal from a workspace. Keep the workspace of a step selected on both installations, and keep the screen that the step names open.

## Scenarios

Each step names the installation that acts. "Expected" is what passing looks like.

1. **Sign-in on both installations.**
   - On each installation, choose "Sign in with GitHub" on the "Account" or "Home" screen. In the browser, compare the code on the page "Confirm sign-in to MyManDev" with the pairing code in the application, then choose "Continue". If the default browser is signed in to the other GitHub account, choose "Use another browser" instead ([Account and devices](../user/account-and-devices.md#sign-in-with-github)).
   - Expected: each "Account" screen shows the GitHub login of its own account.
2. **Creating a workspace and a project, and copying the workspace ID.**
   - Installation 1: choose "Create a workspace" on the "Home" screen, or "New workspace" in the sidebar, enter a name, and choose "Create". Then choose "New project" in the sidebar, enter a name, and choose "Create".
   - Installation 1: on the "People" screen, choose "Copy" next to "Workspace ID:".
   - Expected: the workspace is selected and its project is listed in the sidebar. The "People" screen says "The workspace ID was copied."
3. **Inviting a person; the second account joins with the code.**
   - Before the second account joins, open another screen than "People" on installation 1, such as "Account", for scenario 4.
   - Installation 1, in the workspace of scenario 2: on "People", enter a name under "Add a person" and choose "Add person". Choose "Invite" on that person, who shows "Not claimed yet", then "Create the invitation". Choose "Select the code", copy it, pass it to the second computer privately, and choose "Close".
   - Installation 2: on the "Join" screen, paste the code into "Invitation code" and choose "Preview". Check that "Invited by" shows the first account's GitHub login. Choose "Join the workspace", then "Join".
   - Expected: installation 2 says "You joined the workspace." and lists the workspace. Its project shows once the workspace is selected; if another workspace was selected before, choose "Open this workspace". Installation 1 lists the person with the second account's GitHub login on "People"; check this in scenario 4, because opening "People" before it would take the sidebar's dot away.
4. **Recent claims marked "New", and the sidebar's dot.**
   - Expected: on installation 1, the "People" item in the sidebar has a dot. On "People", "Recent claims" shows the claim of scenario 3, marked "New", with "Joined with an invitation". Once the claim was shown, the dot goes away.
5. **A join request by workspace ID, arriving live, approved.**
   - Scenarios 5, 6, and 7 each need a workspace of the first account in which the second account is not a member and was not denied in the last 24 hours. Create a new workspace on installation 1 for each, as in scenario 2, and copy its ID. An account can create 10 workspaces in 24 hours.
   - Installation 1: select the new workspace and open "People".
   - Installation 2: on "Join", under "Ask to join with a workspace ID", paste the ID into "Workspace ID" and choose "Ask to join".
   - Expected: the request appears under "Join requests" on installation 1 without "Refresh the join requests".
   - Installation 1: choose "Approve", keep or change "Name in this workspace", and confirm.
   - Expected: installation 2 lists the workspace, and "Your join requests" shows the request as "Approved". On installation 1, "Recent claims" shows the claim with "Joined through a join request".
6. **A denied request, and the 24-hour rule for a new request.**
   - Installation 2 asks to join a new workspace, as in scenario 5. Installation 1 chooses "Deny" and confirms.
   - Expected: installation 2's "Your join requests" shows the request as "Denied" under "Earlier requests".
   - Installation 2 asks to join the same workspace again.
   - Expected: refused, with a message that the same workspace can be asked again 24 hours after a denial.
7. **Blocking, the refusal of a blocked account, "Unblock" with its question, and an immediate new request.**
   - Installation 2 asks to join a new workspace, as in scenario 5. Installation 1 chooses "Block" and confirms.
   - Expected: installation 1 lists the account under "Blocked accounts".
   - Installation 2 asks to join the same workspace again.
   - Expected: refused with "The workspace does not take your request: it has paused new requests, or it has blocked your account. Ask its owner or an admin."
   - Installation 1: choose "Unblock". Expected: the application asks first. Confirm.
   - Installation 2 asks to join the same workspace again at once.
   - Expected: the request is pending, and it appears under "Join requests" on installation 1.
8. **"Deny and invite instead": the requester claims the predefined person.**
   - Installation 1, in the workspace of scenario 7, with the pending request: enter a name under "Add a person" and choose "Add person", because "Deny and invite instead" is offered only while the workspace has people who have not joined yet. Then choose "Deny and invite instead" on the request, choose that person under "Person to invite", and choose "Create the invitation, then deny". Select and copy the code, and pass it to the second computer privately.
   - Installation 2: join with the code, as in scenario 3.
   - Expected: installation 2 is a member as the predefined person. On installation 1, "Recent claims" shows the claim with "Joined with an invitation".
9. **"Make admin", "Make member", an ownership offer, its withdrawal, and its acceptance on the other installation.**
   - In the workspace of scenario 3. "Make admin" and "Offer ownership" work only from a device that was registered at least 72 hours earlier. From a newer device, installation 1 is refused with "Promoting an admin and offering the ownership need a device that was registered at least 72 hours ago. Use an older device, or try again later." (`device_too_new`, ADR 0014). On 2026-11-20 this refusal was seen, and the step passed after the 72 hours.
   - Installation 1: choose "Make admin" on the second account's person; it runs without a question. Expected: the person's role is "Admin". Then choose "Make member" and confirm. Expected: the role is "Member" again.
   - Installation 1: choose "Offer ownership" on the same person and confirm. Expected: installation 2 shows "You are offered the ownership of this workspace until" a date, with "Accept the ownership".
   - Installation 1: choose "Withdraw the offer"; it runs without a question. Expected: installation 2 no longer shows the offer.
   - Installation 1 offers the ownership again. Installation 2 chooses "Accept the ownership" and confirms.
   - Expected: on both installations, the second account's person is "Owner" and the first account's person is "Admin".
10. **Removing a claimed member, and leaving a workspace.**
    - Installation 1, in the workspace of scenario 5: choose "Remove" on the second account's person and confirm.
    - Expected: installation 1 lists the person under "Former members". Installation 2 no longer lists the workspace, without a restart.
    - Installation 2, in the workspace of scenario 8: on "People", choose "Leave this workspace" and confirm.
    - Expected: installation 2 says "You left the workspace." Installation 1 lists the person under "Former members" without a restart.
11. **The device lists of both accounts, and project chat in both directions, including a message held while the connection was down.**
    - On each installation, open "Account". Expected: "Devices" lists the installation's own device under "Active devices", marked "This device".
    - Both installations open the project of scenario 2 on its "Chat" screen. Installation 1 writes a message and sends it with Enter. Expected: installation 2 shows it with the author's name, without a restart. Then installation 2 sends one. Expected: installation 1 shows it.
    - Take installation 2's connection down, for example by ending the SSH port forward. Installation 2 sends a message. Expected: it shows under "Messages waiting to be sent" as "Waiting for the connection".
    - Open the port forward again. Installation 2 reconnects on its own, or at once with "Retry now". Expected: the message is sent, and installation 1 shows it.

## Presence check

The presence item of #29. Run it right after scenario 4, in the workspace of scenario 2, of which both accounts are members since scenario 3. Not earlier: opening "People" on installation 1 before scenario 4 would show the claim and take the sidebar's dot away.

The "People" screen shows "Online" after the role of an active person who has joined while at least one of their devices is connected with this workspace selected, and "Offline" otherwise. An installation that is not connected shows neither, for anyone.

1. Both installations select the workspace of scenario 2 and keep "People" open.
   - Expected: on each installation, the first account's person and the second account's person both show "Online", without a restart.
2. Take installation 2's connection down, for example by ending the SSH port forward.
   - Expected: installation 1 shows the second account's person as "Offline" and its own person as "Online", without a restart. Installation 2 shows neither "Online" nor "Offline" for anyone.
3. Open the port forward again. Installation 2 reconnects on its own, or at once with "Retry now".
   - Expected: both installations show both people as "Online" again.

## Checks of newer features

What the application gained after the run of 2026-11-20 and only two accounts can show. Run them after the scenarios and before the device list checks, which end the second account's device.

1. **A project created while both accounts are members.** Both installations select the workspace of scenario 2.
   - Installation 1: choose "New project" in the sidebar, enter a name, and choose "Create".
   - Expected: installation 2 lists the project in the sidebar, without a restart.
2. **A message that arrives while the other person writes.** Both installations open the project of scenario 2 on its "Chat" screen.
   - Installation 2 types a message and does not send it. Installation 1 sends one.
   - Expected: installation 2 shows the new message, and its typed text and the focus stay.
   - Installation 2 scrolls up until the newest message is out of view. If the chat is too short for that, make the window smaller. Installation 1 sends another message.
   - Expected: installation 2 stays where it is and shows "New messages", which leads to the new message.
   - Installation 2 opens the "Home" screen and then the project's chat again. Expected: the typed text is still there.
3. **The notice of an ownership transfer.** The transfer of scenario 9 put it into the sidebar of both installations.
   - Expected: installation 2 says "You became the owner of the workspace" with the workspace's name. Installation 1 says that the second account's person became the owner of that workspace "and you became an admin." Each notice shows the time and stays on every screen until "Dismiss" is chosen.
4. **A person who left comes back.** The workspace of scenario 8, which installation 2 left in scenario 10.
   - Installation 1 adds a person under another name and invites them, and installation 2 joins with the code, as in scenario 3.
   - Expected: installation 2 lists the workspace again. On installation 1, "People" lists the second account's GitHub login at the new person, and the earlier person stays under "Former members".
5. **Pausing join requests, and withdrawing one.**
   - Installation 1: create a new workspace, copy its ID, and choose "Pause new requests" on "People". Installation 2 asks to join it, as in scenario 5.
   - Expected: refused with the sentence of scenario 7.
   - Installation 1: choose "Accept new requests again". Installation 2 asks again.
   - Expected: the request appears under "Join requests" on installation 1.
   - Installation 2: choose "Withdraw" on the request under "Your join requests" and confirm.
   - Expected: the request leaves "Join requests" on installation 1, without "Refresh the join requests".
6. **An agent's run as the other person sees it.** This needs an API key of an AI provider on installation 1, and the provider bills the run. Both installations open the project of scenario 2.
   - Installation 1 connects the provider, creates an agent, lets it use the connection, and starts a run from a chat message, as [Agents and runs](../user/agents-and-runs.md) describes.
   - Expected: installation 2 lists the agent and the state of its run, without "Stop run", and shows the agent's answer in the chat.
7. **A question of an agent.** The agent, the project, and the provider of check 6.
   - Installation 1: send a message that makes the agent ask, for example "Before you answer, ask me whether the title should be blue or green", and start a run from it. The model decides whether it asks. If it does not, write it more clearly and start another run.
   - Expected: both installations show the run as "Waiting for input" and the question on the "Decisions" screen. Only installation 1 shows the number beside "Decisions" and the form with "Send answer".
   - Installation 1: answer the question.
   - Expected: on both installations the question moves to "Earlier decisions" with the answer, the run goes on, and the agent's answer in the chat fits the one that was given.
   - Record the provider and the model: until this check, the tool behind it was tried only with a stand-in for the provider.

## Device list checks

These checks of #95 are still open: sign-out, "Remove this device", revoking another device as lost, and lifting the registration lock, each of which must update the device list without a restart. The device list loads again when `account.device_registered` or `account.device_revoked` arrives, when the connection reaches `connected`, and after a device action on the same installation (`apps/desktop/src/main/devices/service.ts`).

The checks need two active devices of one account. After the scenarios, installation 1 is device A of the first account. Sign the first account in on the second computer too:

- Installation 2: on "Account", choose "Remove this device" and confirm. This ends the second account's device.
- Installation 2: choose "Sign in with GitHub", and sign in with the first account in the browser. Use "Use another browser" if the default browser is signed in to the second GitHub account. This is device B.
- Expected: on installation 1, with "Account" open, "Devices" shows "A new device was registered on this account" with device B, and lists B marked "New", without a restart.

Keep "Account" open on both installations for the checks.

1. **Sign-out.** Installation 2: choose "Sign out".
   - Expected: installation 2's "Devices" part says "The devices appear once this device is signed in." at once.
   - Installation 1's list does not change: on a sign-out the API sends no frame to the account's other devices, and the list shows no sign-out, so B stays under "Active devices".
   - Installation 2 signs in again with the first account. It is device B again, so installation 1 shows no notice of a new device.
2. **"Remove this device".** Installation 2: choose "Remove this device" and confirm.
   - Expected: installation 1 lists B under "Revoked devices", without a restart. Installation 2's "Devices" part says "The devices appear once this device is signed in."
3. Installation 2 signs in with the first account again. It becomes a new device, C.
   - Expected: installation 1 shows the notice of a new device and lists C marked "New".
4. **Revoking another device as lost.** Installation 1: choose "Revoke as lost" on C and confirm.
   - Expected on installation 1, without a restart: C is listed under "Revoked devices". "After a lost device" shows its advice. "New devices cannot be registered on this account until" shows a time, with "Lift the registration lock".
   - Expected on installation 2: the device can no longer connect, and the application offers "Sign in with GitHub" to add it again.
5. With the lock in force, installation 2 signs in with the first account.
   - Expected: refused with "No new device can be added to this account right now, because one of its devices was reported lost. Lift the lock from another of your devices." Installation 1's list does not change.
6. **Lifting the registration lock.** Installation 1: choose "Lift the registration lock" and confirm.
   - Expected, without a restart: "The registration lock was lifted. New devices can register on this account again." The line with the end of the lock goes away.
   - Installation 2 signs in with the first account. Expected: the sign-in succeeds, and installation 1 shows the notice of a new device and lists it marked "New".

## What the application cannot show yet

- **Renamed projects.** The desktop creates projects but has no way to rename one, so `workspace.project.renamed` cannot be caused from the application.

## Recording a run

Record each run in #29 or in a comment on the issue that the run is for, without logins, email addresses, or local paths:

- the date;
- for each computer: the operating system and its version, the Electron version (the "About" screen shows it), and the commit of its checkout (`git rev-parse --short HEAD`), which should be the same on both;
- the PostgreSQL version;
- for each scenario, the presence check, each check of a newer feature, and each device list check: pass or fail, with the issue number of any problem found.

| Step                                    | Result | Notes |
| --------------------------------------- | ------ | ----- |
| 1. Sign-in                              |        |       |
| 2. Workspace, project, and workspace ID |        |       |
| 3. Invitation                           |        |       |
| 4. Recent claims                        |        |       |
| Presence check, after 4                 |        |       |
| 5. Approved join request                |        |       |
| 6. Denied join request                  |        |       |
| 7. Blocking and unblocking              |        |       |
| 8. Deny and invite instead              |        |       |
| 9. Roles and ownership                  |        |       |
| 10. Removal and leaving                 |        |       |
| 11. Device lists and chat               |        |       |
| Device list 1. Sign-out                 |        |       |
| Device list 2. Remove this device       |        |       |
| Device list 3. New device               |        |       |
| Device list 4. Revoke as lost           |        |       |
| Device list 5. Sign-in during the lock  |        |       |
| Device list 6. Lift the lock            |        |       |
