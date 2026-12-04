import json
import re

from .fixture import FixtureCase

ROOT = "/home/sandbox/x1/repo"


class SingleRunTest(FixtureCase):
    def test_run_audit_and_smoke_with_a_fake_agent(self):
        out = self.fx.root / "single"
        agent = ("--eval-ref", "HEAD", "--model", "run-model", "--agent-bin", self.fx.agent,
                 "--credentials", self.fx.credentials)
        self.fx.cli("run", "--task", "widget", "--condition", "B", "--out", out, *agent)
        attempt = out / "runs" / "widget-B-r1" / "attempt-1"
        self.assertIn("pkg/src/widget.txt", (attempt / "result.patch").read_text())
        audited = self.fx.cli("audit", "--attempt", attempt)
        self.assertIn("leaked: False", audited.stdout)
        smoke = self.fx.cli("smoke", "--task", "widget", "--out", self.fx.root / "smoke", *agent)
        self.assertNotIn("FAIL", smoke.stdout)

        (self.fx.root / "CLAUDE.md").write_text("ancestor\n")
        refused = self.fx.cli("run", "--task", "widget", "--condition", "C", "--out", self.fx.root / "no", *agent,
                              check=False)
        self.assertEqual(1, refused.returncode)
        self.assertIn("would leak", refused.stderr)


class PipelineTest(FixtureCase):
    def test_report_reaudits_without_changing_the_run(self):
        out = self.fx.root / "saved"
        attempt = out / "runs" / "widget-A-r1" / "attempt-1"
        attempt.mkdir(parents=True)
        (out / "matrix.json").write_text(json.dumps({
            "plan": [{"task": "widget", "condition": "A", "replicate": 1}], "seed": 7,
            "settings": {"eval_commit": self.fx.base, "agent_version": "fake", "model": "fake"}}))
        (out / "prereg.json").write_text((self.fx.config / "prereg.json").read_text())
        (attempt.parent / "run.json").write_text(json.dumps({
            "final": "attempt-1", "status": "ok", "leaked": False,
            "attempts": [{"folder": "attempt-1", "leaked": False}]}))
        (attempt / "build.json").write_text(json.dumps({
            "workspace": ROOT, "texts": ["docs/a.md", "docs/b.md"], "kept": ["docs/a.md", "docs/b.md"],
            "autoload": [], "domain": []}))
        (attempt / "transcript.jsonl").write_text(json.dumps({
            "type": "assistant", "message": {"content": [{"type": "tool_use", "id": "1", "name": "Read",
                                                           "input": {"file_path": f"{ROOT}/docs/a.md"}}]}}))
        audit_path = attempt / "audit.json"
        original = json.dumps({"opened_texts": ["docs/a.md", "docs/b.md"], "system_prompt_texts": [],
                               "outside_access": [], "git_history": [], "network_fetch": []})
        audit_path.write_text(original)
        dest = self.fx.root / "report"
        result = self.fx.cli("report", "--out", out, "--reaudit", "--dest", dest, check=False)
        self.assertEqual(1, result.returncode, result.stderr)
        self.assertEqual({"scorecard.json", "scorecard.md", "prune-list.txt"}, {path.name for path in dest.iterdir()})
        self.assertEqual(original, audit_path.read_text())
        self.assertEqual(["docs/b.md"], json.loads((dest / "scorecard.json").read_text())["never_opened"])

    def test_matrix_grade_report_with_blind_judge_input(self):
        out = self.fx.root / "out"
        self.fx.cli(*self.fx.matrix_args(out))
        self.fx.cli("grade", "--out", out, "--judge-model", "judge-model", "--judge-bin", self.fx.judge,
                    "--codex-auth", self.fx.credentials)
        self.fx.cli("report", "--out", out)

        calls = [json.loads(line) for line in self.fx.capture.read_text().splitlines()]
        self.assertEqual(9, len(calls))
        keys = [path.name for path in (out / "runs").iterdir()]
        sandboxes = [path.name for path in (out / "sandbox").iterdir()]
        for call in calls:
            prompt = call["prompt"]
            self.assertIn("pkg/src/widget.txt", prompt)
            self.assertNotRegex(prompt, re.compile(r"^index ", re.M))
            self.assertNotRegex(prompt, r"\b[0-9a-f]{40}\b")
            self.assertNotRegex(prompt, r"(?i)condition|replicate|NOTES\.md")
            for marker in (*keys, *sandboxes, str(out), self.fx.base[:7], self.fx.merge[:7]):
                self.assertNotIn(marker, prompt)
            self.assertEqual([], call["files"])
            self.assertIn("read-only", call["argv"])

        card = json.loads((out / "scorecard.json").read_text())
        cell = card["tasks"]["widget"]["conditions"]["B"]
        # hidden 2/2 -> 3, probes 1/2 -> 1, package -> 1, checks -> 1, judge 1 + 1 + 0.25
        self.assertEqual([8.25, 8.25, 8.25], cell["scores"])
        self.assertEqual(8.25, cell["median"])
        self.assertIn("docs/pathmaps/flow.md", cell["opened_texts"])
        self.assertIn("docs/design.md", card["never_opened"])
        self.assertEqual("fake-agent 1.0", card["versions"]["agent"])
        self.assertEqual("run-model", card["models"]["run"])
        pruned = (out / "prune-list.txt").read_text().split()
        self.assertEqual(["docs/pathmaps/flow.md", "docs/pathmaps/other.md", "pkg/README.md", "tool/README.md"], pruned)
        self.assertTrue((out / "scorecard.md").read_text().startswith("# "))
