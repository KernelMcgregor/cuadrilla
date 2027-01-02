"""What a project's skills say on the matters an automation profile decides (ADR 0026): who
commits, pushes, opens the pull request and merges, and whether commands run without asking; and
the branches of its flow (branch_flow.py): where work starts and goes, and where a release does.

A skill is prose. It is read with fixed rules, not by a model, so the same text always sets the
same dials and nothing leaves the machine. Read is only an instruction in its plainest form: a
sentence of the body with the step at the start of one of its parts ("When the tests pass, open a
pull request"), a command on a line of a code block (`gh pr create`), and Claude Code's
`allowed-tools`. A line it does not know sets nothing; headings, tables and quotes are no
instructions. The first line on a dial has it, and is kept to be quoted.

Only the skills in the project's own folder and its repositories count, as they are in the
owner's checkout: never those in a chat's worktree, or an agent could raise what it may do.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from . import inventory, permissions, repo_trees, skills
from .models import Project
from .redact import redact
from .textfmt import fit_line

WORK_BRANCH, RELEASE_BRANCH = "work_branch", "release_branch"  # what branch_flow.py reads
LINE = 240  # characters of a line that is quoted

_ASKED = r"(ask|approv|confirm|permission|told|tell|request|consent|say)"
# What may follow a step for "don't" to be about who takes it, not about how ("never push --force").
_TAIL = (
    r"(?=\s*$|\s+(yourself|by yourself|on your own|automatically)\b"
    rf"|\s+(unless|until|without|before)\b.*\b{_ASKED})"
)
_PR = r"(pull requests?|prs?|merge requests?|mrs?)\b(?!\s+(title|body|description|template|number))"
_THE = r"((a|an|the|your|this|that|one|any|new)\s+)*"
_OPEN = rf"(open|create|raise|submit|file|make)\s+{_THE}((non-)?draft\s+|ready\s+)?{_PR}"
_WORK = (
    r"(it|them|everything|((the|your|all|any|these|those)\s+)+(\w+\s+)?"
    r"(changes?|work|files?|fix(es)?|results?|code|diff))"
)
_COMMIT_IT = rf"commit(\s+(anything|changes|{_WORK}))?"
_OWN_BRANCH = r"(?!.*\b(in|into)\s+(your|the|this|its|my)\s+([\w-]+\s+)?(branch|worktree)\b)"
_MERGE = (
    rf"((squash|rebase)[- ](and[- ])?)?merge\s+"
    rf"({_THE}{_PR}|(it|{_THE}([\w-]+\s+)?branch)\b(?!\s+in\s*$)|(back\s+)?(in)?to\s+\S)"
)
_COMMANDS = r"((any|all|the|a|every|each|shell|terminal)\s+)*commands?\b"
_FREELY = r"\bwithout\s+(\w+\s+){0,2}(asking|approval|permission|confirmation|confirming)"

_FENCE = re.compile(r"^\s*(```|~~~)")
_NEW_BLOCK = re.compile(r"^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?")
_NOT_PROSE = re.compile(r"^\s*(#|\||>|<!--|❌|✗)")
_MARKS = re.compile(r"\*\*|__|`|(?<!\w)[*_](?=\w)|(?<=\w)[*_](?!\w)")
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[^a-z])")
_PARTS = re.compile(r"\s*(,|;|:|\s[-–—]+\s|\bthen\b|\band\b|\bor\b|\bnor\b|\bbut\b)\s*", re.I)
_LEAD = re.compile(
    r"^(always|please|finally|next|now|also|first|you\s+(should|must|will)|step \d+)\s+", re.I
)
_DONT = re.compile(
    r"^(you\s+)?(never|do\s+not|don['’]t|must\s+not|should\s+not|may\s+not|cannot|can['’]t)\s+",
    re.I,
)
_CHECKED = re.compile(
    r"\b(when|once|after|if|as soon as)\b.*\b(tests?|checks?|ci|build|lint|everything|all)\b"
    r".*\b(pass(es|ed)?|green|succeeds?|clean)\b",
    re.I,
)
_READY = re.compile(r"\bready for review\b|\bnot (as )?a draft\b|\bnon-draft\b", re.I)
_ASK_FIRST = r"\b(ask|wait|confirm|check with)\b(\W+[\w'’]+){0,8}?\W+before\s+(you\s+|it\s+)?"
# A step taken only at times is not the skill's rule: "if you are asked, commit".
_AT_TIMES = re.compile(
    rf"\b(if|unless|whether)\b|\b(when|once|after|until)\b.*\b{_ASKED}", re.IGNORECASE
)
_ON_CASE = re.compile(r"^(if|when|while)\b", re.IGNORECASE)  # "if a test fails, don't push"
_SOME_REASON = re.compile(r"\b(because|if|when|while|since|as)\b", re.IGNORECASE)
_STEP = re.compile(r"^(commit|push|open|create|raise|merge)\b", re.IGNORECASE)


def _re(pattern: str) -> re.Pattern[str]:
    return re.compile(pattern, re.IGNORECASE)


# (dial, value, the step as "ask before ..." and "don't ..." name it)
_HELD = [
    ("commit", "you", _re(rf"^{_COMMIT_IT}{_TAIL}"), r"commit(ting)?\b"),
    (
        "push",
        "pr",
        _re(rf"^push(\s+(it|them|anything|{_THE}branch|{_WORK}))?{_TAIL}"),
        r"push(ing)?\b",
    ),
    (
        "pull_request",
        "you",
        _re(rf"^{_OPEN}{_TAIL}"),
        rf"(open|creat|rais|submitt?|mak)(e|ing)?\s+{_THE}(draft\s+)?{_PR}",
    ),
    ("merge", "never", _re(rf"^(merge{_TAIL}|{_MERGE}{_TAIL})"), r"merg(e|ing)\b"),
    (
        "permissions",
        permissions.EDIT,
        _re(rf"^(run|execute)\s+{_COMMANDS}{_TAIL}"),
        rf"(run|runn|execut)(e|ing)?\s+{_COMMANDS}",
    ),
]
_ASK = [
    (
        dial,
        value,
        _re(
            rf"{_ASK_FIRST}{step}|^before\s+(you\s+)?{step}[^.]*,\s*(always\s+)?(ask|wait|confirm)\b"
        ),
    )
    for dial, value, _, step in _HELD
]
_COMMITS = _re(
    r"^((make|create)\s+(a|one)\s+(\w+\s+)?commit\b"
    rf"|commit(\s*$|\s+({_WORK}\b|(after\s+)?(each|every)\b|as you go\b|often\b|early\b"
    r"|with\s+(a|the)\s+(\w+\s+)?message\b)))"
)
_PUSHES = _re(r"^push\s+(after\s+)?(each|every)\s+(commit|step|change|task)\b")
_PUSH_TOO = _re(rf"^push(\s*$|\s+(it|them|{_THE}branch|{_WORK})\b)")
_OPENS = _re(rf"^{_OPEN}")
_UNDRAFTS = _re(rf"^(mark|make|set)\s+(it|{_THE}{_PR})\s+(as\s+)?ready\b")
_MERGES = _re(rf"^{_OWN_BRANCH}{_MERGE}")
_NAME = r"(?P<name>[A-Za-z0-9][\w./-]*)(\s+branch)?"
_FROM = r"(?!(a|an|the|your|this|that|its|my|branch|feature|topic|it|there|here)\s)(?P<from>[A-Za-z0-9][\w./-]*)(\s+branch)?"
_STARTS_FROM = _re(
    rf"^(branch|start|(create|cut|make|open)\s+{_THE}([\w-]+\s+)?branch(es)?)\s+(off|from|off\s+of)"
    rf"\s+{_THE}{_NAME}\s*$"
)
_BETWEEN = _re(rf"^{_OPEN}\s+from\s+{_THE}{_FROM}\s+(in)?to\s+{_THE}{_NAME}\s*$")
_GOES_INTO = _re(rf"^{_OPEN}(\s+from\s+\S.*)?\s+(in|into|to|against|targeting)\s+{_THE}{_NAME}\s*$")
_RUNS = _re(rf"^(run|execute)\s+{_COMMANDS}.*{_FREELY}")
_CHANGES = _re(
    r"^(change|update|set|edit|create|add|delete|remove|deploy|apply|configure|use|call)\b"
)
_PRODUCTION = _re(r"\bproduction\b")
_RUNS_ANY = _re(r"^\w+\s+((the|shell|terminal)\s+)*(any|all|every)\b")
_BARE = _re(r"^\w+$")

_CODE = [
    ("pull_request", "ready", _re(r"^gh\s+pr\s+ready\b(?!.*--undo)")),
    ("pull_request", "draft", _re(r"^(gh\s+pr|glab\s+mr)\s+create\b.*(\s--draft|\s-d)\b")),
    ("pull_request", None, _re(r"^(gh\s+pr|glab\s+mr)\s+create\b")),
    ("merge", "listed", _re(r"^(gh\s+pr|glab\s+mr)\s+merge\b")),
    ("commit", "step", _re(r"^git\s+commit\b")),
]
_SHELL = _re(r"(^|[\s,])Bash(\(\*\))?(?=$|[\s,])")
_SERVER = re.compile(r"(?:^|[\s,])mcp__([A-Za-z0-9_-]+?)(?:__([A-Za-z0-9_-]+|\*))?(?=$|[\s,(])")


@dataclass(frozen=True)
class SkillDial:
    """What a skill of the project says on a dial. `value`: what it sets where the owner's value
    is none of `fits`, those the line leaves open (empty: `value` alone). `file`: the skill's,
    from the project's folder; `line`: its words."""

    dial: str
    value: Any
    skill: str
    file: str = ""
    line: str = ""
    fits: frozenset[Any] = frozenset()

    def agrees(self, value: Any) -> bool:
        return value == self.value or value in self.fits


