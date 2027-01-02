"""What a quick action would do (quick_actions.py), in each repository: worked out on Git's objects,
with no branch, file or pull request touched, and what then does it.

`plan_of` leaves out a repository where there is nothing to do (Skip), and refuses the action in all
when one of them refuses it: a protected branch, a chat's own, a conflict, changes that are in the way,
a file that may hold a secret.
"""

from __future__ import annotations

import fnmatch
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

from .. import branch_flow, copies, git, hosts, repo_trees, rules
from ..errors import OrchestratorError
from ..models import Project
from ..redact import redact
from ..store import Store
from ..textfmt import fit_line
from . import land, new_pull
from .chats import Facade
from .new_pull import Repo, name_of
from .step_end import Delivery

CREATE, SWITCH, COMMIT = "create_branch", "switch_branch", "commit"
MERGE, REBASE, CHERRY_PICK, PUSH = "merge", "rebase", "cherry_pick", "push"
OPEN_PULL, MERGE_PULL, CLOSE_PULL = (
    "open_pull_request",
    "merge_pull_request",
    "close_pull_request",
)
ACTIONS = (
    *(CREATE, SWITCH, COMMIT, MERGE, REBASE, CHERRY_PICK, PUSH),
    *(OPEN_PULL, MERGE_PULL, CLOSE_PULL),
)

FILES = 200  # that one commit takes
FILES_NAMED = 5
PICKS = 50  # commits in one cherry-pick
MESSAGE_CHARS = 20_000
FAILURES = (hosts.HostError, git.GitError, land.Refused, rules.RuleError, OSError)


class Skip(Exception):
    """The action has nothing to do in the repository; the message says why."""


@dataclass(frozen=True)
class Request:
    """What the lead asks for. `branch`: the one it is about; `base`: what it starts from or goes
    into; `repos`: which repositories, () for each; `files`: from the opened folder."""

    action: str
    branch: str = ""
    base: str = ""
    repos: tuple[str, ...] = ()
    title: str = ""
    body: str = ""
    commits: tuple[str, ...] = ()
    files: tuple[str, ...] = ()
    number: int = 0
    draft: bool = False
    method: str = "merge"

    def kept(self) -> dict[str, Any]:
        lists = {name: list(getattr(self, name)) for name in ("repos", "commits", "files")}
        return {**vars(self), **lists}

    @classmethod
    def of(cls, kept: dict[str, Any]) -> Request:
        lists = {name: tuple(kept[name]) for name in ("repos", "commits", "files")}
        known = {name: kept[name] for name in cls.__dataclass_fields__ if name in kept}
        return cls(**{**known, **lists})


@dataclass(frozen=True)
class Part:
    """What it does in one repository. `source` and `target`: branches, as the card shows them;
    `seen`: the commits it was worked out on; `run` does it and says what it did."""

    repo: Repo
    command: str
    seen: tuple[str | None, ...]
    run: Callable[[], str]
    source: str | None = None
    target: str | None = None
    commits: int | None = None
    files: int | None = None
    names: tuple[str, ...] = ()
    notes: tuple[str, ...] = ()
    checkout: bool = False  # it changes the files of the owner's checkout

    def view(self) -> dict[str, Any]:
        return {
            "name": self.repo.name,
            "source": self.source,
            "target": self.target,
            "commits": self.commits,
            "files": self.files,
            "names": [redact(name) for name in self.names],
            "notes": list(self.notes),
            "checkout": str(self.repo.path) if self.checkout else None,
            "skipped": None,
        }


@dataclass(frozen=True)
class Plan:
    request: Request
    parts: list[Part]
    skipped: list[tuple[Repo, str]] = field(default_factory=list)

    def seen(self) -> list[Any]:
        """What has to be the same when the owner confirms, as JSON gives it back."""
        return [[each.repo.name, list(each.seen)] for each in self.parts]

    def commands(self) -> list[str]:
        """Each command once, with the repositories it runs in where there are several."""
        where: dict[str, list[str]] = {}
        for each in self.parts:
            where.setdefault(each.command, []).append(each.repo.name or "")
        return [
            redact(command) + (f" ({', '.join(names)})" if any(names) else "")
            for command, names in where.items()
        ]


