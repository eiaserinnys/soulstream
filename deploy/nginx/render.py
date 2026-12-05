#!/usr/bin/env python3
"""Render the nginx snippet templates in this directory with deployment values."""

from __future__ import annotations

import argparse
import json
import posixpath
import re
import sys
from pathlib import Path


TEMPLATE_NAMES = (
    "dashboard-connection-recovery.conf",
    "external-access-link.conf",
    "external-access-link-http.conf",
)
VALUE_KEYS = ("server_name", "dashboard_dist", "upstream_name", "proxy_snippet")
PLACEHOLDER = re.compile(r"@[A-Z][A-Z0-9_]*@")


def load_values(path: Path) -> dict[str, str]:
    payload = json.loads(path.read_text(encoding="utf8"))
    if not isinstance(payload, dict):
        raise ValueError("values must be a JSON object")
    missing = [
        key for key in VALUE_KEYS
        if not isinstance(payload.get(key), str) or not payload[key]
    ]
    if missing:
        raise ValueError(f"missing values: {', '.join(missing)}")
    return {key: payload[key] for key in VALUE_KEYS}


def render(template: str, values: dict[str, str]) -> str:
    replacements = {f"@{key.upper()}@": value for key, value in values.items()}
    replacements["@PROXY_SNIPPET_NAME@"] = posixpath.basename(values["proxy_snippet"])
    rendered = PLACEHOLDER.sub(
        lambda match: replacements.get(match.group(0), match.group(0)),
        template,
    )
    leftover = sorted(set(PLACEHOLDER.findall(rendered)))
    if leftover:
        raise ValueError(f"unresolved placeholders: {', '.join(leftover)}")
    return rendered


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--values", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    templates_dir = Path(__file__).resolve().parent
    try:
        values = load_values(args.values)
        snippets = {
            name: render((templates_dir / name).read_bytes().decode("utf8"), values)
            for name in TEMPLATE_NAMES
        }
    except ValueError as error:
        print(f"render.py: {error}", file=sys.stderr)
        return 1
    args.out.mkdir(parents=True, exist_ok=True)
    for name, body in snippets.items():
        (args.out / name).write_bytes(body.encode("utf8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
