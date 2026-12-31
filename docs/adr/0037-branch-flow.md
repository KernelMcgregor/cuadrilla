# ADR 0037: A project's branch flow

**Status:** accepted, 2026-12-30; extends [ADR 0026](0026-automation-profiles.md) and
[ADR 0032](0032-land-without-a-pull-request.md)

## Context

Chats started from the branch checked out when the project was added (in a folder of several
repositories, from whatever each had checked out), and their pull requests went into `next` or the
default branch. The owner's projects work on `develop` and release with one pull request from `develop`
into `main` (#784). The screen is approved: `docs/design/55-branch-flow.png`.

## Decision

- **Two branches per repository,** work and release, kept in tables of cuadrilla's own beside the
  profile, never in the repository.
- **Defaults.** Work: `next` where there is one, as Open PR already did, else the remote's default
  branch, else what chats started from before. Release: `main` or `master`, else the default branch. So
  the settings show what happens before anyone opens them.
- **A branch that isn't there counts for nothing,** and the default holds. The page says which one is
  missing.
- **The remote's work branch** is what a chat starts from when it has more than yours, and
  nothing is checked out or moved here for that. The new branch does not track it.
- **Skills win, visibly,** with *Profile wins*, as for the dials. Read are plain lines alone: "Branch
  from develop", "open a pull request into develop", "from develop into main". A name that is no
  branch of the repository sets nothing.
- **A release branch apart from the work branch is protected.** The turn's deny list refuses a push
  that names it, on the programs whose rules reach a command's arguments, and cuadrilla's own merges
  refuse it. A skill can protect one more and never lift this: skills arrive with a pull. Where chats
  land straight into the release branch nothing is protected, or no chat could land.
- **You can still land there yourself.** This is about what happens without you.
- **Release pushes nothing.** It goes by the remote's branches, says how many commits of yours are
  not pushed, and shows a pull request that is open already. After a squash merge the two branches have
  other commits and the same files: that is nothing to release.
- **`orch/` or `feature/`** for the chats' branches. As your own can begin with `feature/`, a chat's is
  known by the record of its agents, not by its name.

## Consequences

- A new chat no longer starts from a feature branch you happen to have checked out. Pick it in New chat.
- This holds with nothing chosen too: where a repository has `next` and `main`, Autopilot no longer merges
  into `main`, even if it is on your list. Set both branches to `main` to have it back.
- The deny list is no sandbox ([ADR 0028](0028-permissions-per-harness.md)): protect the branch on its
  host too.