# -- what it would do ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _Context:
    store: Store
    project: Project
    request: Request
    chats: set[str]  # the branches of the project's chats


def plan_of(orch: Facade, project: Project, request: Request) -> Plan:
    """What the action does in each repository. Raises OrchestratorError: nothing can be done, or it
    is refused in one of them."""
    every = new_pull.repos_of(orch, project.name)
    files = _by_repo(project, every, request.files) if request.action == COMMIT else {}
    if request.repos:
        repos = [new_pull.named(every, name) for name in request.repos]
    elif files:
        repos = [each for each in every if each in files]
    else:
        repos = every
    if request.number and len(repos) > 1:
        raise OrchestratorError("say which repository the number is of")
    if outside := next((each for each in files if each not in repos), None):
        raise OrchestratorError(f"some of the files are in `{name_of(outside)}`, not in `repos`")
    if request.action != COMMIT:
        new_pull.fetch_all(repos)  # one that gives no answer is told where it matters
    context = _Context(
        orch.store, project, request, repo_trees.chat_branches(orch.store, project.name)
    )
    plan = Plan(request, [])
    for repo in repos:
        try:
            if request.action == COMMIT:
                plan.parts.append(_commit(context, repo, files.get(repo, [])))
            else:
                plan.parts.append(PLANNERS[request.action](context, repo))
        except Skip as exc:
            plan.skipped.append((repo, str(exc)))
        except FAILURES as exc:
            raise OrchestratorError(str(exc)) from None
    if not plan.parts:
        raise OrchestratorError(
            "there is nothing to do: "
            + "; ".join(
                f"{f'{repo.name}: ' if repo.name else ''}{why}" for repo, why in plan.skipped
            )
        )
    return plan


def _by_repo(project: Project, repos: list[Repo], files: tuple[str, ...]) -> dict[Repo, list[str]]:
    """The files of each repository, from its own top."""
    found: dict[Repo, list[str]] = {}
    for name in files:
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or not path.parts or "\0" in name:
            raise OrchestratorError(f"`{name}` is not a path inside the project's folder")
        own = repos[0] if repos[0].name is None else None
        repo = own or next((each for each in repos if each.name == path.parts[0]), None)
        inner = path if own else PurePosixPath(*path.parts[1:])
        if repo is None or not inner.parts:
            raise OrchestratorError(f"`{name}` names no file of a repository (`backend/app.py`)")
        found.setdefault(repo, []).append(str(inner))
    return found


def _branch(repo: Repo, name: str) -> str:
    """The branch meant by `name`, which may be the remote's (`origin/develop`)."""
    bare = name.removeprefix(f"{repo.remote}/") if repo.remote else name
    new_pull.check_branch(bare)
    return bare


def _here(repo: Repo, name: str) -> str | None:
    return git.resolve_commit(repo.path, f"refs/heads/{name}", git.own_env())


def _there(repo: Repo, name: str) -> str | None:
    if repo.remote is None:
        return None
    return git.resolve_commit(repo.path, f"refs/remotes/{repo.remote}/{name}", git.own_env())


def _newest(repo: Repo, name: str) -> str | None:
    """The commit the branch is at, as last fetched: this machine's, or the remote's when that has
    all of it and more; None: there is no such branch."""
    here, there = _here(repo, name), _there(repo, name)
    if here and there and git.is_ancestor(repo.path, here, there):
        return there
    return here or there


def _checked_out(repo: Repo) -> str:
    found = git.head_branch(repo.path)
    if found is None:
        raise land.Refused(f"no branch is checked out{repo.where}: name one")
    return found


def _delivery(repo: Repo, branch: str, base: str) -> Delivery:
    return Delivery(str(repo.path), str(repo.path), branch, base, repo.name)


