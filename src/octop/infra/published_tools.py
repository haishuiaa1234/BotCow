"""Publish and invoke tools in a fresh Docker container."""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import secrets
import shutil
import subprocess
import zlib
from collections.abc import Callable
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any
from zipfile import BadZipFile, ZipFile

from pydantic import JsonValue

from octop.infra.db.repos._base import DbRow
from octop.infra.db.services import SharedServices
from octop.infra.errors import ErrorCode, OctopError
from octop.infra.users.identity import User
from octop.infra.users.permissions import user_has_permission
from octop.infra.utils.ulid import new_short_id

MAX_PACKAGE_BYTES = 2 * 1024 * 1024
MAX_INPUT_BYTES = 10 * 1024 * 1024
MAX_RESULT_BYTES = 8 * 1024 * 1024
RUNNER_IMAGE = "octop-tool-runner:python312"
_TOKEN_PREFIX = "oct_tool_"
_logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class VerifiedPackage:
    script: bytes
    result: JsonValue


def _parse_json(text: str) -> JsonValue:
    value: JsonValue = json.loads(text)
    json.dumps(value, allow_nan=False, ensure_ascii=False).encode("utf-8")
    return value


def _read_result(data: bytes) -> JsonValue:
    if len(data) > MAX_RESULT_BYTES:
        raise OctopError(ErrorCode.TOOL_RESULT_INVALID, "tool output exceeds the size limit")
    try:
        text = data.decode("utf-8").rstrip("\r\n")
    except UnicodeDecodeError as exc:
        raise OctopError(ErrorCode.TOOL_RESULT_INVALID, "tool output must be UTF-8") from exc
    if not text:
        return None
    try:
        return _parse_json(text)
    except (ValueError, RecursionError):
        return text


def verify_package(data: bytes) -> VerifiedPackage:
    try:
        with ZipFile(BytesIO(data)) as archive:
            files = {item.filename: item for item in archive.infolist()}
            samples = [name for name in files if re.fullmatch(r"sample(?:\.[^/\\]+)?", name)]
            expectations = [name for name in ("expected.json", "expected.txt") if name in files]
            if (
                len(files) != len(archive.infolist())
                or set(files) != {"tool.py", *samples, *expectations}
                or len(samples) > 1
                or len(expectations) > 1
            ):
                raise ValueError("unexpected package files")
            if not 0 < files["tool.py"].file_size <= 256 * 1024:
                raise ValueError("invalid tool.py size")
            if any(files[name].file_size > MAX_INPUT_BYTES for name in samples):
                raise ValueError("package file size outside limits")
            script = archive.read("tool.py")
            sample_name = samples[0] if samples else None
            sample = archive.read(sample_name) if sample_name is not None else b""
            expected: JsonValue = None
            if expectations:
                expected_name = expectations[0]
                if files[expected_name].file_size > MAX_RESULT_BYTES:
                    raise ValueError("expected result exceeds the size limit")
                text = archive.read(expected_name).decode("utf-8").rstrip("\r\n")
                expected = _parse_json(text) if expected_name == "expected.json" else text or None
    except (BadZipFile, OSError, ValueError, RuntimeError, zlib.error) as exc:
        raise OctopError(ErrorCode.TOOL_PACKAGE_INVALID, "invalid tool ZIP") from exc
    result = run_script(script, sample, sample_name)
    if expectations and json.dumps(result, sort_keys=True) != json.dumps(expected, sort_keys=True):
        raise OctopError(
            ErrorCode.TOOL_SAMPLE_MISMATCH, "sample result differs from expected output"
        )
    return VerifiedPackage(script, result)


