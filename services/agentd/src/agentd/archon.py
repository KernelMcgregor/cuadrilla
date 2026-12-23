"""Archon's workflow files (https://archon.diy, `.archon/workflows/`), read as ours.

An Archon workflow is a graph of `nodes`; ours is a list of steps. `convert` puts the nodes in
the order of their `depends_on`, one step each, and says in its notes what did not carry over.
It reads the format as Archon documents it, and the two older spellings files still have: a
loop's `until` signal and an `approval` node. docs/workflows.md#from-archon has the mapping.

  prompt, command     an agent step with the text (a command's file is read) as instructions
  bash, script        an agent step told to run it: only rules run commands without an agent
  loop                the agent step's loop: `until_bash` a command, `until_field` a result
  wait, approval      a gate
  cancel              a branch to the end
  when                a branch around the step, on a result the earlier step declares
  side by side        a parallel block, when every node there is a plain agent's

Variables (`$ARGUMENTS`, `$plan.output`) stay in the text, with a legend after it.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from itertools import groupby
from typing import Any

from . import providers, roles, workflows
from .workflows import WorkflowError

KINDS = ("prompt", "command", "bash", "script", "loop", "wait", "approval", "cancel")
AGENTS = ("prompt", "command", "bash", "script", "loop")
GATES = ("wait", "approval")
# What says nothing about how the workflow runs, so its loss is not worth a note.
SILENT = {"id", "name", "description", "display", "tags", "nodes", "depends_on", "when"}
EDITS = {"Edit", "Write", "NotebookEdit"}
INSTRUCTIONS_CHARS = 20_000  # the most a step's instructions, a gate's question, ... may have
ASK_CHARS = 1000
MAX_ROUNDS = 20
MAX_PARALLEL = 16
MAX_CASES = 32
MAX_MINUTES = 10_080
VARIABLES = {
    "ARGUMENTS": "the chat's task",
    "USER_MESSAGE": "the chat's task",
    "CONTEXT": "the chat's task",
    "ARTIFACTS_DIR": "the task folder your brief names",
    "BASE_BRANCH": "the branch the chat started from",
    "DOCS_DIR": "the project's `docs/` folder",
    "WORKFLOW_ID": "the chat's id",
    "LOOP_PREV_OUTPUT": "the last round's answer, which your brief names",
    "LOOP_USER_INPUT": "what the owner answered last",
}
VARIABLE = re.compile(rf"\$({'|'.join(VARIABLES)})\b")
OUTPUT = re.compile(r"\$([A-Za-z_][\w-]*)\.output(?:\.([A-Za-z_][\w-]*))?")
UNKNOWN = re.compile(r"\$(?:INPUTS|LOOP_PREV)\.[\w.-]*\w|\$(?:PACK_DIR|STATE_DIR)\b")
ATOM = re.compile(
    r"^\$([A-Za-z_][\w-]*)\.output(?:\.([A-Za-z_][\w-]*))?\s*(==|!=)\s*"
    r"(?:'([^']*)'|\"([^\"]*)\"|([\w.-]+))$"
)

# When a step runs: any of these, each a set of (step, result) that must all hold. ALWAYS is
# the one empty set; NEVER has none.
Guard = frozenset[frozenset[tuple[str, str]]]
ALWAYS: Guard = frozenset({frozenset()})
NEVER: Guard = frozenset()


def is_archon(data: dict[str, Any]) -> bool:
    return "nodes" in data


@dataclass
class _Node:
    raw: dict[str, Any]
    name: str  # its id in the file
    id: str  # its step's
    kind: str  # one of KINDS, or "" for one we have no step for
    needs: list[str]
    guard: Guard = ALWAYS
    text: str = ""  # what its agent is told, or its gate asks
    answer: str | None = None  # the field of its answer that is its result
    results: dict[str, str] = field(default_factory=dict)  # the field's values to results


def convert(
    data: dict[str, Any], command: Callable[[str], str | None], name: str | None = None
) -> tuple[dict[str, Any], list[str]]:
    """The fields of our workflow for Archon's, unchecked, and what did not carry over, a line
    each. `command` gives the text of a command file by its name, None without one; `name`
    names the workflow, else its own name does. Raises WorkflowError for a file that is not a
    graph of nodes."""
    return _Reader(data, command).workflow(name)


class _Reader:
    def __init__(self, data: dict[str, Any], command: Callable[[str], str | None]) -> None:
        self.data = data
        self.command = command
        self.notes: list[str] = []
        self.nodes = self._nodes()
        self.layers = self._layers()
        self.place = {node.name: n for n, layer in enumerate(self.layers) for node in layer}

    def note(self, text: str) -> None:
        if text not in self.notes:
            self.notes.append(text)

    def workflow(self, name: str | None) -> tuple[dict[str, Any], list[str]]:
        for layer in self.layers:
            for node in layer:
                node.guard = self._guard(node)
                self._read(node)
        self._read_by()
        blocks = [block for layer in self.layers for block in self._blocks(layer)]
        steps = self._branched(blocks)
        if not steps:
            raise WorkflowError("nodes: none of them can be a step here")
        self._left_out("the workflow", self.data, {"provider", "model", "effort"})
        self.note(
            "Archon's workflows have no end: this one ends with `none`, so nothing is merged and"
            " no pull request opened unless a step does it; `end` can say otherwise"
        )
        title = str(self.data.get("name") or "")
        about = " ".join(str(self.data.get("description") or "").split())
        if len(about) > 1000:
            about = about[:999] + "…"
            self.note("the description is cut to 1,000 characters")
        return {
            "name": name or _slug(title, 64) or "imported",
            "description": about or f"Imported from Archon's {title or 'workflow'}.",
            "team": {"worktrees": "shared"},
            "steps": steps,
            "end": {"action": "none"},
        }, self.notes

    # -- the graph --------------------------------------------------------------------------

    def _nodes(self) -> dict[str, _Node]:
        raw = self.data.get("nodes")
        if not isinstance(raw, list) or not raw:
            raise WorkflowError("nodes: an Archon workflow has a list of nodes")
        nodes: dict[str, _Node] = {}
        taken = {workflows.END}
        for index, each in enumerate(raw):
            name = each.get("id") if isinstance(each, dict) else None
            if not isinstance(name, str) or not name:
                raise WorkflowError(f"nodes.{index}: a node is a mapping with an id")
            if name in nodes:
                raise WorkflowError(f"nodes.{index}.id: '{name}' is the id of another node")
            needs = each.get("depends_on") or []
            if not isinstance(needs, list) or not all(isinstance(need, str) for need in needs):
                raise WorkflowError(f"nodes.{index}.depends_on: must be a list of ids")
            base = _slug(name, 56)
            base = base if base[:1].isalpha() else f"step-{base}".rstrip("-")
            step, n = base, 2
            while step in taken:
                step, n = f"{base}-{n}", n + 1
            taken.add(step)
            kind = next((kind for kind in KINDS if kind in each), "")
            if kind == "wait" and not (isinstance(each[kind], dict) and "attention" in each[kind]):
                kind = ""  # for a time or an event
            nodes[name] = _Node(each, name, step, kind, needs)
        return nodes

    def _layers(self) -> list[list[_Node]]:
        """The nodes by how many come before them, in the file's order within a layer."""
        depth: dict[str, int] = {}
        left = list(self.nodes.values())
        for node in left:
            if unknown := [need for need in node.needs if need not in self.nodes]:
                raise WorkflowError(f"nodes: '{node.name}' depends on '{unknown[0]}', not a node")
        while left:
            ready = [node for node in left if all(need in depth for need in node.needs)]
            if not ready:
                names = ", ".join(node.name for node in left)
                raise WorkflowError(f"nodes: these depend on each other: {names}")
            for node in ready:
                depth[node.name] = 1 + max((depth[need] for need in node.needs), default=-1)
            left = [node for node in left if node.name not in depth]
        layers: list[list[_Node]] = [[] for _ in range(max(depth.values()) + 1)]
        for node in self.nodes.values():
            layers[depth[node.name]].append(node)
        return layers

    # -- when a node runs -------------------------------------------------------------------

    def _guard(self, node: _Node) -> Guard:
        """Its own `when`, and as Archon skips what follows a skipped node, theirs."""
        guard = ALWAYS
        rule = node.raw.get("trigger_rule", "all_success")
        guarded = [need for need in node.needs if self.nodes[need].guard != ALWAYS]
        if rule == "all_success":
            for need in guarded:
                # A `cancel` that did not run stopped nothing.
                if self.nodes[need].kind != "cancel":
                    guard = _both(guard, self.nodes[need].guard)
            if guard == NEVER:
                self.note(f"node '{node.name}': left out with a node it depends on")
                return NEVER
        elif guarded:
            self.note(
                f"node '{node.name}': `trigger_rule: {rule}` became: it runs whether or not the"
                " nodes before it did"
            )
        if (when := node.raw.get("when")) is None:
            return guard
        own = self._when(node, str(when))
        if own is None and not node.kind:
            return guard  # left out anyway
        if own is None:
            self.note(
                f"node '{node.name}': its `when` ({_short(when)}) asks what no step's result"
                " says, so "
                + ("it is left out" if node.kind == "cancel" else "it always runs: check it")
            )
            return NEVER if node.kind == "cancel" else guard
        if own == NEVER:
            self.note(
                f"node '{node.name}': left out, since it ran when the owner rejected; at a gate"
                " here you send the work back or stop the workflow"
            )
        guard = _both(guard, own)
        if len(guard) > MAX_CASES:
            self.note(f"node '{node.name}': its `when` has too many cases, so it always runs")
            return ALWAYS
        return guard

    def _when(self, node: _Node, when: str) -> Guard | None:
        """The condition as a guard; None when a part of it is no step's result."""
        found = NEVER
        for either in when.split("||"):
            every = ALWAYS
            for part in either.split("&&"):
                atom = self._atom(node, part.strip())
                if atom is None:
                    return None
                every = _both(every, atom)
            found |= every
        return found

    def _atom(self, node: _Node, text: str) -> Guard | None:
        match = ATOM.match(text)
        source = self.nodes.get(match[1]) if match else None
        if match is None or source is None or self.place[source.name] >= self.place[node.name]:
            return None
        value = next(each for each in match.groups()[3:] if each is not None)
        equal = match[3] == "=="
        if source.kind in GATES:
            if match[2] != "decision" or value not in ("approve", "reject"):
                return None
            return ALWAYS if (value == "approve") == equal else NEVER
        if match[2] is None or source.kind not in AGENTS or not self._claim(source, match[2]):
            return None
        if value not in source.results:
            return None
        picked = [r for v, r in source.results.items() if (v == value) == equal]
        return frozenset(frozenset({(source.id, result)}) for result in picked)

    def _claim(self, node: _Node, name: str) -> bool:
        """Whether the field `name` of the node's answer is its result: a step has one, so the
        first field asked for is it, when its schema names its values."""
        if node.answer is not None:
            return node.answer == name
        schema = node.raw.get("output_format")
        fields = schema.get("properties") if isinstance(schema, dict) else None
        spec = fields.get(name) if isinstance(fields, dict) else None
        if not isinstance(spec, dict):
            return False
        if spec.get("type") == "boolean":
            word = _word(name)
            results = {"true": word, "false": f"not_{word}"}
        else:
            values = spec.get("enum")
            if not isinstance(values, list) or not all(isinstance(v, str) for v in values):
                return False
            results = {value: _word(value) for value in values}
        if not results or len(set(results.values())) < len(results):
            return False
        node.answer, node.results = name, results
        return True

    # -- a node's text ----------------------------------------------------------------------

    def _read(self, node: _Node) -> None:
        raw = node.raw
        if node.kind == "":
            what = next(
                (k for k in ("loop_group", "workflow", "include", "wait") if k in raw), None
            )
            self.note(
                f"node '{node.name}': left out, "
                + (f"there is no step for `{what}`" if what else "it does nothing known here")
            )
        elif node.kind == "loop":
            loop = raw["loop"] if isinstance(raw["loop"], dict) else {}
            node.text = str(loop.get("prompt") or "") or self._command(node, loop.get("command"))
        elif node.kind == "command":
            node.text = self._command(node, raw["command"])
        elif node.kind in ("bash", "script"):
            how = {"uv": " with uv (Python)", "bun": " with bun"}.get(str(raw.get("runtime")), "")
            node.text = (
                f"Run this {'shell script' if node.kind == 'bash' else 'script'}{how} from the top"
                " of the chat's worktree and change nothing else. Hand over what it prints; if it"
                f" fails, say so with its output.\n\n~~~\n{str(raw[node.kind]).strip()}\n~~~"
            )
            self.note(f"node '{node.name}': an agent runs its {node.kind}, which ran without one")
        elif node.kind == "wait":
            wait = raw["wait"]
            node.text = str(wait["attention"])
            if wait.get("form", "message") != "approval":
                self.note(
                    f"node '{node.name}': its gate takes an approval, or a comment that sends the"
                    " step before it back, and no other answer"
                )
        elif node.kind == "approval":
            approval = raw["approval"] if isinstance(raw["approval"], dict) else {}
            node.text = str(approval.get("message") or "Approve?")
            self._left_out(f"node '{node.name}'", approval, {"message"}, "approval.")
        elif node.kind == "prompt":
            node.text = str(raw["prompt"])

    def _command(self, node: _Node, name: object) -> str:
        text = self.command(name) if isinstance(name, str) else None
        if text is not None:
            match = roles.FRONTMATTER.match(text)
            return text[match.end() :].strip() if match else text.strip()
        self.note(
            f"node '{node.name}': its command file '{name}' was not found: write its instructions"
            " in the step"
        )
        return f"Do what the command `{name}` says. (Its file was not found at the import.)"

    def _read_by(self) -> None:
        """The nodes whose answer another one reads, which hand it over as a file."""
        self.handed: dict[str, None] = {}
        for node in self.nodes.values():
            for name, _ in OUTPUT.findall(node.text):
                source = self.nodes.get(name)
                if source and source.kind in AGENTS and source.guard != NEVER:
                    self.handed[name] = None

    def _legend(self, node: _Node) -> str:
        """What the variables in the node's text stand for here."""
        lines = [f"- `${name}`: {VARIABLES[name]}" for name in _unique(VARIABLE.findall(node.text))]
        for name, part in _unique(OUTPUT.findall(node.text)):
            source = self.nodes.get(name)
            if name in self.handed and source:
                of = f"`{part}` in the file" if part else "the file"
                lines.append(
                    f"- `${name}.output{'.' + part if part else ''}`: {of} `{source.id}.md` in the"
                    " task folder, when that step ran"
                )
            elif source and source.kind in GATES:
                lines.append(f"- `${name}.output`: what the owner answered at `{source.id}`")
            else:
                self.note(f"node '{node.name}': `${name}.output` has no value here")
        for name in _unique(UNKNOWN.findall(node.text)):
            self.note(f"node '{node.name}': `{name}` has no value here")
        return "In this text:\n" + "\n".join(lines) if lines else ""

    # -- a node's step ----------------------------------------------------------------------

    def _blocks(self, layer: list[_Node]) -> list[tuple[Guard, dict[str, Any] | None]]:
        """The layer's steps, each with when it runs; None is a `cancel`, which goes to the
        end."""
        nodes = [node for node in layer if node.kind and node.guard != NEVER]
        nodes.sort(key=lambda node: node.kind != "cancel")
        plain = all(node.kind in AGENTS[:-1] and node.guard == ALWAYS for node in nodes)
        first = self.place[layer[0].name] == 0
        if 2 <= len(nodes) <= MAX_PARALLEL and plain and not first:
            taken = {node.id for node in self.nodes.values()}
            base = f"parallel-{self.place[layer[0].name]}"
            block = next(name for n in range(99) if (name := base + f"-{n}" * bool(n)) not in taken)
            self.note(
                f"parallel step '{block}': each of its steps has a worktree of its own, merged"
                " after; in Archon they shared one"
            )
            inner = [self._agent(node, alone=False) for node in nodes]
            return [(ALWAYS, {"id": block, "parallel": {"steps": inner, "wait": "all"}})]
        working = [node.name for node in nodes if node.kind != "cancel"]
        if len(working) > 1:
            why = " (a chat starts with one agent)" if first and plain else ""
            self.note(
                f"these ran side by side and now run one after the other: {', '.join(working)}{why}"
            )
        out: list[tuple[Guard, dict[str, Any] | None]] = []
        for node in nodes:
            if node.kind == "cancel":
                if node.guard == ALWAYS:
                    self.note(f"node '{node.name}': left out, it would end every run there")
                else:
                    out.append((node.guard, None))
                    self.note(f"node '{node.name}': goes to the end; its reason is not shown")
            elif node.kind in GATES:
                out.append((node.guard, self._gate(node)))
            else:
                out.append((node.guard, self._agent(node, alone=True)))
        return out

    def _gate(self, node: _Node) -> dict[str, Any]:
        gate: dict[str, Any] = {}
        shown = [
            self.nodes[n].id for n, _ in _unique(OUTPUT.findall(node.text)) if n in self.handed
        ]
        if shown:
            gate["show"] = f"{shown[0]}.md"
        ask = OUTPUT.sub(
            lambda m: f"`{self.nodes[m[1]].id}.md`" if m[1] in self.handed else m[0], node.text
        ).strip()
        if len(ask) > ASK_CHARS:
            ask = ask[: ASK_CHARS - 1] + "…"
            self.note(f"node '{node.name}': its question is cut to 1,000 characters")
        gate["ask"] = ask or "Approve?"
        self._left_out(f"node '{node.name}'", node.raw, {node.kind, "trigger_rule"})
        return {"id": node.id, "gate": gate}

    def _agent(self, node: _Node, alone: bool) -> dict[str, Any]:
        """The node's agent step; `alone`: not in a parallel block, so its agent is the chat's
        lead, which reads the main checkout and has workers do the edits."""
        raw = node.raw
        used = {node.kind, "trigger_rule", "runtime", "output_format", "provider", "model"}
        used |= {"effort", "allowed_tools", "denied_tools", "maxBudgetUsd", "timeout"}
        step: dict[str, Any] = {"id": node.id, "agent": {}}
        loop = self._loop(node) if node.kind == "loop" else None
        agent = step["agent"]
        agent["instructions"] = self._instructions(node)
        agent.update(self._program(node))
        if tools := self._tools(node, alone):
            agent["tools"] = tools
        if node.name in self.handed:
            step["output"] = f"{node.id}.md"
        if node.results:
            step["results"] = list(node.results.values())
        if loop:
            step["loop"] = loop
        caps: dict[str, Any] = {}
        limits = {**raw, **(raw["loop"] if loop and isinstance(raw["loop"], dict) else {})}
        if (minutes := _number(limits.get("timeout"))) is not None:
            caps["minutes"] = min(max(1, math.ceil(minutes / 60_000)), MAX_MINUTES)
        if (cost := _number(raw.get("maxBudgetUsd"))) is not None:
            caps["cost_usd"] = min(cost, 10_000)
        if caps:
            step["caps"] = caps
        if raw.get("context") in ("shared", "same") or isinstance(raw.get("context"), dict):
            self.note(f"node '{node.name}': starts a new session, where `context` kept one")
        self._left_out(f"node '{node.name}'", raw, used | {"context"})
        return step

    def _instructions(self, node: _Node) -> str:
        parts = [node.text.strip() or "Do this step's part of the chat's task."]
        schema = node.raw.get("output_format")
        if node.name in self.handed and isinstance(schema, dict):
            parts.append(
                f"Write `{node.id}.md` as JSON that fits this schema:\n\n~~~\n"
                f"{json.dumps(schema, indent=2, ensure_ascii=False)}\n~~~"
            )
        if node.answer:
            words = ", ".join(f"`{r}` for {v}" for v, r in node.results.items())
            parts.append(f"The result you give is your answer's `{node.answer}`: {words}.")
        elif node.results:
            words = " or ".join(f"`{result}`" for result in node.results.values())
            parts.append(f"Give {words} as your result, instead of the signal the text names.")
        parts.append(self._legend(node))
        text = "\n\n".join(filter(None, parts))
        if len(text) > INSTRUCTIONS_CHARS:
            raise WorkflowError(
                f"node '{node.name}': its instructions have {len(text):,} characters, and a step"
                f" takes {INSTRUCTIONS_CHARS:,}: shorten its text or split the node"
            )
        return text

    def _program(self, node: _Node) -> dict[str, Any]:
        """The step's program, model and effort: the node's, else the workflow's."""
        raw, own = {**self.data, **node.raw}, node.raw
        if own.get("provider", self.data.get("provider")) != self.data.get("provider"):
            raw["model"] = own.get("model")  # the workflow's model is its own provider's
        found: dict[str, Any] = {}

        def where(key: str) -> str:
            return f"node '{node.name}'" if key in own else "the workflow"

        program = raw.get("provider")
        if isinstance(program, str) and program in providers.PROVIDERS:
            found["program"] = program
        elif program:
            self.note(
                f"{where('provider')}: there is no program '{program}' here, so it takes the chat's"
            )
        if model := raw.get("model"):
            model = ", ".join(map(str, model)) if isinstance(model, list) else model
            unknown = found.get("program", "claude") == "claude" and (
                not isinstance(model, str) or workflows.rank(model) is None
            )
            if unknown or (program and "program" not in found):
                self.note(
                    f"{where('model')}: the model '{model}' is not known here, so it takes the"
                    " chat's"
                )
            else:
                found["model"] = str(model)
        if effort := raw.get("effort"):
            if effort in workflows.EFFORTS:
                found["effort"] = effort
            else:
                self.note(f"{where('effort')}: there is no effort '{_short(effort)}' here")
        return found

    def _tools(self, node: _Node, alone: bool) -> list[str] | None:
        raw = node.raw
        limits = {
            ours: raw[key]
            for ours, key in (("tools", "allowed_tools"), ("disallowedTools", "denied_tools"))
            if raw.get(key) is not None
        }
        if limits.get("tools") == []:
            return ["none"]
        found = roles.tool_list(limits)
        if found is None or found == "default":
            return None
        if dropped := roles.unsaid_tools(limits):
            self.note(f"node '{node.name}': these tools are left out: {', '.join(dropped)}")
        tools = found.split(", ")
        if alone and EDITS & set(tools):
            self.note(
                f"node '{node.name}': its lead gets no tool that edits files; its workers do the"
                " edits, in the chat's worktree"
            )
            tools = [tool for tool in tools if tool not in EDITS]
        return tools or None

    def _loop(self, node: _Node) -> dict[str, Any]:
        raw = node.raw["loop"] if isinstance(node.raw["loop"], dict) else {}
        where = f"node '{node.name}'"
        until: Any = None
        done = raw.get("until_field")
        if command := raw.get("until_bash"):
            until = {"command": str(command)}
            if VARIABLE.search(str(command)) or OUTPUT.search(str(command)):
                self.note(f"{where}: `until_bash` uses Archon's variables, unset here: edit it")
            if done:
                self.note(f"{where}: its loop ends on `until_bash` alone, not on `until_field` too")
        elif isinstance(done, str) and self._claim(node, done) and "true" in node.results:
            until = {"step": node.id, "result": node.results["true"]}
        elif isinstance(signal := raw.get("until"), str) and _word(signal) and not node.results:
            node.results = {"done": _word(signal), "more": f"not_{_word(signal)}"}
            until = {"step": node.id, "result": node.results["done"]}
        if until is None:
            until = "checks_pass"
            self.note(f"{where}: what ends its loop is not known here: the project's checks do")
        rounds = _number(raw.get("max_iterations"))
        if rounds is None or rounds > MAX_ROUNDS:
            self.note(f"{where}: its loop has at most {MAX_ROUNDS} rounds, then asks you")
        self._left_out(
            where,
            raw,
            {"prompt", "command", "until", "until_bash", "until_field", "max_iterations"}
            | {"fresh_context", "timeout"},
            "loop.",
        )
        return {
            "until": until,
            "max_rounds": min(max(1, int(rounds)), MAX_ROUNDS) if rounds else MAX_ROUNDS,
            "fresh_context": raw.get("fresh_context") is True,  # Archon's default is false
        }

    # -- the steps --------------------------------------------------------------------------

    def _branched(self, blocks: list[tuple[Guard, dict[str, Any] | None]]) -> list[dict[str, Any]]:
        """The steps with a branch before each run of them that has one condition: into it when
        that holds, else past it."""
        groups = []
        for (guard, ends), run in groupby(blocks, key=lambda block: (block[0], block[1] is None)):
            groups.append((guard, [] if ends else [step for _, step in run if step]))
        taken = {node.id for node in self.nodes.values()}
        entry = workflows.END  # where the group after goes in
        out: list[list[dict[str, Any]]] = []
        for guard, steps in reversed(groups):
            into = steps[0]["id"] if steps else workflows.END
            if guard != ALWAYS:
                base = f"if-{into}"[:60]
                branch = next(b for n in range(999) if (b := base + f"-{n}" * bool(n)) not in taken)
                taken.add(branch)
                cases = [
                    {
                        "when": [{"step": s, "result": r} for s, r in sorted(every)],
                        "go_to": into,
                    }
                    for every in sorted(guard, key=sorted)
                ]
                for case in cases:
                    if len(case["when"]) == 1:
                        case["when"] = case["when"][0]
                steps = [{"id": branch, "branch": {"cases": cases, "otherwise": entry}}, *steps]
                into = branch
            entry = into
            out.insert(0, steps)
        return sum(out, [])

    def _left_out(self, where: str, raw: dict[str, Any], used: set[str], prefix: str = "") -> None:
        if left := sorted(str(key) for key in raw if key not in used | SILENT):
            self.note(f"{where}: left out {', '.join(f'`{prefix}{key}`' for key in left)}")


def _both(one: Guard, other: Guard) -> Guard:
    """Both hold. A step gives one result, so a case that asks two of one never does."""
    cases = (a | b for a in one for b in other)
    return frozenset(case for case in cases if len({step for step, _ in case}) == len(case))


def _slug(text: str, most: int) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:most].strip("-")


def _word(text: str) -> str:
    """A result's name for a value: `BUG_FIX` as `bug_fix`; "" for one with no letter."""
    word = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")[:56]
    return word if word[:1].isalpha() else f"is_{word}" if word else ""


def _short(value: object) -> str:
    text = " ".join(str(value).split())
    return text if len(text) <= 80 else text[:79] + "…"


def _unique[T](found: list[T]) -> list[T]:
    return list(dict.fromkeys(found))


def _number(value: object) -> float | None:
    number = isinstance(value, int | float) and not isinstance(value, bool)
    return value if number and math.isfinite(value) and value > 0 else None
