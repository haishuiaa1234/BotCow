from __future__ import annotations

from typing import Any

import pytest

from octop.infra.codex_hub.mentions import ThreadMentions, mentioned, resolve_dots


def test_resolve_dots() -> None:
    assert resolve_dots("D:\\repo\\..\\docs\\a.md") == "d:/docs/a.md"
    assert resolve_dots("/home/me/./web/../x") == "/home/me/x"
    assert resolve_dots("C:/../../x") == "c:/x"


def test_mentioned_absolute_windows_and_url_forms() -> None:
    texts = ["Read [spec](/D:/Docs/Spec.md#L3) first", "and `C:\\notes\\todo.txt`"]
    assert mentioned("d:/docs/spec.md", texts)
    assert mentioned("C:/notes/todo.txt", texts)
    # A prefix (directory) or a longer sibling name is not a mention.
    assert not mentioned("d:/docs", texts)
    assert not mentioned("d:/docs/spec", texts)
    assert not mentioned("c:/notes/todo.txt.bak", ["c:/notes/todo.txt"])
    # Drive / filesystem roots never count.
    assert not mentioned("c:/", ["c:/"])


def test_mentioned_posix_is_case_sensitive() -> None:
    assert mentioned("/srv/app/README.md", ["see /srv/app/README.md."])
    assert not mentioned("/srv/app/readme.md", ["see /srv/app/README.md."])


def test_mentioned_relative_to_thread_cwd() -> None:
    texts = ["updated ../shared/config.yaml"]
    assert mentioned("/home/me/shared/config.yaml", texts, ["/home/me/web"])
    assert not mentioned("/home/me/shared/config.yaml", texts, [])


def test_mentioned_url_encoded_chinese_path() -> None:
    assert mentioned(
        "D:/验收GENESIS/环化 DNB.pdf",
        ["[报告](file:///D:/%E9%AA%8C%E6%94%B6GENESIS/%E7%8E%AF%E5%8C%96%20DNB.pdf)"],
    )


class _Node:
    def __init__(self, paginated: bool = False) -> None:
        self.calls: list[str] = []
        self.paginated = paginated

    async def call(self, node_id: str, method: str, params: dict[str, Any]) -> Any:
        self.calls.append(method)
        item = {"type": "fileChange", "changes": [{"path": "/data/out/report.csv"}]}
        if method == "thread/read":
            if params.get("includeTurns") and self.paginated:
                raise RuntimeError("paginated_threads is not supported yet")
            turns = [] if self.paginated else [{"items": [item]}]
            return {"thread": {"id": "t1", "cwd": "/home/me/web", "turns": turns}}
        assert method == "thread/turns/list"
        return {"data": [{"items": [item]}], "nextCursor": None}


@pytest.mark.asyncio
@pytest.mark.parametrize("paginated", [False, True])
async def test_thread_mentions_reads_thread_once(paginated: bool) -> None:
    node, index = _Node(paginated), ThreadMentions()
    assert await index.allows(node, "n1", "t1", "/data/out/report.csv")
    assert not await index.allows(node, "n1", "t1", "/data/out/secret.csv")
    expected = (
        ["thread/read"] if not paginated else ["thread/read", "thread/read", "thread/turns/list"]
    )
    assert node.calls == expected
