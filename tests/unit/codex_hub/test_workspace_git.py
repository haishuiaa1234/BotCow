"""Workspace scoping and git command building for the Codex Hub panels."""

from __future__ import annotations

from typing import Any

import pytest

from octop.infra.codex_hub.git import (
    GitRequestError,
    build_git,
    parse_branches,
    parse_log,
    parse_status,
    shape_result,
)
from octop.infra.codex_hub.ops import default_shell
from octop.infra.codex_hub.policy import NodeAccess, method_allowed
from octop.infra.codex_hub.workspace import (
    WorkspaceIndex,
    is_sensitive,
    path_within,
    readable,
    usable_root,
)


def test_path_within_posix_and_windows() -> None:
    assert path_within("/home/me/web/src/a.py", ["/home/me/web"])
    assert path_within("/home/me/web", ["/home/me/web/"])
    assert not path_within("/home/me/webapp", ["/home/me/web"])
    assert not path_within("/home/me/web/../.ssh/id_rsa", ["/home/me/web"])
    # Windows paths: separators and drive-letter case do not matter.
    assert path_within("d:/Code/Web/src", ["D:\\code\\web"])
    # Browser URLs may add a leading slash before a Windows drive letter.
    assert path_within(
        "/D:/work/code/GENESIS-Agent/docs/report.md", ["D:\\work\\code\\GENESIS-Agent"]
    )
    assert not path_within("D:\\code\\other", ["D:\\code\\web"])


def test_sensitive_and_usable_roots() -> None:
    assert is_sensitive("/home/me/.ssh/id_rsa")
    assert is_sensitive("D:\\repo\\.env.local")
    assert not is_sensitive("/home/me/web/environment.py")
    assert not readable("/home/me/web/.env", ["/home/me/web"])
    assert readable("/home/me/web/README.md", ["/home/me/web"])
    assert not usable_root("/")
    assert not usable_root("C:\\")
    assert usable_root("C:\\Users\\me")


class _FakeRelay:
    def __init__(self, info: dict[str, Any]) -> None:
        self.info = info
        self.calls: list[str] = []

    def link_info(self, node_id: str) -> dict[str, Any] | None:
        return self.info

    async def call(self, node_id: str, method: str, params: dict[str, Any]) -> Any:
        self.calls.append(method)
        if method == "thread/list":
            return {"data": [{"cwd": "/home/me/web"}, {"cwd": "/"}]}
        if method == "project/list":
            return {"data": [{"roots": ["/home/me/etl", {"path": "/srv/app"}]}]}
        raise AssertionError(method)


@pytest.mark.asyncio
async def test_workspace_index_merges_threads_and_projects() -> None:
    relay = _FakeRelay({})
    index = WorkspaceIndex()
    roots = await index.roots(relay, "n1")
    assert roots == ["/home/me/etl", "/home/me/web", "/srv/app"]
    await index.roots(relay, "n1")
    assert relay.calls == ["thread/list", "project/list"]  # cached

    configured = _FakeRelay({"workspace_roots": ["/only/here"]})
    assert await WorkspaceIndex().roots(configured, "n2") == ["/only/here"]
    assert configured.calls == []


def test_git_builds_fixed_commands() -> None:
    assert build_git("status", {})[-4:] == [
        "status",
        "--porcelain=v1",
        "-b",
        "--untracked-files=all",
    ]
    assert build_git("diff", {"path": "a.py", "staged": True})[-3:] == [
        "--cached",
        "--",
        ":(top)a.py",
    ]
    assert build_git("stage", {"paths": ["-rf", "b"]})[-3:] == ["--", ":(top)-rf", ":(top)b"]
    assert build_git("checkout", {"branch": "feature/x"})[-2:] == ["switch", "feature/x"]
    for action, args in (
        ("checkout", {"branch": "--orphan"}),
        ("checkout", {"branch": "a..b"}),
        ("commit", {"message": "  "}),
        ("stage", {"paths": []}),
        ("push", {}),
    ):
        with pytest.raises(GitRequestError):
            build_git(action, args)


def test_git_parsers() -> None:
    status = parse_status(
        "## main...origin/main [ahead 2, behind 1]\n M src/a.py\nA  b.py\nR  old.py -> new.py\n?? c.txt\n"
    )
    assert status["branch"] == "main" and status["upstream"] == "origin/main"
    assert (status["ahead"], status["behind"]) == (2, 1)
    assert [f["path"] for f in status["files"]] == ["src/a.py", "b.py", "new.py", "c.txt"]
    assert status["files"][2]["orig"] == "old.py"
    assert parse_status("## No commits yet on master\n")["branch"] == "master"
    log = parse_log("abc\x1fab\x1fme\x1f1700000000\x1ffix it\n")
    assert log == [
        {"sha": "abc", "short": "ab", "author": "me", "at": 1700000000, "subject": "fix it"}
    ]
    assert parse_branches("*\x1fmain\n \x1fdev\n") == [
        {"name": "main", "current": True},
        {"name": "dev", "current": False},
    ]
    assert shape_result("log", {"exitCode": 128, "stderr": "does not have any commits yet"}) == {
        "commits": []
    }
    with pytest.raises(GitRequestError, match="nothing to commit"):
        shape_result("commit", {"exitCode": 1, "stdout": "nothing to commit"})


def test_owner_only_methods_and_shell() -> None:
    assert method_allowed("fs/readFile", NodeAccess.VIEW)
    assert not method_allowed("fs/writeFile", NodeAccess.OPERATE)
    assert method_allowed("fs/writeFile", NodeAccess.OPERATE, is_node_owner=True)
    # Chat file attachments create an upload folder on the owner's machine only.
    assert not method_allowed("fs/createDirectory", NodeAccess.OPERATE)
    assert method_allowed("fs/createDirectory", NodeAccess.OPERATE, is_node_owner=True)
    assert not method_allowed("octop/removeDirectory", NodeAccess.OPERATE)
    assert method_allowed("octop/removeDirectory", NodeAccess.OPERATE, is_node_owner=True)
    assert not method_allowed("process/spawn", NodeAccess.OPERATE)
    assert not method_allowed("command/exec", NodeAccess.OPERATE, is_node_owner=True)
    assert default_shell("Windows AMD64")[0] == "powershell.exe"
    assert default_shell("Darwin arm64") == ["/bin/zsh", "-l"]
    assert default_shell(None) == ["/bin/bash", "-l"]
