from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


NGINX_DIR = Path(__file__).resolve().parents[1] / "nginx"
SNIPPETS = (
    "dashboard-connection-recovery.conf",
    "external-access-link.conf",
    "external-access-link-http.conf",
)
VALUES = {
    "server_name": "dashboard.example.invalid",
    "dashboard_dist": "/srv/example/dist",
    "upstream_name": "upstream-a",
    "proxy_snippet": "/srv/example/nginx/proxy-a.conf",
}


class NginxRenderTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.templates = self.root / "nginx"
        shutil.copytree(NGINX_DIR, self.templates)
        self.out = self.root / "out"

    def _render(self, values: dict[str, str]) -> subprocess.CompletedProcess[str]:
        values_path = self.root / "values.json"
        values_path.write_text(json.dumps(values), encoding="utf8")
        return subprocess.run(
            [
                sys.executable,
                str(self.templates / "render.py"),
                "--values",
                str(values_path),
                "--out",
                str(self.out),
            ],
            capture_output=True,
            text=True,
        )

    def test_virtual_values_render_three_snippets_for_the_virtual_host(self) -> None:
        result = self._render(VALUES)

        self.assertEqual(result.returncode, 0, result.stderr)
        rendered = {name: (self.out / name).read_text(encoding="utf8") for name in SNIPPETS}
        for name, body in rendered.items():
            with self.subTest(snippet=name):
                self.assertIsNone(re.search(r"@[A-Z][A-Z0-9_]*@", body))
        recovery = rendered["dashboard-connection-recovery.conf"]
        self.assertIn("root /srv/example/dist;", recovery)
        self.assertIn("proxy_pass http://upstream-a;", recovery)
        self.assertIn("include /srv/example/nginx/proxy-a.conf;", recovery)
        self.assertIn("dashboard.example.invalid", rendered["external-access-link.conf"])
        self.assertIn("proxy_pass http://upstream-a;", rendered["external-access-link.conf"])
        self.assertIn(
            "return 301 https://dashboard.example.invalid$request_uri;",
            rendered["external-access-link-http.conf"],
        )

    def test_missing_value_fails(self) -> None:
        values = {key: value for key, value in VALUES.items() if key != "upstream_name"}

        result = self._render(values)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("upstream_name", result.stderr)

    def test_unknown_placeholder_left_in_a_template_fails(self) -> None:
        template = self.templates / "external-access-link.conf"
        template.write_text(
            template.read_text(encoding="utf8") + "# @UNKNOWN_VALUE@\n",
            encoding="utf8",
        )

        result = self._render(VALUES)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("@UNKNOWN_VALUE@", result.stderr)


if __name__ == "__main__":
    unittest.main()