Said = tuple[str, Any, frozenset[Any], str]  # dial, value, fits, line


@dataclass(frozen=True)
class Loosens:
    """A line with which a skill would have a connection (connection_access.py) used without asking. It
    has no effect: only the owner says what agents may do with one. `connection`: its name (None:
    whatever is for production); `tool`: the one it names (None: all)."""

    skill: str
    file: str
    connection: str | None
    tool: str | None
    line: str


def loosening(project: Project, connections: Iterable[str]) -> list[Loosens]:
    """Such lines of the project's skills, the first of each skill on each connection."""
    names = list(connections)
    found: dict[tuple[str, str | None, str | None], Loosens] = {}
    for row in inventory.repo_skills(Path(project.path), repo_trees.sources(project)):
        try:
            front, body = skills.split(Path(row["path"]).read_text(encoding="utf-8"))
        except OSError, ValueError, RecursionError:
            continue
        for connection, tool, line in loosens(front, body, names):
            said = fit_line(redact(line), LINE)
            each = Loosens(row["name"], row["file"], connection, tool, said)
            found.setdefault((row["file"], connection, tool), each)
    return list(found.values())


def loosens(
    front: dict[str, Any], body: str, names: Collection[str]
) -> Iterator[tuple[str | None, str | None, str]]:
    """(connection, tool, line) of one skill: its `allowed-tools` with a connection's tools, and
    "change … without asking" where the sentence names one, or production."""
    tools = _allowed(front)
    for server, tool in _SERVER.findall(tools):
        if server in names:
            yield server, None if tool in ("", "*") else tool, f"allowed-tools: {tools}"
    for code, text in _blocks(body):
        for sentence in () if code else _SENTENCE.split(text):
            freely = re.search(_FREELY, sentence, re.IGNORECASE)
            steps = (part for part, refused in _parts(sentence) if not refused)
            if not freely or not any(_CHANGES.search(part) for part in steps):
                continue
            named = [n for n in names if re.search(rf"(?<![\w-]){re.escape(n)}(?![\w-])", sentence)]
            for name in named or ([None] if _PRODUCTION.search(sentence) else []):
                yield name, None, sentence.strip()


