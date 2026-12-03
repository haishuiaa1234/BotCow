"""Validation helpers for safe, parameterized read-only SQL tools."""

from __future__ import annotations

import re

_PARAMETER = re.compile(r"(?<!:):([A-Za-z_][A-Za-z0-9_]*)")
_WRITE_KEYWORDS = re.compile(
    r"\b(INSERT|UPDATE|DELETE|MERGE|UPSERT|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|CALL|EXEC|DO|INTO|LOCK)\b",
    re.IGNORECASE,
)
_COMMENT = re.compile(r"(--|/\*|\*/)")


def _without_quoted_text(sql: str) -> str:
    """Replace quoted literals with spaces before checking SQL tokens."""
    chars: list[str] = []
    quote: str | None = None
    index = 0
    while index < len(sql):
        char = sql[index]
        if quote is None and char in ("'", '"', "`"):
            quote = char
            chars.append(" ")
        elif quote is not None:
            if char == quote:
                if index + 1 < len(sql) and sql[index + 1] == quote:
                    chars.extend((" ", " "))
                    index += 1
                else:
                    quote = None
                    chars.append(" ")
            else:
                chars.append(" ")
        else:
            chars.append(char)
        index += 1
    if quote is not None:
        raise ValueError("unterminated quoted SQL literal")
    return "".join(chars)


def extract_named_parameters(sql: str) -> set[str]:
    """Return ``:name`` parameters outside quoted literals."""
    return {match.group(1) for match in _PARAMETER.finditer(_without_quoted_text(sql))}


def validate_select_sql(sql: str, parameters: dict[str, object]) -> None:
    """Validate a single parameterized read-only SELECT statement."""
    candidate = sql.strip()
    if not candidate:
        raise ValueError("SQL must not be empty")
    if _COMMENT.search(candidate) or "#" in candidate:
        raise ValueError("SQL comments are not allowed")
    if ";" in candidate:
        raise ValueError("multiple SQL statements are not allowed")
    if "\\" in candidate or re.search(r"\$(?:[A-Za-z_]\w*)?\$", candidate):
        raise ValueError("ambiguous quoted SQL is not allowed")

    normalized = _without_quoted_text(candidate)
    first_keyword = re.match(r"\s*([A-Za-z]+)", normalized)
    if first_keyword is None or first_keyword.group(1).upper() not in {"SELECT", "WITH"}:
        raise ValueError("only SELECT statements are allowed")
    if _WRITE_KEYWORDS.search(normalized):
        raise ValueError("write and DDL SQL statements are not allowed")

    expected = extract_named_parameters(candidate)
    supplied = set(parameters)
    undeclared = expected - supplied
    unused = supplied - expected
    if undeclared:
        names = ", ".join(sorted(undeclared))
        raise ValueError(f"undeclared SQL parameters: {names}")
    if unused:
        names = ", ".join(sorted(unused))
        raise ValueError(f"unused SQL parameters: {names}")


def compile_tool_sql(
    sql: str, parameters: dict[str, object], database_type: str
) -> tuple[str, list[str]]:
    validate_select_sql(sql, parameters)
    normalized = _without_quoted_text(sql)
    if re.search(r"\$\d+|\?|@[A-Za-z_]", normalized):
        raise ValueError("native positional parameters are not allowed")
    names: list[str] = []
    chunks: list[str] = []
    cursor = 0
    for match in _PARAMETER.finditer(normalized):
        name = match.group(1)
        if name in names and database_type != "postgres":
            raise ValueError("repeated parameters are supported only for PostgreSQL")
        if name not in names:
            names.append(name)
        chunks.extend(
            (
                sql[cursor : match.start()],
                f"${names.index(name) + 1}" if database_type == "postgres" else "?",
            )
        )
        cursor = match.end()
    return "".join([*chunks, sql[cursor:]]), names