def _input_filename(filename: str | None) -> str:
    basename = (filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    extension = Path(basename).suffix.lower()
    return (
        f"input{extension}" if re.fullmatch(r"\.[a-z0-9][a-z0-9_-]{0,31}", extension) else "input"
    )


def run_script(script: bytes, data: bytes, filename: str | None) -> JsonValue:
    docker = shutil.which("docker")
    if docker is None:
        raise OctopError(ErrorCode.TOOL_RUNNER_UNAVAILABLE, "Docker CLI is unavailable")

    container = f"octop-tool-{secrets.token_hex(12)}"
    input_name = _input_filename(filename)
    with TemporaryDirectory(prefix="octop-tool-") as directory:
        # The private parent protects the input from other host users. Only
        # the child directory is visible to the unprivileged container user.
        root = Path(directory) / "work"
        root.mkdir()
        root.chmod(0o755)
        for name, content in (("tool.py", script), (input_name, data)):
            path = root / name
            path.write_bytes(content)
            path.chmod(0o444)

        def invoke(*args: str, timeout: int = 10) -> subprocess.CompletedProcess[bytes]:
            return subprocess.run(  # noqa: S603
                [docker, *args], capture_output=True, check=False, timeout=timeout
            )

        try:
            started = invoke(
                "run",
                "--detach",
                "--pull=never",
                "--name",
                container,
                "--network=none",
                "--read-only",
                "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777",
                "--cap-drop=ALL",
                "--security-opt=no-new-privileges",
                "--user=65534:65534",
                "--memory=256m",
                "--cpus=1",
                "--pids-limit=32",
                "--log-driver=local",
                "--log-opt=max-size=16m",
                "--log-opt=max-file=1",
                "--mount",
                f"type=bind,source={root},target=/work,readonly",
                RUNNER_IMAGE,
                "python",
                "-I",
                "-B",
                "/work/tool.py",
                f"/work/{input_name}",
            )
            if started.returncode:
                _logger.warning("Could not start tool container: %r", started.stderr[:1024])
                raise OctopError(ErrorCode.TOOL_RUNNER_UNAVAILABLE, "tool container did not start")
            waited = invoke("wait", container, timeout=30)
            if waited.returncode or waited.stdout.strip() != b"0":
                raise OctopError(ErrorCode.TOOL_RUN_FAILED, "tool exited unsuccessfully")
            logs = invoke("logs", container)
            if logs.returncode:
                raise OctopError(ErrorCode.TOOL_RUN_FAILED, "tool result could not be read")
            return _read_result(logs.stdout)
        except subprocess.TimeoutExpired as exc:
            raise OctopError(ErrorCode.TOOL_RUN_FAILED, "tool execution timed out") from exc
        except OSError as exc:
            raise OctopError(ErrorCode.TOOL_RUNNER_UNAVAILABLE, "could not invoke Docker") from exc
        finally:
            try:
                invoke("rm", "--force", container)
            except (OSError, subprocess.TimeoutExpired):
                _logger.warning("Could not remove tool container %s", container)


class PublishedTools:
    def __init__(self, services: SharedServices) -> None:
        self._services = services
        self._repo = services.repos.published_tool_repo

    def _payload(self, row: DbRow, user: User, *, detail: bool = False) -> dict[str, Any]:
        tool_id = str(row["tool_id"])
        can_manage = user.is_admin or (
            row["owner_user_id"] == user.id and user_has_permission(user, "tool_publish")
        )
        return {
            "tool_id": tool_id,
            "owner_user_id": row["owner_user_id"],
            "name": row["name"],
            "description": row["description"],
            "version": row["version"],
            "enabled": bool(row["enabled"]),
            "can_manage": can_manage,
            "api_enabled": can_manage and row["token_hash"] is not None,
            "shared_user_ids": self._repo.users(tool_id) if can_manage and detail else [],
        }

    def list(self, user: User) -> list[dict[str, Any]]:
        return [
            self._payload(row, user)
            for row in self._repo.list_visible(None if user.is_admin else user.id)
        ]

    def require(
        self, tool_id: str, user: User, *, manage: bool = False, run: bool = False
    ) -> DbRow:
        row = self._repo.get(tool_id, include_script=run)
        if row is None:
            raise OctopError(ErrorCode.NOT_FOUND, "tool not found")
        owns = user.is_admin or row["owner_user_id"] == user.id
        if manage and not (owns and user_has_permission(user, "tool_publish")):
            raise OctopError(ErrorCode.FORBIDDEN, "tool management requires ownership")
        if not owns and not (row["enabled"] and user.id in self._repo.users(tool_id)):
            raise OctopError(ErrorCode.NOT_FOUND, "tool not found")
        if run and not row["enabled"]:
            raise OctopError(ErrorCode.FORBIDDEN, "tool disabled")
        return row

    def detail(self, tool_id: str, user: User) -> dict[str, Any]:
        return self._payload(self.require(tool_id, user), user, detail=True)

    def publish(self, user: User, name: str, description: str, data: bytes) -> dict[str, Any]:
        package = verify_package(data)
        tool_id = new_short_id()
        self._repo.create(tool_id, user.id, name, description, package.script)
        return self.detail(tool_id, user)

    def replace(self, tool_id: str, user: User, data: bytes) -> dict[str, Any]:
        self.require(tool_id, user, manage=True)
        package = verify_package(data)
        self._repo.replace_script(tool_id, package.script)
        return self.detail(tool_id, user)

    def update(
        self,
        tool_id: str,
        user: User,
        *,
        name: str,
        description: str,
        enabled: bool,
        user_ids: set[int],
    ) -> dict[str, Any]:
        self.require(tool_id, user, manage=True)
        available = {item.id for item in self._services.user_repo.list()}
        if not user_ids.issubset(available):
            raise OctopError(ErrorCode.NOT_FOUND, "share recipient not found")
        self._repo.update(tool_id, name, description, enabled, user_ids)
        return self.detail(tool_id, user)

    def set_api(self, tool_id: str, user: User, *, enabled: bool) -> str | None:
        self.require(tool_id, user, manage=True)
        token = _TOKEN_PREFIX + secrets.token_urlsafe(32) if enabled else None
        self._repo.set_token(tool_id, _token_hash(token) if token else None)
        return token

    def authenticate_run(
        self, tool_id: str, token: str, resolve_user: Callable[[int], User | None]
    ) -> DbRow:
        row = (
            self._repo.get(tool_id, include_script=True)
            if token.startswith(_TOKEN_PREFIX)
            else None
        )
        if (
            row is None
            or not row["enabled"]
            or not hmac.compare_digest(str(row["token_hash"] or ""), _token_hash(token))
        ):
            raise OctopError(ErrorCode.AUTH_FAILED, "invalid tool token")
        owner = resolve_user(int(row["owner_user_id"]))
        if owner is None or not user_has_permission(owner, "tool_publish"):
            raise OctopError(ErrorCode.AUTH_FAILED, "invalid tool token")
        return row


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
