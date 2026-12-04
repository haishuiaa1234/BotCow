"""Qualified example materials are real bundled files behind submission permissions."""

import io
import zipfile
from hashlib import sha256

import pytest

from tests.integration.test_codex_hub_api import Env
from tests.support.auth import create_user


@pytest.mark.asyncio
async def test_qualified_example_materials_download_without_platform_token(env: Env) -> None:
    client, _server, admin = env
    user = await create_user(
        client, admin, username="example-reader", permissions=["codex_hub", "codex_requirement"]
    )
    path = "/api/codex/requirement-example"
    response = await client.get(path, headers=user)
    assert response.status_code == 200, response.text
    files = response.json()
    assert len(files) == 5
    assert sum(file["image"] for file in files) == 1
    expected = {
        "requirement.pptx": "561c22d208dde29256c9b2a2da7642fde954d7d1f436ca44fe04d22115bdf35b",
        "report-template.doc": "135fd74a7080a3874473c75f4d1a2c0b7930ef6169fd69f39c351ff14bab1bc3",
        "report-output.doc": "24baf907e8c3b5a4a256c153a8fc1014c57e1dee345bd9fad4d1a2ea6c5ae1f8",
        "positive-example.tsv": "c38088d794125da73d4e39b5e2098391d197e088adb2411bd2bed634a24b18a8",
        "report-date.png": "6193232b07764a4a95a1d3f57057246f1e5d7b055a51d76bf6668422955cafe8",
    }
    for file in files:
        assert set(file) == {"fileId", "fileName", "role", "size", "image"}
        result = await client.get(f"{path}/files/{file['fileId']}", headers=user)
        assert result.status_code == 200, result.text
        assert len(result.content) == file["size"]
        assert sha256(result.content).hexdigest() == expected[file["fileId"]]
        assert result.headers["content-disposition"].startswith("attachment; filename*=UTF-8''")
        assert result.headers["cache-control"] == "no-store"
        if file["image"]:
            assert result.headers["content-type"] == "image/png"
            assert result.content.startswith(b"\x89PNG\r\n\x1a\n")
        elif file["fileId"] == "requirement.pptx":
            with zipfile.ZipFile(io.BytesIO(result.content)) as archive:
                assert "ppt/presentation.xml" in archive.namelist()
    for file_id in ["manifest.json", "config.json", "not-a-file"]:
        assert (await client.get(f"{path}/files/{file_id}", headers=user)).status_code == 404


@pytest.mark.asyncio
async def test_qualified_example_requires_both_permissions(env: Env) -> None:
    client, _server, admin = env
    path = "/api/codex/requirement-example"
    for permissions in [[], ["codex_hub"], ["codex_requirement"]]:
        user = await create_user(
            client,
            admin,
            username="reader-" + str(len(permissions)) + "-" + "-".join(permissions),
            permissions=permissions,
        )
        assert (await client.get(path, headers=user)).status_code == 403
        assert (await client.get(f"{path}/files/report-date.png", headers=user)).status_code == 403
    assert (await client.get(path)).status_code == 401
    assert (await client.get(f"{path}/files/report-date.png")).status_code == 401
