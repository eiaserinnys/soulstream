import json

from .fixture import FixtureCase


class DetachedMatrixTest(FixtureCase):
    hold = True

    def test_wait_reports_running_then_done(self):
        out = self.fx.root / "out"
        self.fx.cli(*self.fx.matrix_args(out), "--detach")
        running = self.fx.cli("wait", "--out", out, "--timeout", "1", check=False)
        self.assertEqual(3, running.returncode, running.stderr)
        self.assertIn("0/9", running.stdout)
        self.fx.release.write_text("go")
        done = self.fx.cli("wait", "--out", out, "--timeout", "90", check=False)
        self.assertEqual(0, done.returncode, done.stdout + done.stderr)
        self.assertIn("9/9", done.stdout)


class DetachedGradeTest(FixtureCase):
    hold_judge = True

    def test_wait_reports_grading_running_then_done(self):
        out = self.fx.root / "out"
        self.fx.cli(*self.fx.matrix_args(out))
        self.fx.cli("grade", "--out", out, "--judge-model", "judge-model", "--judge-bin", self.fx.judge,
                    "--codex-auth", self.fx.credentials, "--detach")
        waiting = ("wait", "--out", out, "--stage", "grade", "--timeout")
        running = self.fx.cli(*waiting, "1", check=False)
        self.assertEqual(3, running.returncode, running.stderr)
        self.assertIn("0/9", running.stdout)
        self.fx.release_judge.write_text("go")
        done = self.fx.cli(*waiting, "90", check=False)
        self.assertEqual(0, done.returncode, done.stdout + done.stderr)
        self.assertIn("9/9", done.stdout)
        grades = json.loads((out / "private" / "grades.json").read_text())
        self.assertEqual(sorted(path.name for path in (out / "runs").iterdir()), sorted(grades))