def _own(context: _Context, repo: Repo, name: str) -> None:
    """Raises Refused for a branch that a chat works on."""
    if name in context.chats or repo_trees.is_agents(name):
        raise land.Refused(f"`{name}`{repo.where} is a chat's branch: ask for it in that chat")
    if where := git.rebasing(repo.path).get(name):
        raise land.Refused(f"a rebase of `{name}`{repo.where} is not finished in {where}")


def _target(context: _Context, repo: Repo, name: str) -> land.Base:
    """The branch that takes commits, as it is now, the remote asked. Raises Refused for a chat's,
    a protected one, and one that has parted from its remote's."""
    _own(context, repo, name)
    base = land.base_now(_delivery(repo, "", name), name)
    _unprotected(context, repo, base)
    return base


def _unprotected(context: _Context, repo: Repo, base: land.Base) -> None:
    flow = branch_flow.flow_of(context.store, context.project, repo.path)
    if base.name in branch_flow.protected(flow):
        raise land.Refused(
            f"`{base.name}`{repo.where} is the release branch, which is protected: open a pull request"
        )
    if why := land.protected(_delivery(repo, "", base.name), base):
        raise land.Refused(why)


def _in_the_way(checkout: Path, to: str) -> list[str]:
    """The files with changes in the checkout, new ones included, that also differ between its commit
    and `to`, a commit or a tree: Git would refuse to go there."""
    args = ("diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", "HEAD", to, "--")
    between = git.git(checkout, *args, timeout=git.CHECK_TIMEOUT, env=git.own_env()).split("\0")
    changed = git.status_paths(checkout, git.view_env(checkout))
    return sorted(set(changed) & set(between) - {""})


def _clear(repo: Repo, checkout: Path | None, to: str) -> None:
    """Raises Refused when a change of the owner's is in the way of the checkout going to `to`."""
    if checkout is None:
        return
    git.ready(checkout, git.current_branch(checkout), git.own_env())
    if files := _in_the_way(checkout, to):
        raise land.Refused(
            f"changes that aren't committed{repo.where} are in the way: {_listed(files)}. Commit them"
            " first"
        )


def _listed(files: list[str]) -> str:
    more = f" and {len(files) - FILES_NAMED} more" if len(files) > FILES_NAMED else ""
    return ", ".join(f"`{path}`" for path in files[:FILES_NAMED]) + more


def _short(commit: str) -> str:
    return commit[:9]


def _count(repo: Repo, base: str, head: str) -> int:
    return new_pull.count_between(repo, base, head)


def _changed(repo: Repo, old: str, new: str) -> int:
    args = ("diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", old, new, "--")
    out = git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT)
    return len([name for name in out.split("\0") if name])


def _create(context: _Context, repo: Repo) -> Part:
    request = context.request
    name = request.branch
    new_pull.check_branch(name)
    git.git(repo.path, "check-ref-format", "--branch", name, timeout=git.CHECK_TIMEOUT)
    if _here(repo, name) or _there(repo, name):
        raise Skip(f"there is a branch {name} already")
    base = _branch(repo, request.base) if request.base else _checked_out(repo)
    start = _newest(repo, base)
    if start is None:
        raise Skip(f"there is no branch {base}")

    def run() -> str:
        git.git(repo.path, "branch", "--no-track", name, start, timeout=git.CHECK_TIMEOUT)
        return f"made `{name}`{repo.where} from `{base}` ({_short(start)})"

    return Part(repo, f"git branch {name} {base}", (start,), run, source=base, target=name)


