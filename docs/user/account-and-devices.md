# Account and devices

You sign in to MyManDev with your GitHub account. Each computer where you sign in becomes a device of your account. Everything on this page happens on the "Account" screen. Its part "This device" is about this computer, its part "Devices" lists every device of your account, and its part "AI providers" holds the connections that your agents on this computer use.

## Keep your GitHub account safe

MyManDev has no password of its own: whoever can sign in to your GitHub account can use your MyManDev account. Turn on two-factor authentication for that GitHub account in GitHub's settings. The "Account" screen recommends it too, at the end of its "This device" part.

## Sign in with GitHub

1. Choose "Sign in with GitHub". The button is on the "Account" screen, and also on the "Home" screen while this device is not signed in.
2. Your browser opens, and the application shows a pairing code of 6 digits.
3. Sign in to GitHub in the browser, if you are not signed in there yet.
4. The browser shows the page "Confirm sign-in to MyManDev", with your GitHub login and a code. Choose "Continue" only if the code is the same as the one in the application, and you started this sign-in yourself. Otherwise choose "Cancel".
5. The browser hands the sign-in back to the application. If it does not do this on its own, choose "Return to MyManDev" in the browser.

The application then says which GitHub login this device is signed in to. Check it. If it is not your account, choose "This is not me" (see below).

Finish the sign-in within 10 minutes, or start it again. To stop a sign-in, choose "Cancel" in the application.

### Use another browser

Your default browser may be signed in to another GitHub account. Then choose "Use another browser" instead. You can also choose it while a sign-in waits in the browser that opened.

The application does not open a browser. It shows the sign-in address instead. Choose "Select the address", copy it (Ctrl+C, or Command+C on a Mac), and open it in the browser that you want to sign in with. Then continue as above, and check the pairing code.

Do not share this address with anyone. While the sign-in is open, someone who has the address could sign this device in to their account.

If your browser does not open after "Sign in with GitHub", the application shows the address in the same way.

## This is not me

After a sign-in, the "This device" part shows the GitHub login of this device. If it is not your account, for example because the browser was signed in to someone else's GitHub account, choose "This is not me".

The application asks first, with "Remove from this installation" and "Keep". "Remove from this installation" removes the device from that GitHub account on the server, when it can. When the server does so, the agents on this computer are disabled for good. In either case, the application then deletes the device's key, the account, and the API keys of your AI provider connections on this computer. After that, you can sign in with your own GitHub account.

## Renew the sign-in

A sign-in lasts 30 days. "Signed in until" shows when it ends.

- You can choose "Renew the sign-in" at any time. It is a new GitHub sign-in in the browser, with the same pairing code check. Sign in with the same GitHub account as before. It ends the agent runs at work on this computer, so wait for them first. It also ends a run that waits for your answer, so answer that first.
- From 6 days before the end, the screen asks you to renew the sign-in.
- If a renewal uses another GitHub account, it is refused, and this device stays signed in to its own account.
- After the end, the screen says that the sign-in has ended and asks you to renew it. Once the server refuses this device, the screen offers "Sign in with GitHub" instead. Either way, sign in with the same GitHub account.

## Sign out and remove this device

- "Sign out" signs this device out. The device stays in your account. To use it again, sign in with the same GitHub account. The list on your other devices does not show that this device is signed out. A run that is at work on this computer ends. Your agents here can work again after you sign in. If the server cannot be reached, or does not accept the report of the sign-out, this device is signed out all the same. The server then learns it when it next accepts the report, at the latest when you open the application again.
- "Remove this device" removes this device from your account and deletes its key on this computer. The application asks first. To use this computer again, sign in, and it becomes a new device. Your agents on this computer are disabled for good, and this computer's AI provider connections and their API keys are gone. You have to set up new ones.

This computer holds one account at a time. To sign in here with another GitHub account, first remove this device, or choose "This is not me".

### When the key of this device is missing

Each device has a key of its own, which stays on that computer. If it is gone, the "This device" part says "This device's key is missing." Choose "Sign in with GitHub" to use this computer again. It becomes a new device, which replaces the old one: the agents that the old device hosts are disabled, and their unfinished runs are cancelled. While the registration lock is in force (below), lift it first from another of your devices.

## The devices of your account

The "Devices" part lists the devices of your account. Active devices come first, under "Active devices". Revoked devices follow under "Revoked devices".

Each device shows its name, its platform, when it was created, when it was last seen, when it last signed in, and when its sign-in expires. This computer is marked "This device". A device created in the last 7 days is marked "New".

An account can have at most 20 active devices, and can register at most 10 new devices in 24 hours.

When a sign-in would add the 11th new device in 24 hours, it ends with "This account has added as many new devices as it may in one day." and says in about how many minutes or hours you can try again. Nothing was added to your account. Sign in again after that time.

### Remove or revoke another device

Each other active device has two actions. The application asks before each one.

- "Remove" revokes a device that you no longer use. It can no longer connect.
- "Revoke as lost" revokes a device that was lost or stolen. It can no longer connect, and it also starts the registration lock (below).

To remove this computer, use "Remove this device" in the "This device" part.

After "Revoke as lost", the screen shows "After a lost device":

- End that device's GitHub sessions: open github.com/settings/sessions in your browser and revoke them.
- If the device was unlocked, change your GitHub password.
- Rotate the AI provider credentials that are stored on that device. The server cannot reach them.

"Dismiss the advice" hides it.

### The registration lock

After a device is revoked as lost, no new device can register on your account for 7 days. Your other devices keep working, and they can still renew their sign-in. A computer whose device key was lost also counts as a new device.

While the lock is in force, the "Devices" part says until when, and offers "Lift the registration lock". Lift it only when you are about to sign in on a new device yourself.

### New-device notices

When a new device registers on your account, your other devices that are open and connected at that moment show a notice under "Devices": "A new device was registered on this account", with its name, its platform, and when. A device that was closed or offline then shows no notice, so also check the device list for devices marked "New".

- If it was you, choose "Dismiss the notices".
- If it was not you, choose "This was not me: revoke as lost". This revokes that device as lost and starts the registration lock. Then follow the advice after a lost device.

## AI providers

An agent that runs on this computer works with an AI provider, Claude or Codex, and with your own API key for it. You can add a connection in the "AI providers" part once this device is signed in. Codex is new here: it has only been tested with a simulated provider, not with OpenAI's real service, so a run with it can still fail.

1. Under "Add an AI provider connection", choose the provider, enter a label, for example "Work account", and choose "Add the connection".
2. At the new connection, choose "Enter an API key", choose a model, enter the key, and choose "Store the key".
3. Choose "Check the connection". The application then asks the provider whether it accepts the key and the model, and shows the answer as the status of the connection.

An agent can use the connection only with a permission that you grant on the project's "Permissions" screen (see [Permissions](permissions.md)).

The key is stored encrypted, on this computer only, and the application sends it only to the provider. It is never sent to the MyManDev server, and the application never shows it again. Only the provider and the label of the connection reach the server.

- "Replace the API key" and "Change the model" change what this computer uses. The second button is called "Choose the model" while no model is chosen, or when the provider refused the chosen one. Check the connection again afterwards.
- "Remove the API key" deletes the key from this computer. The connection stays, and agents cannot use it here until you enter a key again. A run at work goes on with the old key until it ends or asks you something.
- "Remove" removes the connection. Every permission that lets an agent use it is revoked, and its key is deleted from this computer. Nothing changes at the provider: to make a key useless, revoke it there.
