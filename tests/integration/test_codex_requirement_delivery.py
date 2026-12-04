"""Workspace projections retain delivery state and protect acceptance operations."""

import json
from typing import Any

import httpx
import pytest

from octop.infra.codex_hub.requirements import HttpRequirementPlatform
from tests.integration.test_codex_hub_api import Env, _grant, _team_with_node


@pytest.mark.asyncio
async def test_submitted_requirement_documents_and_images(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    await _grant(client, server, ctx, "carol", "documents")
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/documents/requirement"
    data = {
        "requirementNo": "REQ-DOCS",
        "revision": 1,
        "status": "Published",
        "files": [
            {"fileId": "doc1", "fileName": "report.docx", "role": "RequirementDocument", "size": 8}
        ],
        "images": [{"id": "img1", "name": "位置.png", "size": 5}],
    }
    calls: list[str] = []
    offline = False

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        assert request.headers["authorization"] == "Bearer token"
        if offline:
            return httpx.Response(503)
        if request.url.path.endswith("/files/doc1"):
            return httpx.Response(
                200,
                content=b"document",
                headers={"content-disposition": "attachment; filename*=UTF-8''report.docx"},
            )
        if request.url.path.endswith("/images/img1"):
            return httpx.Response(200, content=b"image", headers={"content-type": "image/png"})
        return httpx.Response(200, json=data)

    platform = HttpRequirementPlatform(
        "https://req.example", "token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    created = await client.post(
        path,
        headers=ctx["bob"],
        json={
            "hospital_project_id": "J400",
            "title": "Report",
            "description": "Details",
            "acceptance_criteria": "All rows",
        },
    )
    assert created.status_code == 200, created.text
    detail = await client.get(path, headers=ctx["carol"])
    assert detail.status_code == 200, detail.text
    assert detail.json()["content"] == "Details\n\n【验收条件】\nAll rows"
    assert [file["fileId"] for file in detail.json()["files"]] == ["doc1", "img1"]
    offline = True
    assert (await client.get(path, headers=ctx["carol"])).json()["files"] == detail.json()["files"]
    offline = False
    downloaded = await client.get(path + "/files/doc1", headers=ctx["carol"])
    assert downloaded.status_code == 200 and downloaded.content == b"document"
    assert downloaded.headers["cache-control"] == "no-store"
    assert "report.docx" in downloaded.headers["content-disposition"]
    image = await client.get(path + "/files/img1", headers=ctx["bob"])
    assert image.status_code == 200 and image.content == b"image"
    assert image.headers["content-type"] == "image/png"
    before = len(calls)
    assert (await client.get(path + "/files/doc1", headers=ctx["dave"])).status_code == 403
    assert len(calls) == before
    assert (await client.get(path + "/files/other-file", headers=ctx["bob"])).status_code == 404
    assert calls[-1].endswith("/requirements/REQ-DOCS")
    # Metadata from the old environment cannot be used against a new platform.
    platform.url = "https://other.example"
    before = len(calls)
    assert (await client.get(path + "/files/doc1", headers=ctx["bob"])).status_code == 502
    assert len(calls) == before
    schema = client._octop_app.openapi()  # type: ignore[attr-defined]
    route = "/api/codex/nodes/{node_id}/threads/{thread_id}/requirement/files/{file_id}"
    assert schema["paths"][route]["get"]["summary"]
    assert (
        schema["paths"][route]["get"]["responses"]["200"]["content"]["application/octet-stream"][
            "schema"
        ]["format"]
        == "binary"
    )


@pytest.mark.asyncio
async def test_submission_responsibles_are_platform_users_and_selected_id_is_forwarded(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    seen: list[dict[str, Any]] = []
    users = [
        {"id": "wecom:MengFanlan", "name": "孟凡榄", "department": "企业微信"},
        {"id": "octop:other", "name": "孟凡榄", "department": "智能工作台"},
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer token"
        if request.url.path.endswith("/users"):
            assert request.method == "GET"
            return httpx.Response(200, json={"items": users})
        seen.append(json.loads(request.content))
        return httpx.Response(201, json={"requirementNo": f"REQ-OWNER-{len(seen)}", "revision": 1})

    platform = HttpRequirementPlatform(
        "https://req.example", "token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    url = f"/api/codex/nodes/{ctx['node_id']}/requirements/responsibles"
    assert (await client.get(url, headers=ctx["carol"])).status_code == 403
    assert (await client.get(url, headers=ctx["bob"])).json() == {"items": users[:1]}
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/{{thread}}/requirement"
    body = {"hospital_project_id": "J400", "title": "报告", "description": "调整报告"}
    for thread, extra, expected in [
        ("t1", {}, "wecom:MengFanlan"),
        ("t2", {"responsible_id": "octop:other"}, "octop:other"),
    ]:
        response = await client.post(
            path.format(thread=thread), headers=ctx["bob"], json={**body, **extra}
        )
        assert response.status_code == 200, response.text
        assert seen[-1]["responsibleId"] == expected


@pytest.mark.asyncio
async def test_delivery_state_download_acceptance_and_withdraw(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    await _grant(client, server, ctx, "carol", "delivery-thread")
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/delivery-thread/requirement"
    data: dict[str, Any] = {
        "requirementNo": "REQ-DELIVERY",
        "revision": 1,
        "status": "Published",
        "scoringPassed": True,
        "assessment": {"score": {"total": 90}},
        "responsibleName": "需求负责人",
    }
    offline = False
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if offline:
            return httpx.Response(503, json={"message": "unavailable"})
        assert request.headers["authorization"] == "Bearer delivery-token"
        if request.method == "POST" and request.url.path.endswith("/workbench/requirements"):
            payload = json.loads(request.content)
            assert payload["deliveryMode"] == "publish"
            assert payload["conversationId"] == "delivery-thread"
        if request.url.path.endswith("/files/package-1"):
            return httpx.Response(
                200,
                content=b"acceptance-bytes",
                headers={"content-disposition": "attachment; filename*=UTF-8''acceptance.zip"},
            )
        if request.url.path.endswith("/acceptance"):
            payload = json.loads(request.content)
            if payload["expectedDeliveryId"] != data["delivery"]["deliveryId"]:
                return httpx.Response(
                    409, json={"code": "DELIVERY_CONFLICT", "message": "stale delivery"}
                )
            data["delivery"]["decisions"] = {
                "REQ-DELIVERY": {"decision": payload["decision"], "note": payload["note"]}
            }
            data["status"] = "AcceptancePassed" if payload["decision"] == "passed" else "Claimed"
        if request.url.path.endswith("/withdraw"):
            body = json.loads(request.content)
            assert body["expectedRevision"] == data["revision"]
            assert body["reason"]
            data["status"] = "Withdrawn"
        return httpx.Response(200, json=data)

    platform = HttpRequirementPlatform(
        "https://req.example", "delivery-token", transport=httpx.MockTransport(handler)
    )

    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    created = await client.post(
        path,
        headers=ctx["bob"],
        json={"hospital_project_id": "J400", "title": "报告调整", "description": "按样本核对"},
    )
    assert created.status_code == 200, created.text
    data.update(status="Claimed", claim={"claimedBy": "开发人员", "taskStatus": "Developing"})
    developing = (await client.get(path, headers=ctx["bob"])).json()
    assert developing["status"] == "developing" and developing["progress"] == 40
    assert developing["owner"] == "需求负责人" and developing["developer"] == "开发人员"
    data.update(
        status="ReadyForAcceptance",
        delivery={
            "deliveryId": "delivery-1",
            "run": 1,
            "workBranch": "agent/report",
            "headCommit": "a" * 40,
            "acceptance": {
                "note": "核对样本A",
                "package": {
                    "fileId": "package-1",
                    "fileName": "验收.zip",
                    "size": 16,
                    "sha256": "b" * 64,
                    "requirementNo": "REQ-DELIVERY",
                },
            },
            "decisions": {},
        },
    )
    ready = (await client.get(path, headers=ctx["carol"])).json()
    assert ready["status"] == "testing" and ready["progress"] == 90
    assert ready["delivery"]["acceptance"]["package"]["fileId"] == "package-1"
    offline = True
    assert (await client.get(path, headers=ctx["bob"])).json() == {**ready, "can_accept": True}
    offline = False
    package = await client.get(path + "/delivery/package-1", headers=ctx["carol"])
    assert package.status_code == 200 and package.content == b"acceptance-bytes"
    before = len(calls)
    assert (await client.get(path + "/delivery/package-1", headers=ctx["dave"])).status_code == 403
    assert len(calls) == before
    body = {"delivery_id": "delivery-1", "decision": "rejected", "note": "报告不符"}
    assert (
        await client.post(path + "/acceptance", json=body, headers=ctx["alice"])
    ).status_code == 403
    assert len(calls) == before
    rejected = await client.post(path + "/acceptance", json=body, headers=ctx["bob"])
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["status"] == "developing" and rejected.json()["result"] == "报告不符"
    data["delivery"].update(deliveryId="delivery-2", run=2, decisions={})
    data["status"] = "ReadyForAcceptance"
    stale = await client.post(path + "/acceptance", json=body, headers=ctx["bob"])
    assert (
        stale.status_code == 502
        and stale.json()["error"]["details"]["platform_code"] == "DELIVERY_CONFLICT"
    )
    accepted = await client.post(
        path + "/acceptance",
        headers=ctx["bob"],
        json={"delivery_id": "delivery-2", "decision": "passed", "note": "确认正确"},
    )
    assert accepted.status_code == 200 and accepted.json()["platform_status"] == "AcceptancePassed"
    data["status"] = "Completed"
    data["delivery"]["mergeCommit"] = "c" * 40
    done = (await client.get(path, headers=ctx["bob"])).json()
    assert done["status"] == "done" and done["progress"] == 100
    assert done["result"] == "确认正确"
    listed = (await client.get("/api/codex/requirements/submitted", headers=ctx["bob"])).json()
    assert listed["items"][0]["status"] == "done"
    offline = True
    assert (await client.delete(path, headers=ctx["bob"])).status_code == 502
    assert (await client.get(path, headers=ctx["bob"])).json()["number"] == "REQ-DELIVERY"
    offline = False
    before_withdraw = len(calls)
    original_key = next(
        r.headers["idempotency-key"]
        for r in calls
        if r.url.path.endswith("/workbench/requirements")
    )
    assert (await client.delete(path, headers=ctx["bob"])).status_code == 200
    assert len(calls) > before_withdraw  # Remote withdrawal is confirmed first.
    assert (await client.get(path, headers=ctx["bob"])).json() is None
    assert data["status"] == "Withdrawn"
    offline = False
    data.update(requirementNo="REQ-RESUBMITTED", status="Published", delivery=None)
    resubmitted = await client.post(
        path,
        headers=ctx["bob"],
        json={"hospital_project_id": "J400", "title": "报告调整", "description": "按样本核对"},
    )
    assert resubmitted.status_code == 200, resubmitted.text
    assert resubmitted.json()["number"] == "REQ-RESUBMITTED"
    new_key = next(
        r.headers["idempotency-key"]
        for r in reversed(calls)
        if r.url.path.endswith("/workbench/requirements")
    )
    assert original_key != new_key
    schema = client._octop_app.openapi()  # type: ignore[attr-defined]
    download_path = "/api/codex/nodes/{node_id}/threads/{thread_id}/requirement/delivery/{file_id}"
    assert (
        schema["paths"][download_path]["get"]["responses"]["200"]["content"][
            "application/octet-stream"
        ]["schema"]["format"]
        == "binary"
    )


@pytest.mark.asyncio
async def test_manual_handling_sync_permissions_and_platform_failure(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    await _grant(client, server, ctx, "carol", "manual-thread")
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/manual-thread/requirement"
    data: dict[str, Any] = {
        "requirementNo": "REQ-MANUAL",
        "revision": 1,
        "status": "ScoreRejected",
        "scoringPassed": False,
        "handlingMode": "agent",
    }
    offline = False
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if offline:
            return httpx.Response(503, json={"message": "unavailable"})
        if request.url.path.endswith("/handling"):
            assert request.method == "POST"
            mode = json.loads(request.content)["mode"]
            assert mode in {"agent", "manual"}
            assert request.headers["idempotency-key"].startswith("octop-handling-")
            data["handlingMode"] = mode
        return httpx.Response(200, json=data)

    platform = HttpRequirementPlatform(
        "https://req.example", "token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    created = await client.post(
        path,
        headers=ctx["bob"],
        json={
            "hospital_project_id": "J400",
            "title": "人工需求",
            "description": "报告调整",
        },
    )
    assert created.status_code == 200, created.text
    before = len(calls)
    for user in ("alice", "carol", "dave"):
        denied = await client.post(path + "/manual-handling", headers=ctx[user])
        assert denied.status_code == 403
    assert len(calls) == before
    offline = True
    failed = await client.post(path + "/manual-handling", headers=ctx["bob"])
    assert failed.status_code == 502
    assert (await client.get(path, headers=ctx["bob"])).json()["handling_mode"] == "agent"
    offline = False
    marked = await client.post(path + "/manual-handling", headers=ctx["bob"])
    assert marked.status_code == 200, marked.text
    assert marked.json()["handling_mode"] == "manual"
    assert marked.json()["status"] == "rejected"
    offline = True
    cached = (await client.get(path, headers=ctx["bob"])).json()
    assert cached["handling_mode"] == "manual"
    failed = await client.post(path + "/handling", headers=ctx["bob"], json={"mode": "agent"})
    assert failed.status_code == 502
    for mode in ("agent", "manual", "agent"):
        offline = False
        updated = await client.post(path + "/handling", headers=ctx["bob"], json={"mode": mode})
        assert updated.status_code == 200, updated.text
        assert updated.json()["handling_mode"] == mode
        assert data["handlingMode"] == mode
        assert (await client.get(path, headers=ctx["bob"])).json()["handling_mode"] == mode
        offline = True
        assert (await client.get(path, headers=ctx["bob"])).json()["handling_mode"] == mode
    keys = [r.headers["idempotency-key"] for r in calls if r.url.path.endswith("/handling")]
    assert len(set(keys)) == len(keys)
    assert (
        await client.post(path + "/handling", headers=ctx["bob"], json={"mode": "invalid"})
    ).status_code == 422


@pytest.mark.asyncio
async def test_score_retry_is_submitter_only_and_refreshes_failure(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, server, admin = env
    ctx = await _team_with_node(client, admin)
    path = f"/api/codex/nodes/{ctx['node_id']}/threads/retry/requirement"
    data: dict[str, Any] = {
        "requirementNo": "REQ-RETRY",
        "revision": 1,
        "status": "Scoring",
        "assessment": {"status": "FAILED", "summary": "expert unavailable"},
    }
    writes: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/score-retry"):
            writes.append(request)
            assert json.loads(request.content) == {"expectedRevision": 1}
            assert request.headers["idempotency-key"].startswith("octop-score-retry-")
            data["assessment"] = {"status": "SCORING", "summary": "queued"}
        return httpx.Response(200, json=data)

    platform = HttpRequirementPlatform(
        "https://req.example", "token", transport=httpx.MockTransport(handler)
    )
    monkeypatch.setattr("octop.api.routers.codex_hub.platform_from_config", lambda _: platform)
    created = await client.post(
        path,
        headers=ctx["alice"],
        json={
            "hospital_project_id": "J400",
            "title": "Report",
            "description": "Details",
        },
    )
    assert created.status_code == 200, created.text
    assert any(e["kind"] == "scoreFailed" for e in created.json()["events"])
    assert (await client.post(path + "/score-retry", headers=ctx["bob"])).status_code == 403
    assert writes == []
    retried = await client.post(path + "/score-retry", headers=ctx["alice"])
    assert retried.status_code == 200, retried.text
    assert retried.json()["can_accept"] is True
    assert len(writes) == 1
    assert any(e["kind"] == "scorePending" for e in retried.json()["events"])
    assert not any(e["kind"] == "scoreFailed" for e in retried.json()["events"])
    schema = client._octop_app.openapi()  # type: ignore[attr-defined]
    route = "/api/codex/nodes/{node_id}/threads/{thread_id}/requirement/score-retry"
    assert schema["paths"][route]["post"]["summary"]