def _switch(context: _Context, repo: Repo) -> Part:
    request = context.request
    name = _branch(repo, request.branch)
    before = git.head_branch(repo.path)
    if before == name:
        raise Skip(f"{name} is checked out already")
    if where := git.checked_out(repo.path, name):
        raise land.Refused(f"`{name}`{repo.where} is checked out in another worktree, {where}")
    here, there = _here(repo, name), _there(repo, name)
    base = _branch(repo, request.base) if request.base else ""
    to = here or there or (_newest(repo, base) if base else None)
    if to is None:
        raise Skip(f"there is no branch {base or name}")
    if here:
        args: tuple[str, ...] = (name,)
    elif there:
        args = ("--track", "-c", name, f"{repo.remote}/{name}")
    else:
        args = ("--no-track", "-c", name, to)
    if before is None:
        raise land.Refused(f"no branch is checked out{repo.where}: switch there yourself")
    _clear(repo, repo.path, to)

    def run() -> str:
        git.git(repo.path, "switch", *args, timeout=git.MERGE_TIMEOUT, env=git.own_env())
        new = "" if here or there else f", new from `{base}`"
        return f"switched{repo.where} to `{name}`{new}"

    shown = f"git switch {name}" if here or there else f"git switch -c {name} {base}"
    return Part(repo, shown, (before, to), run, source=before, target=name, checkout=True)


def _commit(context: _Context, repo: Repo, asked: list[str]) -> Part:
    """Commits files of the checkout on the branch it is on. What else is staged stays staged."""
    request = context.request
    branch = _checked_out(repo)
    flow = branch_flow.flow_of(context.store, context.project, repo.path)
    if repo.remote and not git.knows_default(repo.path, repo.remote):
        git.ask_default(repo.path, repo.remote, hosts.PUSH_SECONDS)  # the settings are read there
    settings, _ = rules.settings(str(repo.path))
    patterns = (*settings.protected_branches, *branch_flow.protected(flow))
    if any(fnmatch.fnmatchcase(branch, pattern) for pattern in patterns):
        raise land.Refused(f"`{branch}`{repo.where} is protected: switch to another branch first")
    _own(context, repo, branch)
    env = git.view_env(repo.path)
    changed = git.status_paths(repo.path, env)
    files: list[str] = []
    for name in asked:
        found = [path for path in changed if path == name or path.startswith(f"{name}/")]
        if not found:
            raise land.Refused(f"`{name}`{repo.where} has no changes to commit")
        files += found
    files = sorted(set(files))
    if len(files) > FILES:
        raise land.Refused(f"at most {FILES} files in one commit{repo.where}")
    if secret := sorted(set(git.new_secrets(repo.path, copies.SECRETS, env)) & set(files)):
        raise land.Refused(f"{_listed(secret)}{repo.where} may hold secrets: commit it yourself")
    git.ready(repo.path, branch, git.own_env())
    message = redact("\n\n".join(filter(None, (request.title.strip(), request.body.strip()))))
    there = [name for name in files if (repo.path / name).is_file()]
    listed = "".join(f"{repo.path / name}\n" for name in there).encode()
    held = git.feed(repo.path, env, "hash-object", "--no-filters", "--stdin-paths", data=listed)

    def run() -> str:
        own = git.own_env()

        def choose(index: str) -> None:
            git.choose_files(repo.path, files, own | {"GIT_INDEX_FILE": index})

        made = git.commit_chosen(repo.path, branch, message, choose)
        if made is None:
            raise git.GitError(f"there is nothing to commit{repo.where} any more")
        head, count = made
        return f"committed {many(count, 'file')} on `{branch}`{repo.where} ({_short(head)})"

    return Part(
        repo,
        f"git commit -m {quoted(request.title)}",
        (_here(repo, branch), *files, *held.decode().split()),
        run,
        target=branch,
        files=len(files),
        names=tuple(files),
    )


def quoted(text: str) -> str:
    return "'" + fit_line(text, 80).replace("'", "'\\''") + "'"


def many(count: int, what: str) -> str:
    return f"{count} {what}{'' if count == 1 else 's'}"


