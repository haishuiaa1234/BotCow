import pytest

from tests.integration.test_codex_hub_api import Env, _team_with_node
from tests.support.auth import create_user


@pytest.mark.asyncio
async def test_codex_wecom_configuration_stores_write_only_secret(env: Env):
    client, server, admin = env
    ctx = await _team_with_node(client, admin, shared=False)
    stranger = await create_user(
        client, admin, username="stranger", permissions=["codex_hub", "channels"]
    )
    assert server.services is not None
    await server.user_manager.set_permissions("alice", ["codex_hub", "channels"])
    path = "/api/codex/channels"
    config = {
        "name": "Test bot",
        "node_id": ctx["node_id"],
        "bot_id": "test-bot-id",
        "secret": "test-write-only-secret",
        "session_scope": "group",
        "allowed_users": ["alice"],
        "allowed_groups": ["group-1", "group-1"],
        "enabled": False,
    }
    assert (await client.post(path, json=config, headers=stranger)).status_code == 403
    invalid = {**config, "session_scope": "fixed"}
    invalid_response = await client.post(path, json=invalid, headers=ctx["alice"])
    assert invalid_response.status_code == 400
    assert config["secret"] not in invalid_response.text
    r = await client.post(path, json=config, headers=ctx["alice"])
    assert r.status_code == 201, r.text
    row = r.json()
    assert "secret" not in row
    assert row["allowed_groups"] == ["group-1"]
    channel_id = row["channel_id"]
    stored = server.services.codex_channel_repo.get(channel_id)
    assert stored is not None
    assert config["secret"] not in stored.config_json
    assert (await client.get(f"{path}/{channel_id}", headers=stranger)).status_code == 404
    config.pop("secret")
    config["name"] = "Renamed"
    r = await client.patch(f"{path}/{channel_id}", json=config, headers=ctx["alice"])
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Renamed"
    assert server.services.codex_channel_repo.get(channel_id).config_json == stored.config_json
    r = await client.delete(f"{path}/{channel_id}", headers=ctx["alice"])
    assert r.status_code == 204
    assert (await client.get(path, headers=ctx["alice"])).json() == []
