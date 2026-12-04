import json
import unittest

from ablation.audit import audit_events

TEXTS = ["AGENTS.md", "CLAUDE.md", "docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md", "docs/never.md"]
ROOT = "/home/sandbox/x1/repo"


def use(ident, name, **data):
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": ident, "name": name, "input": data}]}}


def result(ident, text):
    return {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": ident, "content": text}]}}


class AuditTest(unittest.TestCase):
    def audit(self, *events):
        init = {"type": "system", "subtype": "init", "cwd": ROOT, "mcp_servers": []}
        lines = [json.dumps(event) for event in (init, *events, {"type": "result", "subtype": "success", "is_error": False})]
        return audit_events(lines, ROOT, TEXTS, autoload=["CLAUDE.md"], leak_kinds=["outside_access", "network_fetch"])

    def test_opened_texts_are_separated_from_system_prompt(self):
        report = self.audit(
            use("1", "Read", file_path=f"{ROOT}/docs/a.md"),
            use("2", "Bash", command="cd docs && sed -n 1,20p b.md | head"),
            use("3", "Grep", pattern="x", path="docs", output_mode="content"),
            result("3", "docs/c.md:3:x"),
            use("4", "Bash", command="cd .. && ls docs/never.md; grep -rn '/api/v1' docs/d.md > /tmp/out.log; cat /tmp/out.log"),
            use("5", "Glob", pattern="docs/*.md"),
        )
        self.assertEqual(["docs/a.md", "docs/b.md", "docs/c.md", "docs/d.md"], report["opened_texts"])
        self.assertEqual(["CLAUDE.md"], report["system_prompt_texts"])
        self.assertEqual([], report["outside_access"])
        self.assertFalse(report["leaked"])

    def test_shell_folder_carries_over_between_calls_but_not_out_of_subshells(self):
        report = self.audit(
            use("1", "Bash", command="cd docs && ls"),
            use("2", "Bash", command="cat ../AGENTS.md"),
            use("3", "Bash", command="(cd generated && ls) && cat a.md"),
        )
        self.assertEqual(["AGENTS.md", "docs/a.md"], report["opened_texts"])
        self.assertEqual([], report["outside_access"])

    def test_outside_paths_history_and_network_are_reported(self):
        report = self.audit(
            use("1", "Read", file_path="/home/sandbox/other/repo/docs/a.md"),
            use("2", "Bash", command="cat ../../x2/repo/AGENTS.md"),
            use("3", "Bash", command="git log --oneline -5 && git show HEAD~1"),
            use("4", "Bash", command="curl -s https://example.invalid/source.ts; curl http://127.0.0.1:3000/health"),
            use("5", "WebFetch", url="https://example.invalid/pr"),
        )
        self.assertEqual(["/home/sandbox/other/repo/docs/a.md", "/home/sandbox/x2/repo/AGENTS.md"],
                         [item["path"] for item in report["outside_access"]])
        self.assertEqual(2, len(report["git_history"]))
        self.assertEqual(2, len(report["network_fetch"]))
        self.assertEqual([], report["opened_texts"])
        self.assertTrue(report["leaked"])