def _advance(repo: Repo, base: land.Base, new: str) -> None:
    """The branch here goes on to `new`, a commit that has all of it."""
    if base.here is None:
        git.git(repo.path, "branch", "--no-track", base.name, new, timeout=git.CHECK_TIMEOUT)
    elif not git.move_branch(repo.path, base.name, base.here, new):
        raise git.GitError(f"`{base.name}`{repo.where} moved meanwhile: ask again")


def _merge(context: _Context, repo: Repo) -> Part:
    request = context.request
    name, into = _branch(repo, request.branch), _branch(repo, request.base)
    head = _newest(repo, name)
    if head is None:
        raise Skip(f"there is no branch {name}")
    if _newest(repo, into) is None:
        raise Skip(f"there is no branch {into}")
    base = _target(context, repo, into)
    if git.is_ancestor(repo.path, head, base.tip):
        raise Skip(f"{into} has all of {name}")
    tree = land.merge_tree(_delivery(repo, name, into), base, head)
    _clear(repo, git.checked_out(repo.path, into), tree)

    def run() -> str:
        # As Git's own merge (ADR 0038): it only moves on where it has no commit the other lacks.
        new = head
        if not git.is_ancestor(repo.path, base.tip, head):
            message = f"Merge branch '{name}' into {into}"
            new = git.commit_merge(repo.path, tree, base.tip, head, message)
        _advance(repo, base, new)
        return f"merged `{name}` into `{into}`{repo.where}, not pushed"

    return Part(
        repo,
        f"git merge {name}",
        (head, base.tip, base.here),
        run,
        source=name,
        target=into,
        commits=_count(repo, base.tip, head),
        files=_changed(repo, base.tip, tree),
        checkout=git.head_branch(repo.path) == into,
    )


def _replayed(repo: Repo, commits: list[str], onto: str, name: str) -> str:
    """What `onto`, the commit `name` is at, comes to with these commits on top."""
    done = git.replay(repo.path, onto, commits, sign=True)
    if done.stopped:
        raise land.Refused(
            f"{_short(done.stopped)} conflicts with `{name}`{repo.where} in"
            f" {_listed(list(done.files))}: nothing was changed"
        )
    return done.tip


def _rebase(context: _Context, repo: Repo) -> Part:
    request = context.request
    name, onto = _branch(repo, request.branch), _branch(repo, request.base)
    head, tip = _here(repo, name), _newest(repo, onto)
    if head is None or tip is None:
        raise Skip(f"there is no branch {onto if head else name} here")
    if git.is_ancestor(repo.path, tip, head):
        raise Skip(f"{name} is on {onto} already")
    there = _there(repo, name)
    _own(context, repo, name)
    _unprotected(context, repo, land.Base(name, repo.remote, head, head, there))
    commits = git.to_replay(repo.path, tip, head)
    new = _replayed(repo, commits, tip, onto)
    _clear(repo, git.checked_out(repo.path, name), new)
    notes = (
        (f"{repo.remote} has {name} as it was: only you can push it after this, by force",)
        if there and not git.is_ancestor(repo.path, there, new)
        else ()
    )

    def run() -> str:
        if not git.replace_branch(repo.path, name, head, new):
            raise git.GitError(f"`{name}`{repo.where} moved meanwhile: ask again")
        return (
            f"rebased `{name}` onto `{onto}`{repo.where} (it was at {_short(head)}, is at"
            f" {_short(new)})"
        )

    return Part(
        repo,
        f"git rebase {onto} {name}",
        (head, tip),
        run,
        source=name,
        target=onto,
        commits=len(commits),
        notes=notes,
        checkout=git.head_branch(repo.path) == name,
    )


