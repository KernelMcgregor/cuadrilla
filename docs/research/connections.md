# Research: signing in to services from an agent's turn

Spike for #868, 2027-01-02. It settles the facts about sign-in that [mcp.md](../mcp.md) left
unverified, before the connections work (#872) is built.

> **Not finished.** The part about the programs is done, against a made-up server. The part that needs
> the owner's sign-in to WorkOS, Microsoft Foundry and Azure is not: see [Still to try](#still-to-try).
> There is no go or no-go for a service yet.

## What was tried

Claude Code 2.1.358 and Codex 0.180.0 on a Mac, each with a temporary configuration folder, against:

- **a made-up MCP server with OAuth** on localhost, with one tool that reads (`get_policy`) and one that
  writes (`set_policy`). It can end a sign-in on request.
- **a scripted model**, which always calls the first tool and then the second. Two turns used a real
  model (Haiku) and the real `auto` check instead, with a server that needs no sign-in.

Without an account, the sign-in addresses of WorkOS and Foundry were read, and the tools of the Azure
server were listed. Each result is from one run unless it says otherwise.

## Answers about the programs

### Does `claude mcp login` finish without a terminal?

**No, but it does on a pseudo-terminal.**

| stdin | stdout | Result |
|---|---|---|
| closed | a file, or a terminal | exits 1 at once: "this isn't an interactive terminal"; no browser |
| a terminal | a pipe | prints the address and waits; the browser was not opened in 25 s |
| a terminal | a terminal | opens the browser, takes the redirect, exits 0 with nothing typed |

The plan in `mcp.md`, to run it with stdin closed, does not work. cuadrilla has to give it a
pseudo-terminal. The browser here was a stand-in that followed the redirect.

### Does a turn find the stored sign-in?

**Only with the same name, URL and headers.** Headless turns with `--strict-mcp-config` and a copied definition:

| The copy | Status in the turn |
|---|---|
| the same | `connected`, and both tools worked |
| another name | `needs-auth` |
| one more header | `needs-auth` |
| another path, or a `/` added at the end | `needs-auth` |

In the last three the server got no token at all. A connection's name is therefore fixed once it is
signed in, and the same service connected twice (test and production) has two sign-ins.

### What happens when the sign-in runs out in the middle of a turn?

- **It can be renewed:** Claude Code renews it and repeats the call. The turn notices nothing.
- **It can't:** the call fails with `MCP server "svc" needs you to sign in again (run /mcp to
  re-authenticate)`, as a tool result with an error. The turn goes on, and ends as a success with exit code 0.
- **The next turn** starts with the server as `needs-auth` and without its tools. It also ends as a success.

So cuadrilla can't tell from how a turn ended. It has to read the `init` line's status and that tool error.

### Can a call be held before it runs?

**Yes, in every mode, if the turn is set up for it.** The call is always on the stream before its
result, but that alone holds nothing: the program doesn't wait.

| Mode | Asks by itself | With an `ask` rule for the tool |
|---|---|---|
| `default`, `acceptEdits` | yes, also for a tool that only reads | not tried, not needed |
| `auto` (real check) | no: it ran the write | yes |
| `--dangerously-skip-permissions` (Autopilot) | no: it ran the write | yes |

- The rule is `{"permissions": {"ask": ["mcp__<server>__<tool>"]}}` in `--settings`, with
  `--permission-prompt-tool stdio`. The program sent `can_use_tool` and made the call only after the answer.
- A `PreToolUse` hook works too in the skip-permissions mode, answering `ask` (which sends the same request) or `deny`.
- The request holds the tool's name and input. It doesn't hold the read-only hint.
- The holds lasted one second. How long a call can wait was not tried.

### Do the tools say which only read?

The `mcp_status` request gives each tool's `annotations` (`{"readOnly": true}`, `{"destructive": true}`).
The hint is the server's own claim, and is not always there: see [Azure](#azure).

### Codex

The same rules hold for `codex exec` with the server given by `-c`, with sign-ins kept in a file:

- `codex mcp login` finished with stdin closed and no terminal. It opens the browser without going
  through `open`, so a stand-in on `PATH` doesn't catch it.
- The same name and URL found the sign-in, also with `--ignore-user-config`.
- Another name, or another URL, did not: "authentication required; sign in to the MCP server".
- Not tried: a tool call, a sign-in that runs out, and sign-ins kept in the Keychain.

## What is known about the services

### WorkOS

`https://mcp.workos.com/mcp` answers 401 and names a sign-in service that lets a program register
itself, which is what `claude mcp login` needs. Nothing behind the sign-in has been seen.

### Microsoft Foundry

**`claude mcp login` can't sign in to it as it is.** Against `https://mcp.ai.azure.com`:

> Incompatible auth server: does not support dynamic client registration

Microsoft's sign-in needs an app registered beforehand. Two ways are left to try: `claude mcp add
--client-id` with an app registration, and a header with a token of `az account get-access-token`, which
runs out and can't be renewed by Claude Code.

### Azure

`@azure/mcp` 4.0.0-beta.14, its tools listed without an account:

- **No tool changes a webhook.** Of 472 tools, one mentions webhooks: it lists Event Grid subscriptions.
- **The hints depend on the mode.** With `--mode all`, every tool says whether it only reads (257 do).
  By default there are 69 tools, one for each service, and 64 of them say nothing.
- **Some hints mislead.** The tools that run a model (`…_chat-completions-create` and two more) say that
  they only read, but they cost money.
- It asks the `az` program for a token, already while starting. With an empty configuration there was
  none to get, so whether it works with a real `az login` is still open.
- With a temporary `HOME` on a Mac it shows a "Keychain Not Found" dialog. Give it the real `HOME`.
- These runs had `--disable-proxy-tools`. Without it, no list had come after 50 s.

## What the ADR must take in

1. Sign-in runs on a pseudo-terminal, with a time limit.
2. The turn's copy of a definition is exact, and a connection can't be renamed without signing in again.
3. "Needs sign-in" is read from the `init` line and from the tool error, never from the exit code.
4. A call that changes something is held by an `ask` rule for each tool. Nothing holds it otherwise in
   `auto` or on Autopilot.
5. A tool without a hint counts as one that changes something, and the owner can correct a hint.
6. Not every service can be signed in to by address alone. Foundry needs its own way.

## Still to try

With the owner's sign-in, in test environments only:

- **WorkOS:** read the minimum password length, change it and put it back.
- **Foundry:** the two ways to sign in; then whether `agent_update` changes an agent's instructions.
- **Azure:** whether it works with the `az login` already there, with one call that reads.
- **For each:** the hints of its tools, and then a go or a no-go with a fallback.
