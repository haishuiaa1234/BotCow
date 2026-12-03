"""SQL compilation and failed Docker starts must not run unintended commands."""

from pathlib import Path

import pytest

from octop.infra.mcp_toolbox.docker import ToolboxDocker
from octop.infra.mcp_toolbox.validation import compile_tool_sql


@pytest.mark.parametrize(
    "sql",
    [
        "DELETE FROM reports",
        "SELECT 1; DROP TABLE reports",
        "WITH removed AS (DELETE FROM reports RETURNING *) SELECT * FROM removed",
        "SELECT * INTO archive FROM reports",
        "SELECT 1 -- comment",
    ],
)
def test_sql_rejects_writes_and_multiple_statements(sql: str) -> None:
    with pytest.raises(ValueError):
        compile_tool_sql(sql, {}, "postgres")


def test_sql_parameters_ignore_literals_and_reuse_postgres_parameters() -> None:
    sql, parameters = compile_tool_sql(
        "SELECT ':ignored', :id::text WHERE :id = :id", {"id": {"type": "integer"}}, "postgres"
    )
    assert sql == "SELECT ':ignored', $1::text WHERE $1 = $1"
    assert parameters == ["id"]
    with pytest.raises(ValueError):
        compile_tool_sql("SELECT :id, :id", {"id": {"type": "integer"}}, "mysql")
    with pytest.raises(ValueError):
        compile_tool_sql("SELECT :missing", {}, "postgres")


def test_docker_unavailable_does_not_raise_or_execute_a_shell(tmp_path: Path) -> None:
    calls = []

    def runner(args: list[str]) -> str:
        calls.append(args)
        raise FileNotFoundError("docker is unavailable")

    docker = ToolboxDocker(runner=runner)
    status = docker.start("instance", tmp_path / "toolbox.yaml", port=51011)
    assert status.state == "unavailable"
    assert calls[0][:3] == ["docker", "run", "-d"]
    assert "127.0.0.1:51011:5000" in calls[0]
