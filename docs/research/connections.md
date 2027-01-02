# Research: signing in to services from an agent's turn

Spike for #868, 2027-01-02. It settles the facts about sign-in that [mcp.md](../mcp.md) left
unverified, before the connections work (#872) is built.

## Result

| Service | | Why |
|---|---|---|
| Azure | **go** | Uses the `az login` already there. It can't change a webhook: for that, the agent would run `az` (not tried). |
| Microsoft Foundry | **go, with a token from `az`** | `agent_update` changes an agent's instructions. `claude mcp login` can't sign in to it. Depends on the owner letting cuadrilla handle that token ([point 7](#what-this-means-for-the-connections-work)); without it, the agent would run `az` (not tried). |
| AWS (added at the owner's request) | **go** | Read and changed a password policy, in a simulated account. |
| WorkOS | **no-go until tried** | The owner has no test environment and will try it. Until then: the signed-in dashboard in a shared Preview tab. |

## What was tried

Claude Code 2.1.358 and Codex 0.180.0 on a Mac, each with a temporary configuration folder, against:

- **a made-up MCP server with OAuth** on localhost, with one tool that reads (`get_policy`) and one that
  writes (`set_policy`). It can end a sign-in on request.
- **a scripted model**, which always calls the first tool and then the second. Two turns used a real
  model (Haiku) and the real `auto` check instead, with a server that needs no sign-in.

Then the real Azure and Foundry servers, with the owner's own `az login`: only reading, apart from one
agent made for the test and deleted after it. AWS ran against a simulated account on the same machine
([moto](https://github.com/getmoto/moto) 5.2.7), with made-up keys. Each result is from one run unless it says otherwise.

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
The hint is the server's own claim, and is not always there: see [the services](#the-services).

### Codex

The same rules hold for `codex exec` with the server given by `-c`, with sign-ins kept in a file:

- `codex mcp login` finished with stdin closed and no terminal. It opens the browser without going
  through `open`, so a stand-in on `PATH` doesn't catch it.
- The same name and URL found the sign-in, also with `--ignore-user-config`.
- Another name, or another URL, did not: "authentication required; sign in to the MCP server".
- Not tried: a tool call, a sign-in that runs out, and sign-ins kept in the Keychain.

## The services

One real headless turn had Foundry and Azure together, with `--strict-mcp-config`: both were
`connected`, and a reading call to each worked.

### Azure

`@azure/mcp` 4.0.0-beta.14, a local program:

- **It uses the `az login` already there.** Listing the resource groups worked with no other sign-in.
- **No tool changes a webhook.** Of 472 tools, one mentions webhooks: it lists Event Grid subscriptions.
- **The hints depend on the mode.** With `--mode all`, every tool says whether it only reads (257 do).
  By default there are 69 tools, one for each service, and 64 of them say nothing.
- **Some hints mislead.** The tools that run a model (`…_chat-completions-create` and two more) say that
  they only read, but they cost money.
- **Few tools at a time.** `--tool <name>`, repeated, gives a turn only those.
- With a temporary `HOME` on a Mac it shows a "Keychain Not Found" dialog. Give it the real `HOME`.
- The full lists were made with `--disable-proxy-tools`. Without it, none had come after 50 s.

### Microsoft Foundry

`https://mcp.ai.azure.com`, a hosted preview with 80 tools:

- **`claude mcp login` can't sign in to it.** "Incompatible auth server: does not support dynamic client
  registration": Microsoft wants an app registered beforehand. `claude mcp add --client-id` with one was not tried.
- **A token from `az` works,** as the header `Authorization: Bearer ${FOUNDRY_TOKEN}`, from
  `az account get-access-token --resource https://mcp.ai.azure.com`. It was valid for about an hour and a half,
  and Claude Code can't renew it: cuadrilla would have to get one for each turn.
- **`agent_update` changes an agent's instructions.** Each change makes a new version. Putting the old
  instructions back makes one more, and doesn't remove any.
- **28 of the 80 tools have no hint,** among them `model_deploy` and `project_connection_delete`. No tool has
  `destructiveHint`, `agent_delete` included.
- **A refusal doesn't look like an error.** A project the account may not read gave a 403 as plain text,
  without `isError`.

### AWS

`awslabs.aws-api-mcp-server` 1.6.5, a local program that runs AWS commands:

- **It can do what the WorkOS example asks.** The minimum password length was read (8), set to 10, read and
  put back, also from a real turn.
- **It signs in with the AWS keys or profile already there.** Real ones were not tried.
- **One tool, `call_aws`, both reads and changes.** It is marked as destructive, which is right for a change
  and wrong for a read. The other, `suggest_aws_commands`, is marked as only reading. An `ask` rule for it held the reads too.
  By [ADR 0043](../adr/0043-beyond-the-code.md) a tool that can do both is a change, so each AWS call shows a card.

### WorkOS

`https://mcp.workos.com/mcp` lets a program register itself, which `claude mcp login` needs, so sign-in
should work. Whether it can read or change the minimum password length was not tried: there is no test environment.

### Others, by how they sign in

Read from their public addresses, with no account and no sign-in tried:

| Lets a program register itself | Doesn't |
|---|---|
| Vercel, Supabase, Sentry, Stripe, Cloudflare, Linear, Neon | GitHub (and Microsoft) |

## What this means for the connections work

[ADR 0043](../adr/0043-beyond-the-code.md) was accepted while this ran. It left open whether Claude Code can be
held. **It can, in every mode,** so changes can wait for a card on Autopilot too. For #872 and #874:

1. Sign-in runs on a pseudo-terminal, with a time limit.
2. The turn's copy of a definition is exact, and a connection can't be renamed without signing in again.
3. "Needs sign-in" is read from the `init` line and from the tool error, never from the exit code.
4. A change is held by an `ask` rule for its tool, or by a hook. Without one, nothing holds it in `auto` or
   on Autopilot.
5. Many tools come without a hint, so the ADR's "anything else is a change" will show often: 28 of Foundry's 80, and
   64 of Azure's 69 unless it runs with `--mode all`.
6. A fallback through `az` in the shell shows no card and isn't recorded, as the ADR says of command-line tools.
7. **For the owner to decide:** there are three ways to sign in: `claude mcp login`, a program's own login
   already on the machine (`az`, AWS), and a short-lived token fetched for each turn (Foundry). The last one means
   that cuadrilla handles a token, which `mcp.md` rules out today.

## Not tried

- WorkOS behind its sign-in, and Foundry with an app registration.
- A real sign-in page in a real browser: the redirect was followed by a stand-in.
- How long a held call can wait.
- An `az login`, an AWS key or a Foundry token that runs out in the middle of a turn. Only the made-up server's
  sign-in was ended: ending the owner's would have signed them out, and the token lasts over an hour.
