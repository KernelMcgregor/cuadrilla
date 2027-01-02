"""Guard rails for the package layout: import layers and the facade.

The modules are parsed, not imported. An import counts wherever it appears: at module level
or inside a function ("lazy"); only `if TYPE_CHECKING:` blocks are skipped, as they never run.

The exception lists below may only shrink: a test fails when one holds more than needed.
"""

from __future__ import annotations

import ast
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

PACKAGE = Path(__file__).resolve().parent.parent / "src" / "agentd"

# Module (first dotted component below `agentd`) -> layer. A module may import from its own
# layer or any layer of a lower rank; interfaces must not import the store module at all.
LAYERS = {
    "cli": "interfaces",
    "__main__": "interfaces",  # `python -m agentd`, which the background service runs
    "mcp_server": "interfaces",
    "web": "interfaces",
    "gui": "interfaces",  # `cuadrilla app`: the dashboard in its own window
    "service": "core",
    "core": "core",  # every core/ module: dispatch, launcher, ..., delivery, access, reads
    "runner": "runner",
    "models": "domain",
    "settings": "domain",
    "roles": "domain",
    "loadout": "domain",
    "replies": "domain",
    "timeline": "domain",
    "textfmt": "domain",
    "agent_names": "domain",  # what an agent is called, and the line on what it is for
    "branch_flow": "domain",  # owns its tables: where chats start and land, where releases go
    "branch_names": "domain",  # the names of the agents' branches and worktree folders
    "errors": "domain",
    "notify": "domain",  # notification rules; its run SQL moves to the store in task 6
    "board": "domain",  # self-contained feature owning its table
    "decisions": "domain",  # self-contained feature owning its table
    "automation": "domain",  # self-contained feature owning its table: automation profiles
    "approvals": "domain",  # what a turn stopped to ask the owner, and what they allowed
    "overnight": "domain",  # self-contained feature owning its table: overnight mode
    "record": "domain",  # self-contained feature owning its table: the record of every chat
    "edits": "domain",  # what a tool call changed in the files it wrote
    "chat_state": "domain",  # self-contained feature owning its table: what is set on a chat
    "step_runs": "domain",  # owns its tables: the record of a chat's runs of a workflow with steps
    "done_rounds": "domain",  # owns its table: the checks of what a profile says done means
    "step_team": "domain",  # the agents a workflow's step may start
    "rules": "domain",  # a workflow's rules on the diff, and the project's committed settings
    "dependencies": "domain",  # the dependencies of manifests and lockfiles
    "checklists": "domain",  # self-contained feature owning its table: each agent's steps
    "chat_ports": "domain",  # self-contained feature owning its tables: ports and servers
    "messages": "domain",  # self-contained feature owning its table
    "capabilities": "domain",  # the registry of agent capabilities and their resolution
    "connections": "domain",  # owns its table: the services a project uses, and their status
    "connection_access": "domain",  # owns its tables: what agents may do with each MCP server
    "outside_changes": "domain",  # owns its tables: the changes outside the code, asked first
    "mcp": "domain",  # MCP servers added in cuadrilla: entries, checks, what is shown
    "mcp_keys": "domain",  # owns its table: which of their variables have a key
    "skills": "domain",  # the skill registry: every skill an agent could be routed
    "harness_files": "domain",  # what each harness reads: folders, files, built-in tools
    "skill_lines": "domain",  # what skills say on an automation profile's dials
    "inventory": "domain",  # what shapes a project's agents, read from those files
    "skill_routing": "domain",  # the skills of each agent's slice, out of the registry
    "workflows": "domain",  # workflow files: format, lookup and validation
    "archon": "domain",  # Archon's workflow files, read as ours
    "workflow_picks": "domain",  # owns its table: a chat on Auto, until its lead picks
    "plan_files": "domain",  # where a plan review is, and its files
    "plan_first": "domain",  # the Plan first dial, read as a chat's work starts
    "diagram_lines": "domain",  # when a chat's lead draws its plan and what it changed
    "plans": "domain",  # plan review: the reviewer, the answers, the task folder
    "task_workflow": "domain",  # a task's workflow at run time: its lead and its roles
    "memory": "domain",  # memory files: user, project and private (M3)
    "corrections": "domain",  # self-contained feature owning its table: the owner's corrections
    "memory_prompt": "domain",  # what each agent reads of memory: routing, precedence
    "preview": "domain",  # the desktop app's browser tools, signed for an agent's turn
    "owner": "domain",  # the owner's secret, which the desktop app's calls carry
    "issues": "domain",  # issue statuses that leads set, through the desktop app
    "applied": "domain",  # owns its table: the files a chat applied to the folder
    "maps": "domain",  # owns its table: the project's map on disk, and the chat that draws it
    "pull_checks": "domain",  # owns its tables: the chats' pull requests and their checks
    "landing": "domain",  # owns its tables: where a chat's work lands, and what landed
    "repo_trees": "domain",  # owns its table: the worktrees of a folder's repositories
    "run_commands": "domain",  # owns its table: what a project runs, found and confirmed
    "worktree_setup": "domain",  # owns its tables: what sets up a new worktree, and how it went
    "env_files": "domain",  # owns its tables: which env files a worktree gets, and writing them
    "launch": "domain",  # a worktree's .claude/launch.json: its dev servers
    "store": "infra",
    "git": "infra",
    "hosts": "infra",  # the repository's host: pushes and pull requests through `gh`
    "copies": "infra",  # copies of folders without Git, and their snapshots
    "providers": "infra",
    "keep_awake": "infra",
    "desktop": "infra",
    "config": "infra",  # paths and environment
    "permissions": "infra",  # the levels of what agents may do, and the deny list
    "redact": "infra",  # tokens of well-known formats, and their removal
    "keychain": "infra",  # the system's store of secrets: the Mac's Keychain, Secret Service
    "app_open": "infra",  # requests to the open window of `cuadrilla app`
    "autostart": "infra",  # launchd agent and systemd user unit for `cuadrilla web`
    "memory_guard": "infra",  # hook script used by the Claude provider
    "ownership_guard": "infra",  # hook script used by the Claude provider
    "plan_guard": "infra",  # hook script used by the Claude provider
    "commit_guard": "infra",  # hook script used by the Claude provider
    "listeners": "infra",  # which processes listen on a port, and where they come from
    "procstart": "infra",  # the kernel's record of a process's start, against a reused pid
    "diagrams": "domain",  # the Diagrams capability: its pinned release, and drawing with it
    "devserver": "infra",  # dev server processes, their ports and their record
}
# The runner is a process entry point that uses the core (core/lifecycle); the core starts it
# by command line (core/launcher), never by import.
RANK = {"interfaces": 4, "runner": 3, "core": 2, "domain": 1, "infra": 0}

