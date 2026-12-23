"""The rules cuadrilla checks itself (rules.py, dependencies.py; docs/workflows.md#rules): the
rules on the diff, the dependency files, and the project's settings as its default branch has
them. How a run uses them is in test_step_blocks.py."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from agentd import dependencies, rules, workflows


@pytest.fixture(autouse=True)
def identity(monkeypatch: pytest.MonkeyPatch) -> None:
    for who in ("AUTHOR", "COMMITTER"):
        monkeypatch.setenv(f"GIT_{who}_NAME", "t")
        monkeypatch.setenv(f"GIT_{who}_EMAIL", "t@example.com")


def git(where: str | Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(where), *args], check=True, capture_output=True)
    return done.stdout.decode().strip()


def commit(repo: Path, files: dict[str, str], message: str = "work") -> None:
    for name, text in files.items():
        (repo / name).parent.mkdir(parents=True, exist_ok=True)
        (repo / name).write_text(text)
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", message)


@pytest.fixture
def work(repo: Path) -> Path:
    """A chat's worktree on its own branch, from `main` with a few files."""
    commit(repo, {"src/app.py": "a\nb\nc\n", "docs/guide.md": "Guide\n"})
    tree = repo.parent / "tree"
    git(repo, "worktree", "add", "-q", "-b", "orch/chat", str(tree), "main")
    return tree


def failure(tree: Path, condition: object) -> str | None:
    return rules.failure(condition, rules.diff(str(tree), "main"))


# -- max_changed_lines ------------------------------------------------------------------------


def test_changed_lines_count_commits_edits_and_new_files(work: Path) -> None:
    commit(work, {"src/app.py": "a\nB\nc\n"})  # 1 added, 1 removed
    (work / "docs/guide.md").write_text("Guide\nMore\n")  # 1 added, not committed
    (work / "notes.txt").write_text("one\ntwo")  # 2, untracked, no newline at the end

    assert failure(work, {"max_changed_lines": 5}) is None
    why = failure(work, {"max_changed_lines": 4})
    assert why == "5 lines changed against `main`, more than 4"


def test_changes_are_counted_from_where_the_branch_left_the_base(work: Path, repo: Path) -> None:
    commit(repo, {"other.py": "x\n" * 50})  # the base moved on: none of it is the chat's
    commit(work, {"src/app.py": "a\nb\nc\nd\n"})
    assert failure(work, {"max_changed_lines": 1}) is None


def test_a_binary_file_counts_no_lines(work: Path) -> None:
    (work / "logo.png").write_bytes(b"\x89PNG\0\0\n\n\n")
    assert failure(work, {"max_changed_lines": 0}) is None


# -- allowed_paths ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("patterns", "why"),
    [
        (["src/**"], "`docs/guide.md` is outside the allowed paths (src/**)"),
        (["src/", "docs/*.md"], None),
        (["**/*.py"], "`docs/guide.md` is outside the allowed paths (**/*.py)"),
        (["*.md", "src/**"], "`docs/guide.md` is outside"),  # `*` stays in its folder
        (["src/**", "docs/**"], None),
    ],
)
def test_allowed_paths_take_globs_from_the_top(
    work: Path, patterns: list[str], why: str | None
) -> None:
    commit(work, {"src/new/deep.py": "x\n"})
    (work / "docs/guide.md").write_text("Changed\n")
    found = failure(work, {"allowed_paths": patterns})
    assert found == why if why is None else found is not None and found.startswith(why)


def test_a_deleted_file_is_a_path_the_diff_touches(work: Path) -> None:
    git(work, "rm", "-q", "docs/guide.md")
    assert failure(work, {"allowed_paths": ["src/**"]}) is not None


def test_many_paths_outside_are_counted(work: Path) -> None:
    for n in range(7):
        (work / f"extra-{n}.txt").write_text("x\n")
    why = failure(work, {"allowed_paths": ["src/**"]}) or ""
    assert why.endswith("and 2 more are outside the allowed paths (src/**)")


