# ADR 0044: The env files of a worktree

**Status:** accepted, 2027-01-02; extends [ADR 0043](0043-worktree-setup.md)

## Context

Git ignores `.env`, so a new worktree has none: the app doesn't start there, or an agent makes up values. Your
own isn't always right either: two chats that migrate the same development database break each other (#871).
The owner decided on a choice per repository that a chat can change, and how it looks (screens 68 and 69).

## Options

How a worktree gets your file:

1. **A link.** An agent's change would reach your own file.
2. **A copy.**

Where it is known what was placed:

1. **In the database.** It outlives the worktree, and may hold nothing of a value.
2. **In the worktree's own git directory,** beside the mark of its setup.

What a chat has until its lead has picked:

1. **Nothing.** The setup command may need the file, and a lead that forgets leaves an app that won't start.
2. **Its own.** Safe for the database, but a chat would work with made-up values, and nobody said why.
3. **Yours,** which is what the lead picks unless the task changes shared state.

## Decision

- **Three choices per repository,** in the table `env_files`: *Copy mine* (the default), *Its own*, *Let the lead
  decide*. They hold for new worktrees; `chat_env_files` holds what one chat has instead.
- **Found, not listed by hand:** the files called `.env` or `.env.*` that Git ignores, wherever they are. Where
  the repository has a `.worktreeinclude`, its files are the ones ticked at first. This needs no confirmation
  as a command does: nothing is run, and an agent on your machine could read the file anyway.
- **Its own starts from** the first of `.env.worktree`, `.env.example`, `.env.sample`, `.env.template` and
  `.env.dist`, or a file you name, and from the files of that name in the repository's other parts.
  `.env.local.example` makes an `.env.local`.
- **Placed just before the setup command,** and as a removed worktree is brought back. Once: what is there stays.
  When your file changes later, the chat offers it. Only your click, or the lead's pick, replaces a file.
- **Refused** where Git tracks the file or doesn't ignore it in that worktree, and never written through a link.
- **The chat's ports replace fixed ones.** `PORT`, and a name such as `API_PORT`, get a port of the chat's, and so
  does every `localhost` address with that number, in all repositories of the chat alike. A run command then
  listens there too. A fixed port that none of these files has stays as it was. The port of a database or a mail server stays.
- **The lead picks with a tool,** `choose_env_file`, which only a lead that may pick has. It gets the names of the
  variables. Its reason is shown in the chat. Once you picked, or confirmed its pick, it can't change that.
- **Only you change these choices,** through the app, as for what a project runs: an agent must not give itself
  the file you kept from it.
- **Folders without Git are treated alike.** Their copies no longer take env files along as ordinary files, which
  kept the values in the copy's snapshots, and wrote an agent's change back with an apply.

## Consequences

- **Values stay in the files.** The mark holds digests. What the setup command prints is cleaned of the values before
  it is shown or given to the lead, as are the logs of checks, and of a dev server once it stops: while it runs, its
  log under `logs/` has what the app itself prints. A value under 6 characters, or a common word such as `development`, is left.
- **An agent can still read the files where it works,** as the app it runs must. What its own tools read or print is in
  the chat's record, as [state.md](../state.md) says; agents are told to print names only. *Its own* is what
  keeps your values from a chat.
- In a folder of several repositories, the lead's first turn starts with your files there, before it has picked. On
  Auto it picks first. A setup command that migrates a database would reach yours: choose *Its own* there.
- A copy of a folder made before this keeps its env file as an ordinary file.
- No database is made for a worktree: *Its own* must name another one.
