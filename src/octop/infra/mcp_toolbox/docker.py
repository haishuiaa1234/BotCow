"""Best-effort Docker lifecycle adapter for MCP Toolbox containers."""

from __future__ import annotations

import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class ContainerStatus:
    state: str
    error: str = ""


CommandRunner = Callable[[list[str]], str]


def _default_runner(command: list[str]) -> str:
    result = subprocess.run(command, check=True, capture_output=True, text=True, timeout=20)
    return result.stdout.strip()


class ToolboxDocker:
    def __init__(
        self,
        *,
        runner: CommandRunner | None = None,
        image: str = "us-central1-docker.pkg.dev/database-toolbox/toolbox/toolbox:1.18.0",
        network: str = "bridge",
        memory: str = "512m",
        cpus: str = "1.0",
    ) -> None:
        self._runner = runner or _default_runner
        self._image = image
        self._network = network
        self._memory = memory
        self._cpus = cpus

    @staticmethod
    def container_name(instance_id: str) -> str:
        safe_id = "".join(char if char.isalnum() or char in "-_" else "-" for char in instance_id)
        return f"toolbox-{safe_id}"

    def start(self, instance_id: str, config_path: Path, *, port: int = 51000) -> ContainerStatus:
        name = self.container_name(instance_id)
        command = [
            "docker",
            "run",
            "-d",
            "--name",
            name,
            "--network",
            self._network,
            "--memory",
            self._memory,
            "--cpus",
            self._cpus,
            "--restart",
            "on-failure:3",
            "-p",
            f"127.0.0.1:{port}:5000",
            "-v",
            f"{config_path.resolve()}:/config/toolbox.yaml:ro",
            self._image,
            "--config",
            "/config/toolbox.yaml",
            "--address",
            "0.0.0.0",
            "--allowed-hosts",
            f"127.0.0.1:{port}",
        ]
        try:
            self._runner(command)
        except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
            return ContainerStatus("unavailable", str(exc))
        return ContainerStatus("running")

    def stop(self, instance_id: str) -> ContainerStatus:
        try:
            self._runner(["docker", "rm", "-f", self.container_name(instance_id)])
        except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
            return ContainerStatus("unavailable", str(exc))
        return ContainerStatus("stopped")

    def health(self, instance_id: str) -> ContainerStatus:
        try:
            state = self._runner(
                [
                    "docker",
                    "inspect",
                    "--format={{.State.Status}}",
                    self.container_name(instance_id),
                ]
            ).strip()
        except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
            return ContainerStatus("unavailable", str(exc))
        return ContainerStatus(state or "unavailable")


__all__ = ["ContainerStatus", "ToolboxDocker"]