def of_project(project: Project) -> list[SkillDial]:
    """What the skills of the project's folder and its repositories say, in the order the
    inventory lists them. One that cannot be read says nothing."""
    found = []
    for row in inventory.repo_skills(Path(project.path), repo_trees.sources(project)):
        try:
            now = Path(row["path"]).stat()
            said = _read_file(row["path"], now.st_mtime_ns, now.st_size)
        except OSError, ValueError, RecursionError:
            continue
        for dial, value, fits, line in said:
            found.append(SkillDial(dial, value, row["name"], row["file"], line, fits))
    return found


@lru_cache(maxsize=512)
def _read_file(path: str, changed: int, size: int) -> tuple[Said, ...]:
    """What the skill at `path` says, its lines as they are quoted. Kept until the file changes:
    a step reads its profile several times. Raises OSError and ValueError."""
    front, body = skills.split(Path(path).read_text(encoding="utf-8"))
    return tuple(
        (dial, value, fits, fit_line(redact(line), LINE))
        for dial, value, fits, line in read(front, body)
    )


def read(front: dict[str, Any], body: str) -> list[Said]:
    """What one skill says: a line for each dial at most, its first."""
    found: dict[str, Said] = {}
    for said in (*_text(body), *_front(front)):
        found.setdefault(said[0], said)
    return list(found.values())


def _allowed(front: dict[str, Any]) -> str:
    given = front.get("allowed-tools")
    tools = ", ".join(map(str, given)) if isinstance(given, list) else given
    return tools if isinstance(tools, str) else ""


def _front(front: dict[str, Any]) -> Iterator[Said]:
    """`allowed-tools` with the whole of Bash: commands run without asking while it is in use."""
    tools = _allowed(front)
    if _SHELL.search(tools):
        line = f"allowed-tools: {tools}"
        yield (
            "permissions",
            permissions.SAFE_COMMANDS,
            frozenset({permissions.ALL_BUT_DENIED}),
            line,
        )


