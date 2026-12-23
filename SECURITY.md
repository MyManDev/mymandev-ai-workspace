# Security policy

## Report a vulnerability

Please do not open a public issue, pull request, or comment about a vulnerability.

Report it privately on GitHub: choose **Report a vulnerability** on the repository's security page, or use [this form](https://github.com/MyManDev/mymandev-ai-workspace/security/advisories/new). Only you and the maintainers can read the report until it is published.

If GitHub does not show you the form, open an issue that says only that you want to report a security problem. Give no details there. We will answer with a private way to send them.

It helps when the report says:

- what somebody could do with the problem, and what they need for it
- the steps to see it, as small as possible
- the commit or version, and the operating system

Leave out real passwords, keys, tokens, and other people's data. If you found some, say where, not what.

## What happens then

The Project Manager reads the report and answers in it. The team is small, so there is no promised time for an answer or a fix. We try to prepare the fix in private. Once it is available, the report can be published, with your name if you like. There is no bug bounty.

## Versions

There is no release yet. Reports about the current `develop` branch are welcome.

## What to look at, and what to leave alone

The parts that matter most are signing in and the device key, the permission checks before an agent acts, the tools that agents use in a repository, the stored AI provider keys, and the limits between workspaces.

Test only with your own installation, accounts, and data. Do not try to reach other people's data, and do not disturb a running service.

A vulnerability in a library belongs to that library's maintainers. Tell us as well when the way we use the library makes it exploitable.