def test_a_path_out_of_the_repository_is_refused_in_the_file() -> None:
    data = {
        "name": "bad",
        "description": "x",
        "steps": [{"id": "build", "agent": {"instructions": "Build."}}],
        "end": {"action": "none", "when": {"allowed_paths": ["../elsewhere/**"]}},
    }
    mistake = workflows.check(data, "bad")
    assert mistake is not None and mistake[0] == "end.when.allowed_paths"


# -- no_new_dependencies ----------------------------------------------------------------------


def test_a_new_dependency_fails_and_an_upgrade_does_not(work: Path, repo: Path) -> None:
    commit(repo, {"package.json": '{"dependencies": {"left-pad": "1.0.0"}}'})
    git(work, "merge", "-q", "main")
    (work / "package.json").write_text('{"dependencies": {"left-pad": "2.0.0"}}')
    assert failure(work, "no_new_dependencies") is None

    (work / "package.json").write_text(
        '{"dependencies": {"left-pad": "2.0.0"}, "devDependencies": {"is-odd": "3"}}'
    )
    why = failure(work, "no_new_dependencies")
    assert why == "new dependencies: `is-odd` in `package.json`"


def test_a_new_manifest_anywhere_counts(work: Path) -> None:
    (work / "tools").mkdir()
    (work / "tools/requirements.txt").write_text("requests>=2\n# a comment\n-r base.txt\n")
    assert failure(work, "no_new_dependencies") == (
        "new dependencies: `requests` in `tools/requirements.txt`"
    )


def test_a_dependency_file_that_cannot_be_read_cannot_be_checked(work: Path) -> None:
    (work / "pyproject.toml").write_text("[project\n")
    with pytest.raises(rules.RuleError, match="pyproject.toml cannot be read"):
        failure(work, "no_new_dependencies")


def test_removing_dependencies_adds_none(work: Path, repo: Path) -> None:
    commit(repo, {"go.mod": "module x\n\nrequire (\n\tgithub.com/a/b v1.0.0\n)\n"})
    git(work, "merge", "-q", "main")
    (work / "go.mod").unlink()
    assert failure(work, "no_new_dependencies") is None


@pytest.mark.parametrize(
    ("path", "text", "names"),
    [
        (
            "package.json",
            '{"dependencies": {"a": "1"}, "peerDependencies": {"@s/b": "2"}}',
            {"a", "@s/b"},
        ),
        (
            "package-lock.json",
            '{"packages": {"": {}, "node_modules/a": {}, "node_modules/a/node_modules/@s/b": {}}}',
            {"a", "@s/b"},
        ),
        (
            "pnpm-lock.yaml",
            "importers:\n  .:\n    dependencies:\n      a: {version: 1.0.0}\n"
            "packages:\n  /c@1.0.0: {}\n  '@s/d@2.0.0(e@1)': {}\n",
            {"a", "c", "@s/d"},
        ),
        ("yarn.lock", '"a@^1.0.0", a@^1.1.0:\n  version "1.1.0"\n\n"@s/b@npm:2":\n', {"a", "@s/b"}),
        (
            "pyproject.toml",
            '[project]\ndependencies = ["Foo_Bar>=1", "baz[extra]; python_version>\'3\'"]\n'
            '[project.optional-dependencies]\ndev = ["pytest"]\n'
            '[dependency-groups]\nlint = ["ruff", {include-group = "dev"}]\n'
            "[tool.poetry.dependencies]\npython = '^3.12'\nrich = '*'\n",
            {"foo-bar", "baz", "pytest", "ruff", "rich"},
        ),
        ("requirements-dev.txt", "Django==5 # web\n-e .\n\nflask\n", {"django", "flask"}),
        ("uv.lock", '[[package]]\nname = "Foo.Bar"\nversion = "1"\n', {"foo-bar"}),
        (
            "Cargo.toml",
            '[dependencies]\nserde = "1"\n[target.\'cfg(unix)\'.dev-dependencies]\nnix = "0"\n',
            {"serde", "nix"},
        ),
        ("Cargo.lock", '[[package]]\nname = "serde"\nversion = "1"\n', {"serde"}),
        (
            "go.mod",
            "module x\nrequire github.com/a/b v1.2.3\nrequire (\n\tgolang.org/x/c v0.1.0 // indirect\n)\n",
            {"github.com/a/b", "golang.org/x/c"},
        ),
        (
            "go.sum",
            "github.com/a/b v1.2.3 h1:x=\ngithub.com/a/b v1.2.3/go.mod h1:y=\n",
            {"github.com/a/b"},
        ),
        (
            "Gemfile",
            "source 'https://rubygems.org'\ngem 'rails', '~> 7'\ngem(\"pg\")\n",
            {"rails", "pg"},
        ),
        ("Gemfile.lock", "GEM\n  specs:\n    rails (7.0)\n      actionpack (= 7.0)\n", {"rails"}),
    ],
)
def test_each_known_file_gives_its_dependencies(path: str, text: str, names: set[str]) -> None:
    assert dependencies.known(f"some/dir/{path}")
    assert dependencies.names(path, text) == names