NO_TASK = "no plan task; revisit with tasks 6/12"
# (importer, imported) -> (number of imports, where they are, why) for the imports that go
# against the layering or form a cycle today; an interface importing the store has none. More
# imports than pinned, or a lazy one turned module level, fails; so does a count above the real
# one.
IMPORT_EXCEPTIONS = {
    ("roles", "loadout"): (1, "module level", f"cycle with loadout -> roles; {NO_TASK}"),
    ("loadout", "roles"): (1, "lazy", f"cycle with roles -> loadout; {NO_TASK}"),
    ("store", "models"): (1, "module level", f"rows to model objects; {NO_TASK}"),
    ("providers.base", "models"): (1, "module level", f"Agent, Event; {NO_TASK}"),
    ("providers.base", "loadout"): (1, "module level", f"Loadout; {NO_TASK}"),
    ("providers.claude", "models"): (1, "module level", f"Agent, Event, Usage; {NO_TASK}"),
    ("providers.claude", "loadout"): (1, "module level", f"Loadout; {NO_TASK}"),
    ("providers.codex", "models"): (1, "module level", f"Agent, Event, Usage; {NO_TASK}"),
    ("keep_awake", "settings"): (1, "module level", f"keep_awake setting; {NO_TASK}"),
    ("desktop", "settings"): (1, "module level", f"desktop_notifications setting; {NO_TASK}"),
    ("desktop", "notify"): (1, "module level", f"notify.settled; {NO_TASK}"),
    ("desktop", "models"): (1, "module level", f"RunStatus; {NO_TASK}"),
}

