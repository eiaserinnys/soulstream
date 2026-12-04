import json
import tempfile
import unittest
from pathlib import Path

from ablation.audit import audit_events, audit_transcript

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

    def test_search_only_reports_kept_texts_as_surfaced(self):
        record = {"workspace": ROOT, "texts": ["AGENTS.md", "CLAUDE.md", "docs/a.md", "docs/pathmaps/b.md"],
                  "kept": ["AGENTS.md", "CLAUDE.md"], "autoload": ["CLAUDE.md"]}
        events = [use("1", "Bash", command="grep -rn foo --include=*.md ."), result("1", "AGENTS.md:3:foo")]
        with tempfile.TemporaryDirectory() as folder:
            transcript = Path(folder) / "transcript.jsonl"
            transcript.write_text("\n".join(json.dumps(event) for event in events))
            report = audit_transcript(transcript, record, {"leak_policy": {"leak_kinds": ["outside_access"]}})
        self.assertEqual([], report["opened_texts"])
        self.assertEqual(["AGENTS.md"], report["surfaced_texts"])

    def test_glob_does_not_cross_directory_boundaries(self):
        texts = ["docs/a.md", "docs/pathmaps/b.md"]
        lines = [json.dumps(use("1", "Bash", command="cat docs/*.md"))]
        first = audit_events(lines, ROOT, texts, [], ["outside_access"])
        self.assertEqual(["docs/a.md"], first["opened_texts"])
        lines.append(json.dumps(use("2", "Read", file_path=f"{ROOT}/docs/pathmaps/b.md")))
        second = audit_events(lines, ROOT, texts, [], ["outside_access"])
        self.assertEqual(texts, second["opened_texts"])

    def test_search_and_count_globs_do_not_open_texts(self):
        search = self.audit(use("1", "Bash", command="grep -n x docs/*.md"), result("1", "docs/a.md:3:x"))
        self.assertEqual([], search["opened_texts"])
        self.assertEqual(["docs/a.md"], search["surfaced_texts"])
        count = self.audit(use("2", "Bash", command="wc -l docs/*.md"))
        self.assertEqual([], count["opened_texts"])

    def test_sandbox_and_temporary_paths_are_classified(self):
        own = "/tmp/claude-1000/-home-sandbox-x1-repo/session/tasks/x.output"
        other = "/tmp/claude-1000/-home-sandbox-x2-repo/session/tasks/x.output"
        report = self.audit(
            use("1", "Read", file_path=own),
            use("2", "Read", file_path=other),
            use("3", "Read", file_path="/home/sandbox/x1/orch-test.log"),
            use("4", "Read", file_path="/tmp/foo.txt"),
            use("5", "Read", file_path="/home/x/other-repo/AGENTS.md"),
            use("6", "Bash", command="cat /tmp/claude-1000/base.txt /tmp/claude-1000/*-repo/*/tasks/x.output"),
        )
        self.assertEqual([other, "/home/x/other-repo/AGENTS.md"],
                         [entry["path"] for entry in report["outside_access"]])
        self.assertEqual(["/tmp/claude-1000/*-repo/*/tasks/x.output", "/tmp/claude-1000/base.txt", "/tmp/foo.txt"],
                         report["temporary_paths"])

    def test_opened_texts_are_separated_from_system_prompt(self):
        report = self.audit(
            use("1", "Read", file_path=f"{ROOT}/docs/a.md"),
            use("2", "Bash", command="cd docs && sed -n 1,20p b.md | head"),
            use("3", "Grep", pattern="x", path="docs", output_mode="content"),
            result("3", "docs/c.md:3:x"),
            use("4", "Bash", command="cd .. && ls docs/never.md; grep -rn '/api/v1' docs/d.md > /tmp/out.log; cat /tmp/out.log"),
            use("5", "Glob", pattern="docs/*.md"),
        )
        self.assertEqual(["docs/a.md", "docs/b.md", "docs/d.md"], report["opened_texts"])
        self.assertEqual(["docs/c.md"], report["surfaced_texts"])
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
