"""Requirement draft extraction and the requirement-platform client."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from octop_harness.context_usage import estimate_tokens

from octop.config import RequirementPlatformConfig
from octop.infra.codex_hub.requirement_ai import (
    parse_batch,
    parse_block,
    parse_titles,
    suggest_all,
    suggest_field,
)
from octop.infra.codex_hub.requirement_draft import allowed_file, extract_draft, thread_files
from octop.infra.codex_hub.requirements import (
    Attachment,
    AttachmentIn,
    HttpRequirementPlatform,
    LocalRequirementPlatform,
    RequirementDraft,
    _load_attachments,
    idempotency_key,
    platform_from_config,
    with_source,
)
from octop.infra.errors import ErrorCode, OctopError


def _turns(*messages: tuple[str, str]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for role, text in messages:
        if role == "user":
            items.append({"type": "userMessage", "content": [{"type": "text", "text": text}]})
        else:
            items.append({"type": "agentMessage", "text": text})
    return [{"items": items}]


def _values(candidates: list[dict[str, str]]) -> list[str]:
    return [c["value"] for c in candidates]


def test_draft_lists_every_project_id_labeled_first() -> None:
    draft = extract_draft(
        {},
        _turns(
            ("user", "J200 和 J200 的报告都要改，医院项目号是 J147。"),
            ("assistant", "了解，J147 的化疗报告。H264 视频无关。"),
        ),
    )
    assert _values(draft["hospital_project_id"]) == ["J147", "J200", "H264"]
    assert draft["hospital_project_id"][0]["source"] == "labeled"


def test_draft_titles_and_descriptions_come_from_the_thread() -> None:
    first = "J147 化疗模块检测小结自动填充\n将 Consultation_Brief 原样填入 <%Summary%>。"
    second = "补充：该列为空或仅含空格时，隐藏检测小结标题及正文。"
    draft = extract_draft(
        {"name": "小结自动填充"},
        _turns(("user", first), ("assistant", "需求标题：J147 检测小结填充"), ("user", second)),
    )
    assert _values(draft["title"]) == [
        "J147 检测小结填充",
        "小结自动填充",
        "J147 化疗模块检测小结自动填充",
    ]
    assert _values(draft["description"]) == [f"{first}\n\n{second}", first, second]
    # Nothing about acceptance in the thread: left empty, never invented.
    assert draft["acceptance_criteria"] == []


def test_draft_skips_short_replies_and_finds_acceptance_sections() -> None:
    draft = extract_draft(
        {},
        _turns(
            ("user", "继续"),
            (
                "assistant",
                "## 验收标准\n- 正常：显示原文\n- 空值：隐藏标题\n\n## 风险\n无",
            ),
            ("user", "请修改化疗报告。验收条件：Consultation_Brief 为空时不显示小结"),
        ),
    )
    assert _values(draft["description"]) == [
        "请修改化疗报告。验收条件：Consultation_Brief 为空时不显示小结"
    ]
    assert draft["acceptance_criteria"] == [
        {"value": "Consultation_Brief 为空时不显示小结", "source": "user"},
        {"value": "- 正常：显示原文\n- 空值：隐藏标题", "source": "assistant"},
    ]


def test_idempotency_key_is_stable_for_the_same_content() -> None:
    a = RequirementDraft(hospital_project_id="J147", title="t", description="d")
    b = RequirementDraft(hospital_project_id="J147", title="t", description="d2")
    assert idempotency_key("n1", "t1", a) == idempotency_key("n1", "t1", a)
    assert idempotency_key("n1", "t1", a) != idempotency_key("n1", "t1", b)
    assert len(idempotency_key("n" * 100, "t" * 100, a)) <= 128


def test_platform_from_config_needs_a_token() -> None:
    assert RequirementPlatformConfig().url == "https://reqflow.geneseeq.com"
    assert isinstance(platform_from_config(None), LocalRequirementPlatform)
    assert isinstance(
        platform_from_config(RequirementPlatformConfig(token="")), LocalRequirementPlatform
    )
    assert isinstance(
        platform_from_config(RequirementPlatformConfig(token="rfp_x")), HttpRequirementPlatform
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("q", ["", "医院 & 门诊", "J147"])
async def test_hospitals_uses_readonly_get(q: str) -> None:
    items = [{"id": 7, "name": "示例医院", "projectId": None}] if not q else []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET" and request.content == b""
        assert request.url.path == "/api/v1/external/hospitals"
        assert dict(request.url.params) == ({"q": q} if q else {})
        assert request.headers["Authorization"] == "Bearer token"
        assert "Idempotency-Key" not in request.headers
        return httpx.Response(200, json={"items": items})

    platform = HttpRequirementPlatform(
        "https://req.example", "token", transport=httpx.MockTransport(handler)
    )
    assert (await platform.hospitals(q)).model_dump() == {"items": items}


@pytest.mark.asyncio
@pytest.mark.parametrize("status,code", [(401, "INVALID_TOKEN"), (503, "HOSPITAL_UNAVAILABLE")])
async def test_hospital_lookup_preserves_platform_errors(status: int, code: str) -> None:
    platform = HttpRequirementPlatform(
        "https://req.example",
        "token",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(status, json={"code": code, "message": "lookup failed"})
        ),
    )
    with pytest.raises(OctopError) as err:
        await platform.hospitals("")
    assert err.value.details["platform_status"] == status
    assert err.value.details["platform_code"] == code
    assert "lookup failed" in err.value.details["reason"]


@pytest.mark.asyncio
async def test_http_platform_posts_the_documented_request() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            201,
            json={
                "requirementNo": "REQ-20261117-001",
                "revision": 1,
                "scoringPassed": False,
                "assessment": {
                    "score": {"total": 72.5, "summary": "缺少关键验收材料"},
                    "improvements": ["补充阳性示例", "明确异常分支"],
                },
            },
        )

    platform = HttpRequirementPlatform(
        "https://req.example/", "rfp_secret", transport=httpx.MockTransport(handler)
    )
    draft = RequirementDraft(
        hospital_project_id="J147",
        title="标题",
        description="原文",
        acceptance_criteria="验收",
        conversation_id="01a21acf-3be4-72d1-9003-7a2eaadc02a6",
    )
    receipt = await platform.submit(draft, idempotency_key="octop-k1")

    assert (receipt.number, receipt.scoring_passed, receipt.score) == (
        "REQ-20261117-001",
        False,
        72.5,
    )
    assert receipt.score_summary == "缺少关键验收材料"
    assert receipt.score_suggestions == ("补充阳性示例", "明确异常分支")
    req = seen[0]
    assert str(req.url) == "https://req.example/api/v1/external/workbench/requirements"
    assert req.headers["Authorization"] == "Bearer rfp_secret"
    assert req.headers["Idempotency-Key"] == "octop-k1"
    assert req.headers["Content-Type"] == "application/json"
    assert json.loads(req.content) == {
        "hospitalProjectId": "J147",
        "title": "标题",
        "description": "原文",
        "acceptanceCriteria": "验收",
        "deliveryMode": "publish",
        "conversationId": "01a21acf-3be4-72d1-9003-7a2eaadc02a6",
    }


@pytest.mark.asyncio
async def test_http_platform_reports_the_platform_error() -> None:
    platform = HttpRequirementPlatform(
        "https://req.example",
        "rfp_secret",
        transport=httpx.MockTransport(
            lambda _r: httpx.Response(422, json={"message": "医院项目号不存在"})
        ),
    )
    draft = RequirementDraft(hospital_project_id="X1", title="t", description="d")
    with pytest.raises(OctopError) as err:
        await platform.submit(draft, idempotency_key="k")
    assert err.value.code == ErrorCode.CODEX_REQUIREMENT_PLATFORM_ERROR
    assert err.value.details["reason"] == "HTTP 422: 医院项目号不存在"


@pytest.mark.asyncio
async def test_http_platform_loads_the_submitters_ticket_and_updates_the_same_number() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.method == "GET":
            return httpx.Response(
                200, json={"requirementNo": "REQ-001", "revision": 3, "editable": True}
            )
        return httpx.Response(200, json={"requirementNo": "REQ-001", "scoringPassed": True})

    platform = HttpRequirementPlatform(
        "https://req.example", "secret", transport=httpx.MockTransport(handler)
    )
    current = await platform.get("REQ-001")
    draft = RequirementDraft(
        "J147", "New title", "Original ![old](/old.png)", "", conversation_id="claude-session-1"
    )
    receipt = await platform.update(
        "REQ-001", draft, revision=current["revision"], idempotency_key="edit-k1"
    )
    assert seen[0].url.path == "/api/v1/external/requirements/REQ-001"
    assert seen[0].headers["Authorization"] == "Bearer secret"
    assert seen[1].method == "PATCH"
    assert seen[1].url.path == "/api/v1/requirements/REQ-001"
    assert seen[1].headers["Idempotency-Key"] == "edit-k1"
    assert json.loads(seen[1].content) == {
        "expectedRevision": 3,
        "conversationId": "claude-session-1",
        "title": "New title",
        "description": "Original ![old](/old.png)",
        "acceptanceCriteria": "",
    }
    assert receipt.number == "REQ-001"


@pytest.mark.asyncio
async def test_http_platform_update_includes_replacement_attachments() -> None:
    seen: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"requirementNo": "REQ-001"})

    file = Attachment(name="new.docx", size=3, content="YWJj")
    image = Attachment(name="new.png", size=3, content="YWJj", ref="fig1")
    draft = RequirementDraft(
        "J147",
        "title",
        "![new]({{image:fig1}})",
        "criteria",
        attachments={
            "document": (file,),
            "reportTemplates": (file,),
            "positiveExamples": (file,),
            "images": (image,),
        },
    )
    platform = HttpRequirementPlatform(
        "https://req.example", "secret", transport=httpx.MockTransport(handler)
    )
    await platform.update("REQ-001", draft, revision=2, idempotency_key="edit-k2")
    body = seen[0]
    assert body["expectedRevision"] == 2
    assert body["document"] == {
        "format": "file",
        "encoding": "base64",
        "name": "new.docx",
        "size": 3,
        "content": "YWJj",
    }
    assert body["reportTemplates"] == body["positiveExamples"] == [file.payload()]
    assert body["images"] == [image.payload()]


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [403, 404, 409, 500])
async def test_http_platform_update_does_not_report_success_on_rejection(status: int) -> None:
    platform = HttpRequirementPlatform(
        "https://req.example",
        "secret",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(status, json={"message": "cannot edit"})
        ),
    )
    with pytest.raises(OctopError) as err:
        await platform.update(
            "REQ-001", RequirementDraft("J147", "t", "d"), revision=1, idempotency_key="edit-k"
        )
    assert err.value.code == ErrorCode.CODEX_REQUIREMENT_PLATFORM_ERROR
    assert f"HTTP {status}" in err.value.details["reason"]


@pytest.mark.asyncio
async def test_unconfigured_platform_cannot_silently_update_only_the_local_copy() -> None:
    with pytest.raises(OctopError):
        await LocalRequirementPlatform().get("REQ-001")
    with pytest.raises(OctopError):
        await LocalRequirementPlatform().update(
            "REQ-001", RequirementDraft("J147", "t", "d"), revision=1, idempotency_key="edit-k"
        )


def test_source_link_is_not_duplicated_when_updating_prefilled_text() -> None:
    url = "https://octop.example/workbench/codex?node=n&thread=t1"
    once = with_source("original", url)
    assert with_source(once, url) == once


def test_thread_files_lists_named_documents_newest_first() -> None:
    turns = [
        {
            "items": [
                {
                    "type": "userMessage",
                    "content": [
                        {
                            "type": "text",
                            "text": r"模板在 D:\work\J147\化疗报告模板.docx，"
                            "示例见 docs/阳性示例.xlsx，代码在 src/app.py，密钥在 /a/.env",
                        },
                        {"type": "localImage", "path": "C:/shots/位置.png"},
                    ],
                },
                {"type": "fileChange", "changes": [{"path": "/repo/预期报告.pdf"}]},
            ]
        }
    ]
    files = thread_files({"cwd": r"D:\work"}, turns)
    assert [f["path"] for f in files] == [
        "/repo/预期报告.pdf",
        "d:/work/docs/阳性示例.xlsx",
        "d:/work/J147/化疗报告模板.docx",
        "c:/shots/位置.png",
    ]
    assert files[2]["name"] == "化疗报告模板.docx"
    assert allowed_file(r"D:\WORK\J147\化疗报告模板.docx", files) == (
        "d:/work/J147/化疗报告模板.docx"
    )
    assert allowed_file("D:/work/other.docx", files) is None


def test_parse_titles_and_descriptions_from_plain_text() -> None:
    raw = "<think>…</think>```\n1. A\n- A\n标题：B\n“C”\nD\n```"
    assert parse_titles(raw) == ["A", "B", "C"]
    assert parse_titles("") == []
    assert parse_block('```text\n说明里有 "引号" 和\n换行\n```', 100) == '说明里有 "引号" 和\n换行'
    # Nothing verifiable in the conversation: no candidate rather than an invented one.
    assert parse_block("无。", 100) == ""


def test_parse_batch_reports_missing_sections_for_fallback() -> None:
    out, missing = parse_batch("<<<TITLE>>>\n标题\n<<<DESCRIPTION>>>\n<<<CANDIDATE>>>\n说明")

    assert out.title.values == ["标题"]
    assert out.description.values == ["说明"]
    assert missing == ("acceptance_criteria",)


class _Models:
    model_ref = "test/summary"

    """Host model stub: answers by prompt kind, records prompts and overlap."""

    def __init__(self, fail_detail: bool = False, fail_all: bool = False) -> None:
        self.prompts: list[str] = []
        self.running = 0
        self.peak = 0
        self.fail_detail = fail_detail
        self.fail_all = fail_all

    def get(self, _spec: str | None) -> _Models:
        return self

    async def ainvoke_text(
        self, prompt: str, *, system: str, timeout_s: float, max_tokens: int
    ) -> str:
        self.prompts.append(prompt)
        self.running += 1
        self.peak = max(self.peak, self.running)
        await asyncio.sleep(0.01)
        self.running -= 1
        if self.fail_all or (self.fail_detail and "详细版" in prompt):
            raise RuntimeError("upstream 500")
        if "候选需求标题" in prompt:
            return "J147 小结\nJ147 检测小结填充"
        if "验收条件（" in prompt:
            return "无" if "核心场景" in prompt else "当小结为空时，报告隐藏小结"
        return "填充小结（" + ("简要版" if "简要版" in prompt else "其他") + "）"


@pytest.mark.asyncio
async def test_each_field_runs_its_styles_in_parallel() -> None:
    turns = _turns(("user", "J147 检测小结自动填充"))
    models = _Models()
    out = await suggest_field(models, turns, "title")
    assert (out.values, out.calls) == (["J147 小结", "J147 检测小结填充"], 1)
    models = _Models()
    out = await suggest_field(models, turns, "description")
    assert out.values == ["填充小结（简要版）", "填充小结（其他）"]
    assert (out.calls, out.errors, models.peak) == (3, [], 3)
    assert all("[用户]\nJ147 检测小结自动填充" in p for p in models.prompts)
    # "无" (nothing verifiable in the conversation) is dropped; duplicates collapse.
    out = await suggest_field(_Models(), turns, "acceptance_criteria")
    assert out.values == ["当小结为空时，报告隐藏小结"]
    assert (await suggest_field(_Models(), [], "title")).calls == 0


@pytest.mark.asyncio
async def test_suggest_field_keeps_answers_when_some_calls_fail() -> None:
    turns = _turns(("user", "J147 检测小结自动填充"))
    out = await suggest_field(_Models(fail_detail=True), turns, "description")
    assert len(out.values) == 2
    assert out.errors == ["RuntimeError: upstream 500"] and not out.failed
    out = await suggest_field(_Models(fail_all=True), turns, "description")
    assert out.failed and out.values == [] and len(out.errors) == 3


class _BatchModels:
    model_ref = "test/summary"

    def __init__(self) -> None:
        self.calls = 0

    def get(self, _spec: str | None) -> _BatchModels:
        return self

    async def ainvoke_text(
        self, prompt: str, *, system: str, timeout_s: float, max_tokens: int
    ) -> str:
        self.calls += 1
        assert "<<<TITLE>>>" in prompt
        return """<<<TITLE>>>
