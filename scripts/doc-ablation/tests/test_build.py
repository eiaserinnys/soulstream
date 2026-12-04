import json

from .fixture import FixtureCase, git

TEXTS = {"AGENTS.md", "CLAUDE.md", "docs/pathmaps/flow.md", "docs/pathmaps/other.md",
         "docs/design.md", "docs/later.md", "pkg/README.md", "tool/README.md"}


class BuildTest(FixtureCase):
    def test_workspace_has_one_commit_and_condition_texts(self):
        expected = {
            "A": TEXTS,
            "B": {"AGENTS.md", "CLAUDE.md", "docs/pathmaps/flow.md", "pkg/README.md"},
            "C": {"AGENTS.md", "CLAUDE.md"},
        }
        for condition, kept in expected.items():
            out = self.fx.root / f"build-{condition}"
            self.fx.cli("build", "--task", "widget", "--condition", condition, "--eval-ref", "HEAD", "--out", out)
            workspace = out / "repo"
            history = git(workspace, "log", "--all", "--format=%H").split()
            self.assertEqual(1, len(history))
            self.assertFalse({self.fx.base, self.fx.merge, self.fx.head} & set(history))
            self.assertFalse((workspace / "scripts/doc-ablation").exists())
            self.assertEqual(kept, {name for name in TEXTS if (workspace / name).exists()})
            self.assertTrue((workspace / "docs/guide/concepts.md").exists())
            self.assertEqual("old\n", (workspace / "pkg/src/widget.txt").read_text())
            self.assertFalse((workspace / "pkg/src/widget_service.txt").exists())
            self.assertEqual("keeps old|old\n", (workspace / "pkg/tests/existing.test.ts").read_text())
            self.assertFalse((workspace / "pkg/tests/added.test.ts").exists())
            record = json.loads((out / "build.json").read_text())
            self.assertEqual(sorted(TEXTS), record["texts"])
            self.assertEqual(["docs/pathmaps/flow.md", "pkg/README.md"], record["domain"])
            self.assertEqual(["AGENTS.md", "CLAUDE.md"], record["autoload"])