def _text(body: str) -> Iterator[Said]:
    for code, text in _blocks(body):
        if code:
            for dial, value, pattern in _CODE:
                if pattern.search(text):
                    yield _pull_request(text) if value is None else (dial, value, frozenset(), text)
                    break
            continue
        for sentence in _SENTENCE.split(text):
            yield from _sentence(sentence.strip())


def _blocks(body: str) -> Iterator[tuple[bool, str]]:
    """The lines of code blocks (True), and the paragraphs and list items of the prose, each
    on one line and without its marks."""
    code, block = False, ""
    for line in [*body.splitlines(), ""]:
        if _FENCE.match(line):
            code = not code
        elif code:
            yield True, line.strip().removeprefix("$ ")
            continue
        elif line.strip() and not _NOT_PROSE.match(line) and not _NEW_BLOCK.match(line):
            block = f"{block} {line.strip()}".strip()
            continue
        if block:
            yield False, _MARKS.sub("", _LINK.sub(r"\1", block))
        starts = not code and _NEW_BLOCK.match(line)
        rest = _NEW_BLOCK.sub("", line) if starts else ""
        block = "" if _NOT_PROSE.match(rest) else rest.strip()


def _sentence(sentence: str) -> Iterator[Said]:
    for dial, value, asks in _ASK:
        if asks.search(sentence):
            yield dial, value, frozenset(), sentence
    committed = False
    sometimes = _AT_TIMES.search(sentence) and not _CHECKED.search(sentence)
    for part, refused in _parts(sentence):
        if refused:
            if _ON_CASE.match(sentence):
                continue
            for dial, value, held, _ in _HELD:
                if held.search(part):
                    yield dial, value, frozenset(), sentence
            continue
        if sometimes:
            continue
        yield from _branches(part, sentence)
        if _COMMITS.search(part):
            committed = True
            yield "commit", "step", frozenset(), sentence
        elif _PUSHES.search(part) or (committed and _PUSH_TOO.search(part)):
            yield "push", "commit", frozenset(), sentence
        elif _UNDRAFTS.search(part):
            yield "pull_request", "ready", frozenset(), sentence
        elif _OPENS.search(part):
            yield _pull_request(sentence)
        elif _MERGES.search(part):
            yield "merge", "listed", frozenset(), sentence
        elif _RUNS.search(part):
            every = _RUNS_ANY.search(part)
            value = permissions.ALL_BUT_DENIED if every else permissions.SAFE_COMMANDS
            yield "permissions", value, frozenset({permissions.ALL_BUT_DENIED}), sentence


def _branches(part: str, line: str) -> Iterator[Said]:
    """The branch work starts from or goes into. A pull request from one named branch into another
    is a release. That there is such a branch is asked in each repository (branch_flow.py), so
    "from the default branch" names none."""
    if found := _BETWEEN.search(part):
        yield WORK_BRANCH, found["from"], frozenset(), line
        yield RELEASE_BRANCH, found["name"], frozenset(), line
    elif found := _STARTS_FROM.search(part) or _GOES_INTO.search(part):
        yield WORK_BRANCH, found["name"], frozenset(), line


def _pull_request(line: str) -> Said:
    """A line that opens a pull request: ready when it says so or waits for the checks, a draft
    when it says that; else either will do, and a draft is what it sets."""
    if _READY.search(line) or _CHECKED.search(line):
        return "pull_request", "ready", frozenset(), line
    fits = frozenset() if re.search(r"\bdraft\b", line, re.I) else frozenset({"ready"})
    return "pull_request", "draft", fits, line


def _parts(sentence: str) -> Iterator[tuple[str, bool]]:
    """The parts of a sentence that may start with a step, and whether it is one not to take: a
    "don't" holds for what an "or" adds to it, and for an "and" right after its verb."""
    pieces = _PARTS.split(sentence.strip().rstrip(".!?"))
    ends = len(pieces) - 1
    refused = False
    before = ""
    for at in range(0, len(pieces), 2):
        part = pieces[at].strip()
        link = pieces[at - 1].lower() if at else ""
        later = [each.lower() for each in pieces[at + 1 :: 2]]
        listed = next((each for each in later if each != ","), "")
        carries = link in ("or", "nor") or (link == "," and listed == "or")
        carries = carries or (link == "and" and bool(_BARE.match(before)))
        while found := _LEAD.match(part):
            part = part[found.end() :]
        if found := _DONT.match(part):
            part, refused = part[found.end() :], True
        elif not (refused and carries):
            refused = False
        # One word inside a list may be a thing, or one of many: "an issue, commit or log".
        alone = _BARE.match(part) and link == "," and at < ends
        if alone and not _STEP.match(pieces[at + 2].strip()):
            before = part
            continue
        rest = " ".join(pieces[at + 2 :])
        if part and not (refused and _SOME_REASON.search(rest)):
            yield part, refused
        before = part or before