def _cherry_pick(context: _Context, repo: Repo) -> Part:
    request = context.request
    into = _branch(repo, request.base) if request.base else _checked_out(repo)
    env = git.own_env()
    commits = []
    for revision in request.commits:
        found = git.resolve_commit(repo.path, revision, env)
        if found is None:
            raise Skip(f"there is no commit {revision}")
        commits.append(found)
    if _newest(repo, into) is None:
        raise Skip(f"there is no branch {into}")
    base = _target(context, repo, into)
    commits = [each for each in commits if not git.is_ancestor(repo.path, each, base.tip)]
    for each in commits:
        args = ("rev-list", "--count", "--merges", "--no-walk", each, "--")
        if git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT) != "0":
            raise land.Refused(f"{_short(each)} is a merge: pick the commits it brought instead")
    new = _replayed(repo, commits, base.tip, into)
    if new == base.tip:
        raise Skip(f"{into} has that already")
    _clear(repo, git.checked_out(repo.path, into), new)
    subjects = tuple(_subject(repo, each) for each in commits)

    def run() -> str:
        _advance(repo, base, new)
        return (
            f"cherry-picked {' '.join(map(_short, commits))} onto `{into}`{repo.where}, not pushed"
        )

    return Part(
        repo,
        f"git cherry-pick {' '.join(map(_short, commits))}",
        (*commits, base.tip, base.here),
        run,
        target=into,
        commits=len(commits),
        files=_changed(repo, base.tip, new),
        names=subjects,
        checkout=git.head_branch(repo.path) == into,
    )


def _subject(repo: Repo, commit: str) -> str:
    args = ("log", "--no-walk", "--no-show-signature", "--format=%h %s", commit, "--")
    return fit_line(git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT), 120)


def _push(context: _Context, repo: Repo) -> Part:
    request = context.request
    name = _branch(repo, request.branch) if request.branch else _checked_out(repo)
    remote = repo.remote
    if remote is None:
        raise Skip("it has no remote")
    here = _here(repo, name)
    if here is None:
        raise Skip(f"there is no branch {name} here")
    there = git.remote_tip(repo.path, remote, name, hosts.PUSH_SECONDS)
    if there == here or (there and git.is_ancestor(repo.path, here, there)):
        raise Skip(f"{remote} has all of {name}")
    _unprotected(context, repo, land.Base(name, remote, here, here, there))
    if there and not git.is_ancestor(repo.path, there, here):
        raise land.Refused(
            f"`{name}` on {remote}{repo.where} has commits that yours lacks: nothing is pushed by"
            " force, so those have to come here first"
        )
    since = (there,) if there else ("--not", f"--remotes={remote}")
    args = ("rev-list", "--count", here, *(("--not", *since) if there else since), "--")
    count = int(git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT))

    def run() -> str:
        if not git.push_commit(repo.path, remote, here, name, hosts.PUSH_SECONDS):
            raise git.GitError(f"`{name}` moved on {remote}{repo.where} meanwhile: ask again")
        if there is None:
            _track(repo, remote, name)
        return f"pushed `{name}`{repo.where} to {remote}"

    return Part(
        repo,
        f"git push {remote} {name}",
        (here, there),
        run,
        source=name,
        target=f"{remote}/{name}",
        commits=count,
        notes=() if there else (f"{name} is new on {remote}",),
    )


def _track(repo: Repo, remote: str, name: str) -> None:
    """A branch gets its upstream as it is first pushed (ADR 0036)."""
    env = git.own_env()
    try:
        args = ("for-each-ref", "--format=%(upstream)", f"refs/heads/{name}")
        if not git.git(repo.path, *args, timeout=git.CHECK_TIMEOUT, env=env):
            upstream = f"--set-upstream-to={remote}/{name}"
            git.git(repo.path, "branch", "--quiet", upstream, name, env=env, timeout=20.0)
    except git.GitError:
        pass  # it is pushed all the same