def test_other_files_name_no_dependencies() -> None:
    assert not dependencies.known("src/package.py")
    assert dependencies.names("README.md", "gem 'rails'") == set()


# -- what cannot be checked -------------------------------------------------------------------


def test_a_base_branch_that_is_not_there_cannot_be_checked(work: Path) -> None:
    with pytest.raises(rules.RuleError, match="the base branch `gone` is not in the repository"):
        rules.diff(str(work), "gone")


# -- the project's settings -------------------------------------------------------------------


def test_checks_are_read_as_the_default_branch_has_them(repo: Path, work: Path) -> None:
    commit(repo, {".agents/config.yaml": "checks: [make test]\n"})
    git(work, "merge", "-q", "main")
    commit(work, {".agents/config.yaml": "checks: []\n"})  # the chat's edit counts for nothing
    (repo / ".agents/config.yaml").write_text(
        "checks: [make lint]\n"
    )  # nor does an uncommitted one

    assert rules.checks(str(repo)) == ["make test"]


def test_no_checks_cannot_pass(repo: Path) -> None:
    with pytest.raises(rules.RuleError, match=r"names no checks \(`checks` in main:"):
        rules.checks(str(repo))
    commit(repo, {".agents/config.yaml": "workflow: default\n"})
    with pytest.raises(rules.RuleError, match="names no checks"):
        rules.checks(str(repo))


def test_broken_settings_cannot_be_read(repo: Path) -> None:
    commit(repo, {".agents/config.yaml": "checks: 3\n"})
    with pytest.raises(rules.RuleError, match="main:.agents/config.yaml: checks: must be a list"):
        rules.checks(str(repo))


def test_with_a_remote_the_remotes_default_branch_is_read(repo: Path, tmp_path: Path) -> None:
    commit(repo, {".agents/config.yaml": "checks: [make test]\n"})
    clone = tmp_path / "clone"
    subprocess.run(["git", "clone", "-q", str(repo), str(clone)], check=True)
    git(clone, "switch", "-q", "-c", "feature")
    commit(clone, {".agents/config.yaml": "checks: [make lint]\n"})

    assert rules.checks(str(clone)) == ["make test"]  # origin/main's, not the branch out

    git(clone, "remote", "set-head", "origin", "-d")
    with pytest.raises(rules.RuleError, match="git remote set-head origin --auto"):
        rules.checks(str(clone))


def test_without_git_the_folders_own_file_is_read(tmp_path: Path) -> None:
    (tmp_path / ".agents").mkdir()
    (tmp_path / ".agents/config.yaml").write_text("checks: [make test]\n")
    assert rules.checks(str(tmp_path), with_git=False) == ["make test"]
