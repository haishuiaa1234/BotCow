"""octop codex — connect this machine's Codex CLI to a Codex Hub team."""

from __future__ import annotations

import asyncio
import logging

import click


@click.group()
def codex() -> None:
    """Share this machine's local Codex with a workspace Codex Mirror team."""


@codex.command("connect")
@click.option(
    "--server",
    "server_url",
    required=True,
    envvar="OCTOP_CODEX_SERVER",
    help="workspace server URL, e.g. https://workspace.example.com",
)
@click.option(
    "--token",
    required=True,
    envvar="OCTOP_CODEX_TOKEN",
    help="Connector token shown when the machine was registered (cxn_…).",
)
@click.option("--codex-bin", default=None, help="Path to the codex executable (default: PATH).")
@click.option(
    "--workspace-root",
    "workspace_roots",
    multiple=True,
    type=click.Path(file_okay=False),
    help="Only allow web sessions under this directory (repeatable).",
)
@click.option("-v", "--verbose", is_flag=True, help="Log app-server stderr and frames.")
def connect(
    server_url: str,
    token: str,
    codex_bin: str | None,
    workspace_roots: tuple[str, ...],
    verbose: bool,
) -> None:
    """Run `codex app-server` locally and relay it to the workspace server.

    Sessions use this machine's own ~/.codex, so threads started online show up
    in `codex resume` locally and vice versa. Press Ctrl+C to stop.
    """
    from octop.infra.codex_hub.connector import CodexConnector  # noqa: PLC0415

    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    try:
        connector = CodexConnector(
            server_url=server_url,
            token=token,
            codex_bin=codex_bin,
            workspace_roots=workspace_roots,
        )
    except FileNotFoundError as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Connecting local Codex to {connector.ws_url} …")
    try:
        asyncio.run(connector.run_forever())
    except PermissionError as exc:
        raise click.ClickException(str(exc)) from exc
    except KeyboardInterrupt:
        click.echo("Stopped.")