# The reads of one agent's runs that timeline.AgentRuns takes together (Store.snapshot): no
# function outside these modules calls two or more of them, it reads the snapshot instead.
RUN_READS = {"runs_of", "meta_of", "usage_of", "compactions"}
RUN_READ_MODULES = {"store", "timeline"}
# "module:function" -> why it may still call two or more of RUN_READS.
RUN_READ_EXCEPTIONS: dict[str, str] = {}


@dataclass(frozen=True)
class Import:
    importer: str
    imported: str
    line: int
    lazy: bool

    @property
    def where(self) -> str:
        return "lazy" if self.lazy else "module level"

    def __str__(self) -> str:
        return f"{self.importer} -> {self.imported} (line {self.line}, {self.where})"


def module_name(path: Path) -> str:
    parts = list(path.relative_to(PACKAGE).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


def is_module(dotted: str) -> bool:
    base = PACKAGE.joinpath(*dotted.split(".")) if dotted else PACKAGE
    return base.with_suffix(".py").is_file() or (base / "__init__.py").is_file()


def resolve(node: ast.Import | ast.ImportFrom, name: str, is_package: bool) -> list[str]:
    """The package modules (dotted, below `agentd`) an import statement loads."""
    if isinstance(node, ast.Import):
        targets = [alias.name for alias in node.names]
        return [t.removeprefix("agentd.") for t in targets if t.startswith("agentd.")]
    if node.level:
        package = name.split(".") if is_package else name.split(".")[:-1]
        package = package[: len(package) - (node.level - 1)]
        base = ".".join(package + ([node.module] if node.module else []))
    elif node.module == "agentd" or (node.module or "").startswith("agentd."):
        base = node.module.removeprefix("agentd").lstrip(".")
    else:
        return []
    found = []
    for alias in node.names:
        sub = f"{base}.{alias.name}" if base else alias.name
        found.append(sub if is_module(sub) else base)
    return [m for m in found if m]


def is_type_checking(test: ast.expr) -> bool:
    return (isinstance(test, ast.Name) and test.id == "TYPE_CHECKING") or (
        isinstance(test, ast.Attribute) and test.attr == "TYPE_CHECKING"
    )


def imports_of(path: Path) -> list[Import]:
    name = module_name(path)
    is_package = path.name == "__init__.py"
    found: list[Import] = []

    def visit(node: ast.AST, lazy: bool) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.If) and is_type_checking(child.test):
                for stmt in child.orelse:
                    visit(stmt, lazy)
            elif isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.Lambda):
                visit(child, True)
            elif isinstance(child, ast.Import | ast.ImportFrom):
                for target in resolve(child, name, is_package):
                    if target != name:
                        found.append(Import(name, target, child.lineno, lazy))
            else:
                visit(child, lazy)

    visit(ast.parse(path.read_text(), filename=str(path)), False)
    return list(dict.fromkeys(found))  # one entry per statement, not per imported name


def modules() -> dict[str, Path]:
    return {module_name(path): path for path in sorted(PACKAGE.rglob("*.py")) if module_name(path)}


def all_imports() -> list[Import]:
    return [imp for path in modules().values() for imp in imports_of(path)]


def layer(module: str) -> str:
    return LAYERS[module.split(".")[0]]