J147 小结填充
J147 检测小结自动填充
<<<DESCRIPTION>>>
<<<CANDIDATE>>>
把小结填进报告。
<<<CANDIDATE>>>
空值时隐藏小结。
<<<ACCEPTANCE_CRITERIA>>>
<<<CANDIDATE>>>
当小结为空时，报告隐藏小结。
"""


class _FailingBatchModels(_BatchModels):
    async def ainvoke_text(
        self, prompt: str, *, system: str, timeout_s: float, max_tokens: int
    ) -> str:
        self.calls += 1
        raise RuntimeError("upstream 500")


@pytest.mark.asyncio
async def test_suggest_all_uses_one_model_call_for_all_fields() -> None:
    models = _BatchModels()
    out = await suggest_all(models, _turns(("user", "J147 检测小结自动填充")))

    assert models.calls == 1
    assert out.title.values == ["J147 小结填充", "J147 检测小结自动填充"]
    assert out.description.values == ["把小结填进报告。", "空值时隐藏小结。"]
    assert out.acceptance_criteria.values == ["当小结为空时，报告隐藏小结。"]
    assert out.missing == ()


@pytest.mark.asyncio
@pytest.mark.parametrize("retry_times_out", [False, True])
async def test_batch_timeout_retries_once_with_a_smaller_request(retry_times_out: bool) -> None:
    requests: list[tuple[int, int, float]] = []
    specs: list[str | None] = []

    class SlowModel(_BatchModels):
        chat_model = SimpleNamespace(profile={"context_window": 64000})

        def get(self, spec: str | None) -> _BatchModels:
            specs.append(spec)
            return self

        async def ainvoke_text(
            self, prompt: str, *, system: str, timeout_s: float, max_tokens: int
        ) -> str:
            requests.append((len(prompt), max_tokens, timeout_s))
            assert "J147" in prompt and "最新验收条件" in prompt
            if len(requests) == 1 or retry_times_out:
                raise TimeoutError
            return await super().ainvoke_text(
                prompt, system=system, timeout_s=timeout_s, max_tokens=max_tokens
            )

    turns = _turns(("user", "J147 " + "报告内容" * 10000), ("user", "最新验收条件"))
    result = await suggest_all(SlowModel(), turns, "test/summary")
    assert specs == ["test/summary"]
    first, retry = requests
    assert retry[0] < first[0] and retry[1] < first[1]
    assert first[2] + retry[2] <= 90
    assert result.missing == ()
    for field in (result.title, result.description, result.acceptance_criteria):
        assert field.calls == 2
        assert field.model_ref == "test/summary"
        assert field.failed == retry_times_out
        assert bool(field.values) != retry_times_out


@pytest.mark.asyncio
async def test_suggest_all_does_not_retry_when_batch_model_fails() -> None:
    models = _FailingBatchModels()
    out = await suggest_all(models, _turns(("user", "J147 检测小结自动填充")))

    assert models.calls == 1
    assert out.missing == ()
    assert out.title.errors == ["RuntimeError: upstream 500"]


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [True, False])
@pytest.mark.parametrize("window", [None, 4096, 64_000])
async def test_long_requirement_summary_fits_host_window(batch: bool, window: int | None) -> None:
    requests: list[str] = []
    overstated_window = window == 64_000

    class Model(_BatchModels):
        chat_model = SimpleNamespace(
            profile={
                "context_window": window,
                "max_input_tokens": 32_000 if overstated_window else 2500,
                "max_output_tokens": 1024,
            }
            if window
            else None
        )

        async def ainvoke_text(
            self, prompt: str, *, system: str, timeout_s: float, max_tokens: int
        ) -> str:
            requests.append(prompt)
            assert "J147" in prompt and "最新验收条件" in prompt
            assert max_tokens == (1024 if window else 4096 // 3)
            if overstated_window and len(requests) == 1:
                raise RuntimeError(
                    """Error code: 502 - {'error': '{"error":{"code":400,"message":"request (4103 tokens) exceeds the available context size (4096 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":4103,"n_ctx":4096}}'}"""
                )
            cost = (
                len((system + prompt).encode())
                if overstated_window
                else estimate_tokens(system + prompt)
            )
            assert cost + max_tokens + 64 <= 4096
            if window == 4096:
                assert cost + 64 <= 2500
            if batch:
                return await super().ainvoke_text(
                    prompt, system=system, timeout_s=timeout_s, max_tokens=max_tokens
                )
            return "J147 小结填充"

    turns = _turns(("user", "J147 " + "报告含有不同项目🧪" * 10_000), ("user", "最新验收条件"))
    model = Model()
    result = (
        (await suggest_all(model, turns)).title
        if batch
        else await suggest_field(model, turns, "title")
    )
    assert result.values and not result.errors
    assert len(requests) == (2 if overstated_window else 1)
    if overstated_window:
        assert len(requests[1]) < len(requests[0])


def test_payload_carries_attachments_in_platform_shape() -> None:
    doc = Attachment(name="需求.docx", size=3, content="YWJj")
    draft = RequirementDraft(
        hospital_project_id="J147",
        title="t",
        description="d",
        attachments={"document": (doc,), "reportTemplates": (), "positiveExamples": (doc,)},
    )
    body = draft.payload()
    assert body["document"] == {
        "format": "file",
        "encoding": "base64",
        "name": "需求.docx",
        "size": 3,
        "content": "YWJj",
    }
    assert "reportTemplates" not in body
    assert body["positiveExamples"] == [{"name": "需求.docx", "size": 3, "content": "YWJj"}]


@pytest.mark.asyncio
async def test_screenshots_keep_their_ref_and_must_be_images() -> None:
    shot = AttachmentIn(name="位置.png", content="YWJj", ref="fig1")
    loaded = await _load_attachments(None, "n", "t", {"images": [shot]})
    draft = RequirementDraft(
        hospital_project_id="J147", title="t", description="d", attachments=loaded
    )
    assert draft.payload()["images"] == [
        {"ref": "fig1", "name": "位置.png", "size": 3, "content": "YWJj"}
    ]
    for bad in (
        [shot, shot],  # duplicate ref
        [AttachmentIn(name="位置.png", content="YWJj")],  # no ref
        [AttachmentIn(name="说明.docx", content="YWJj", ref="fig2")],
    ):
        with pytest.raises(OctopError) as err:
            await _load_attachments(None, "n", "t", {"images": bad})
        assert err.value.code == ErrorCode.CODEX_REQUIREMENT_ATTACHMENT_INVALID


def test_with_source_appends_a_link_and_rejects_other_schemes() -> None:
    assert with_source("d", "") == "d"
    assert with_source("d", "https://x.example/a?b=1") == (
        "d\n\n需求原文：[查看 Codex 会话](https://x.example/a?b=1)"
    )
    with pytest.raises(OctopError):
        with_source("d", "javascript:alert(1)")


def test_priority_model_ref_prefers_gpt_model(monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    from octop.infra.agents.providers.store import AutoRouteCandidate
    from octop.infra.codex_hub import requirements as req_mod

    class FakeProviderStore:
        def __init__(self, provider_repo: object) -> None:
            self.provider_repo = provider_repo

        def is_model_ref_usable(self, ref: str) -> bool:
            return ref in {"anthropic/claude-sonnet-4", "openai/gpt-5.4"}

        def list_auto_route_candidates(self, *, needs_multimodal: bool) -> list[AutoRouteCandidate]:
            assert not needs_multimodal
            return [
                AutoRouteCandidate(ref="anthropic/claude-sonnet-4", max_input_tokens=200_000),
                AutoRouteCandidate(ref="openai/gpt-5.4", max_input_tokens=128_000),
            ]

    monkeypatch.setattr(req_mod, "ProviderStore", FakeProviderStore)
    service = req_mod.RequirementService.__new__(req_mod.RequirementService)
    service._services = SimpleNamespace(
        settings_repo=SimpleNamespace(get_active_model=lambda: ("anthropic", "claude-sonnet-4")),
        provider_repo=object(),
    )
    assert service._priority_model_ref() == "openai/gpt-5.4"