def _open_pull(context: _Context, repo: Repo) -> Part:
    request = context.request
    name, into = _branch(repo, request.branch), _branch(repo, request.base)
    if name == into:
        raise land.Refused(f"`{into}` cannot be merged into itself")
    row = new_pull.row_of(repo, name, into)
    if row["error"]:
        raise land.Refused(row["error"])
    if row["blocked"] == new_pull.NOTHING:
        same = _newest(repo, name) == _newest(repo, into)
        raise Skip(f"{name} and {into} are the same" if same else f"{into} has all of {name}")
    if row["blocked"]:
        raise Skip(row["blocked"])
    notes = []
    if row["unpushed"]:
        notes.append(f"{many(row['unpushed'], 'commit')} of {name} not pushed: left out")
    if row["push"]:
        notes.append(f"{name} is pushed first")

    def run() -> str:
        body = redact(request.body)
        title = redact(request.title)
        done = new_pull.open_in(context.store, repo, name, into, title, body, request.draft)
        return f"{'opened' if done['opened'] else 'found open'} {_linked(done)}{repo.where}"

    head = _here(repo, name) if row["push"] else _there(repo, name)
    draft = " --draft" if request.draft else ""
    return Part(
        repo,
        f"gh pr create --base {into} --head {name}{draft}"
        if not hosts.on_gitlab(repo.path)
        else f"glab mr create --target-branch {into} --source-branch {name}{draft}",
        (head, _there(repo, into)),
        run,
        source=name,
        target=into,
        commits=row["count"],
        files=row["files"],
        notes=tuple(notes),
    )


def _linked(pull: dict[str, Any]) -> str:
    number = f"#{pull['number']}" if pull["number"] else "a pull request"
    return f"[{number}]({pull['url']})" if str(pull["url"]).startswith("http") else number


def _pull(repo: Repo, request: Request) -> hosts.PullRequest:
    if repo.remote is None:
        raise Skip("it has no remote")
    number = request.number
    if not number:
        name = _branch(repo, request.branch)
        into = _branch(repo, request.base) if request.base else None
        found = hosts.last_pull_request(repo.path, name, into)
        if found is None or found.state != "OPEN" or found.number is None:
            raise Skip(f"{name} has no open pull request")
        number = found.number
    pull = hosts.pull_request(repo.path, number)
    if pull.state != "OPEN":
        raise land.Refused(f"#{number}{repo.where} is {pull.state.lower()} already")
    return pull


def _merge_pull(context: _Context, repo: Repo) -> Part:
    request = context.request
    pull = _pull(repo, request)
    number, into, head = pull.number or request.number, pull.base or "", pull.head or ""
    if pull.draft:
        raise land.Refused(f"#{number}{repo.where} is a draft: it has to be marked ready first")
    tip = git.remote_tip(repo.path, repo.remote or "", into, hosts.PUSH_SECONDS)
    _unprotected(context, repo, land.Base(into, repo.remote, tip or "", None, tip))

    def run() -> str:
        hosts.merge_pull_request(repo.path, number, request.method, head)
        return f"merged [#{number}]({pull.url}) into `{into}`{repo.where}"

    return Part(
        repo,
        f"glab mr merge {number}"
        if hosts.on_gitlab(repo.path)
        else f"gh pr merge {number} --{request.method}",
        (head, into),
        run,
        source=pull.branch,
        target=into,
        names=(f"#{number} {pull.title}",),
    )


def _close_pull(context: _Context, repo: Repo) -> Part:
    pull = _pull(repo, context.request)
    number = pull.number or context.request.number

    def run() -> str:
        hosts.close_pull_request(repo.path, number)
        return f"closed [#{number}]({pull.url}){repo.where}, not merged"

    return Part(
        repo,
        f"{'glab mr' if hosts.on_gitlab(repo.path) else 'gh pr'} close {number}",
        (pull.head,),
        run,
        source=pull.branch,
        target=pull.base,
        names=(f"#{number} {pull.title}",),
    )


PLANNERS: dict[str, Callable[[_Context, Repo], Part]] = {
    CREATE: _create,
    SWITCH: _switch,
    MERGE: _merge,
    REBASE: _rebase,
    CHERRY_PICK: _cherry_pick,
    PUSH: _push,
    OPEN_PULL: _open_pull,
    MERGE_PULL: _merge_pull,
    CLOSE_PULL: _close_pull,
}