def violations() -> dict[tuple[str, str], list[Import]]:
    """Imports of a higher layer, imports in a cycle and imports of the store from an interface,
    by (importer, imported)."""
    imports = all_imports()
    graph: dict[str, set[str]] = defaultdict(set)
    for imp in imports:
        graph[imp.importer].add(imp.imported)

    def reaches(start: str, goal: str) -> bool:
        seen, todo = set(), [start]
        while todo:
            node = todo.pop()
            if node == goal:
                return True
            if node not in seen:
                seen.add(node)
                todo.extend(graph[node])
        return False

    found: dict[tuple[str, str], list[Import]] = defaultdict(list)
    for imp in imports:
        upward = RANK[layer(imp.imported)] > RANK[layer(imp.importer)]
        store = layer(imp.importer) == "interfaces" and imp.imported.split(".")[0] == "store"
        if upward or store or reaches(imp.imported, imp.importer):
            found[imp.importer, imp.imported].append(imp)
    return found


def test_every_module_has_a_layer():
    unplaced = sorted(m for m in modules() if m.split(".")[0] not in LAYERS)
    assert not unplaced, f"add these modules to LAYERS: {unplaced}"
    assert set(LAYERS.values()) == set(RANK)


def test_imports_follow_the_layers():
    problems = []
    for pair, imps in sorted(violations().items()):
        allowed, where, _ = IMPORT_EXCEPTIONS.get(pair, (0, "", ""))
        if len(imps) > allowed or any(imp.where != where for imp in imps):
            problems += [str(imp) for imp in imps]
    assert not problems, "imports against the layering, in a cycle or of the store:\n" + "\n".join(
        problems
    )


def test_import_exceptions_are_still_needed():
    found = violations()
    stale = {
        pair: len(found.get(pair, []))
        for pair, (allowed, _, _) in IMPORT_EXCEPTIONS.items()
        if len(found.get(pair, [])) < allowed
    }
    assert not stale, f"lower these IMPORT_EXCEPTIONS counts (remove at 0): {stale}"


def store_accesses(path: Path) -> list[int]:
    tree = ast.parse(path.read_text(), filename=str(path))
    return [n.lineno for n in ast.walk(tree) if isinstance(n, ast.Attribute) and n.attr == "store"]


def test_interfaces_do_not_use_the_store():
    """The interfaces go through the facade: no `.store` attribute at all, no exceptions."""
    used = {
        name: lines
        for name, path in modules().items()
        if layer(name) == "interfaces" and (lines := store_accesses(path))
    }
    assert not used, f"`.store` used in interfaces (module: lines); add a facade read: {used}"


def run_reads(path: Path) -> dict[str, set[str]]:
    """Which of RUN_READS each function (with what it nests) calls, by qualified name."""
    found: dict[str, set[str]] = {}

    def visit(node: ast.AST, prefix: str) -> None:
        for child in ast.iter_child_nodes(node):
            name = prefix
            if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                name = f"{prefix}.{child.name}" if prefix else child.name
            if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef):
                found[name] = {
                    n.func.attr
                    for n in ast.walk(child)
                    if isinstance(n, ast.Call)
                    and isinstance(n.func, ast.Attribute)
                    and n.func.attr in RUN_READS
                }
            visit(child, name)

    visit(ast.parse(path.read_text(), filename=str(path)), "")
    return found


def joined_run_reads() -> dict[str, set[str]]:
    return {
        f"{module}:{function}": reads
        for module, path in modules().items()
        if module.split(".")[0] not in RUN_READ_MODULES
        for function, reads in run_reads(path).items()
        if len(reads) >= 2
    }


def test_runs_are_read_through_the_timeline():
    joined = joined_run_reads()
    unexpected = {n: sorted(r) for n, r in joined.items() if n not in RUN_READ_EXCEPTIONS}
    assert not unexpected, f"read these through timeline.AgentRuns: {unexpected}"
    stale = sorted(set(RUN_READ_EXCEPTIONS) - set(joined))
    assert not stale, f"remove these RUN_READ_EXCEPTIONS: {stale}"
