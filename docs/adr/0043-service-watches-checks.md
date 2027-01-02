# ADR 0043: the service watches the checks of the chats' pull requests

**Status:** accepted, 2027-01-02; extends [ADR 0003](0003-git-host-interface.md)

## Context

Only the desktop app read the host's checks, and only while a folder was open. The service decides
what follows a chat's work, and did so without knowing them (#870).

## Options

1. **The app tells the service.** Nothing is known while the app is closed.
2. **Webhooks.** They need an address the host can reach, which a service on your machine hasn't.
3. **The service asks the host,** through your `gh` or `glab`, as it opens pull requests.

## Decision

- **Option 3,** about once a minute, for the pull requests of chats that are neither done nor
  archived. It asks less near the rate limit, and stops once one is merged or closed.
- **One reader for each check's state.** The app's lists and its sync take it from the live state for
  those pull requests, and ask the host only for the others, or when the service couldn't read them.
- **No checks yet is not no checks.** A commit without any counts as not started for three minutes
  after the service first saw it, and as having none after that.
- **Old is never shown as current.** What wasn't read for 11 minutes says so.
- **Logs are read on request,** redacted, never stored, and reach an agent marked as data.

## Consequences

The service makes requests to the host in the background, with your sign-in and from your rate limit.
A change shows up to a minute late. A pull request closed and opened again on the host itself, with
nothing pushed, isn't followed again until the next push.
