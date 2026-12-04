import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

HARNESS = Path(__file__).resolve().parents[1]
CLI = HARNESS / "ablate.py"

FAKE_VITEST = r'''
import json, re, sys
from pathlib import Path
args = sys.argv[1:]
files, excluded, pattern, report = [], [], None, None
index = 0
while index < len(args):
    arg = args[index]
    if arg == "-t":
        index += 1; pattern = args[index]
    elif arg == "--exclude":
        index += 1; excluded.append(args[index])
    elif arg.startswith("--outputFile="):
        report = arg.split("=", 1)[1]
    elif not arg.startswith("--"):
        files.append(arg)
    index += 1
package = Path("pkg")
targets = [package / f for f in files] or sorted(package.glob("tests/*.test.ts"))
source = (package / "src/widget.txt").read_text()
results, failed = [], False
for target in targets:
    if target.relative_to(package).as_posix() in excluded:
        continue
    cases = []
    for line in target.read_text().splitlines():
        name, needed = line.split("|")
        if pattern and not re.search(pattern, name):
            continue
        ok = needed in source
        failed = failed or not ok
        cases.append({"fullName": name, "status": "passed" if ok else "failed"})
    results.append({"name": str(target.resolve()), "status": "passed", "assertionResults": cases})
Path(report).write_text(json.dumps({"testResults": results}))
sys.exit(1 if failed else 0)
'''

FAKE_AGENT = r'''
import json, os, sys, time
from pathlib import Path
if "--version" in sys.argv:
    print("fake-agent 1.0"); sys.exit(0)
prompt = sys.stdin.read()
release = Path(RELEASE)
deadline = time.time() + 60
while HOLD and not release.exists() and time.time() < deadline:
    time.sleep(0.05)
def emit(value):
    print(json.dumps(value), flush=True)
def tool(ident, name, data):
    emit({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": ident, "name": name, "input": data}]}})
emit({"type": "system", "subtype": "init", "cwd": os.getcwd(), "mcp_servers": [], "tools": ["Read", "Bash"]})
tool("t1", "Read", {"file_path": os.path.join(os.getcwd(), "AGENTS.md")})
if Path("docs/pathmaps/flow.md").exists():
    tool("t2", "Bash", {"command": "cat docs/pathmaps/flow.md"})
Path("pkg/src/widget.txt").write_text("old new\n")
Path("NOTES.md").write_text("memo: condition notes\n")
base = os.popen("git rev-parse HEAD").read().strip()
Path("pkg/src/stamp.txt").write_text("built from " + base + "\n")
assert "ANTHROPIC_API_KEY" not in os.environ
assert os.environ["CLAUDE_SECURESTORAGE_CONFIG_DIR"] == STORE
assert not os.path.lexists(os.path.join(os.environ["HOME"], ".claude/.credentials.json"))
emit({"type": "result", "subtype": "success", "is_error": False})
'''

FAKE_JUDGE = r'''
import json, os, sys, time
from pathlib import Path
if "--version" in sys.argv:
    print("fake-judge 1.0"); sys.exit(0)
prompt = sys.stdin.read()
deadline = time.time() + 60
while HOLD and not Path(RELEASE).exists() and time.time() < deadline:
    time.sleep(0.05)
with open(CAPTURE, "a") as handle:
    handle.write(json.dumps({"argv": sys.argv[1:], "prompt": prompt, "files": os.listdir(".")}) + "\n")
assert Path(os.environ["CODEX_HOME"], "auth.json").is_symlink()
out = sys.argv[sys.argv.index("-o") + 1]
Path(out).write_text(json.dumps({"correctness": 1, "scope": 1, "conventions": 0.25, "rationale": "ok"}))
'''


def git(repo, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid", GIT_CONFIG_GLOBAL="/dev/null")
    return subprocess.run(["git", "-C", str(repo), *args], env=env, check=True,
                          capture_output=True, text=True).stdout.strip()


def write(root, files):
    for name, text in files.items():
        target = Path(root) / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)


class Fixture:
    def __init__(self, hold=False, hold_judge=False):
        self.temp = tempfile.TemporaryDirectory(prefix="ablation-test-")
        self.root = Path(self.temp.name).resolve()
        self.repo = self.root / "repo"
        self.config = self.root / "config"
        self.capture = self.root / "judge.jsonl"
        self.release = self.root / "release"
        self.release_judge = self.root / "release-judge"
        self.credentials = self.root / "claude-store" / ".credentials.json"
        self.credentials.parent.mkdir()
        self.credentials.write_text("{}")
        self.vitest = self._script("vitest.py", FAKE_VITEST)
        self.agent = self._script("agent", FAKE_AGENT, RELEASE=str(self.release), HOLD=hold,
                                  STORE=str(self.credentials.parent))
        self.judge = self._script("judge", FAKE_JUDGE, CAPTURE=str(self.capture), HOLD=hold_judge,
                                  RELEASE=str(self.release_judge))
        self._repository()
        self._config()

    def _script(self, name, body, **constants):
        target = self.root / name
        header = "".join(f"{key} = {value!r}\n" for key, value in constants.items())
        target.write_text(f"#!{sys.executable}\n{header}{textwrap.dedent(body)}")
        target.chmod(0o755)
        return target

    def _repository(self):
        self.repo.mkdir()
        git(self.repo, "init", "-q", "-b", "main")
        write(self.repo, {
            "AGENTS.md": "# agents\n", "CLAUDE.md": "@AGENTS.md\n", "README.md": "# root\n",
            "docs/pathmaps/flow.md": "widget_service flows here\n",
            "docs/pathmaps/other.md": "unrelated\n",
            "docs/design.md": "unrelated\n",
            "docs/guide/concepts.md": "excluded guide\n",
            "pkg/README.md": "# pkg\n", "tool/README.md": "# tool\n",
            "pkg/src/widget.txt": "old\n",
            "pkg/tests/existing.test.ts": "keeps old|old\n",
            "scripts/doc-ablation/README.md": "harness\n",
        })
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "base")
        self.base = git(self.repo, "rev-parse", "HEAD")
        write(self.repo, {
            "pkg/src/widget.txt": "old new\n", "pkg/src/widget_service.txt": "added\n",
            "pkg/tests/existing.test.ts": "keeps old|old\nrenamed by pr|old\n",
            "pkg/tests/added.test.ts": "adds new|new\nstill old|old\n",
        })
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "merge")
        self.merge = git(self.repo, "rev-parse", "HEAD")
        write(self.repo, {"docs/later.md": "later\n"})
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-qm", "later")
        self.head = git(self.repo, "rev-parse", "HEAD")

    def _config(self):
        prereg = json.loads((HARNESS / "prereg.json").read_text())
        prereg["install"] = []
        test_command = [sys.executable, str(self.vitest)]
        task = {
            "id": "widget", "base": self.base, "merge": self.merge, "package": "pkg",
            "instruction": ["Make the widget new."], "domain_markers": ["widget_service"],
            "test_command": test_command, "hidden": {"files": ["tests/added.test.ts"]},
            "probe_dir": "tests", "required_checks": [["true"]], "typecheck": [["true"]],
            "generated_paths": [], "regenerate": [],
        }
        write(self.config, {
            "prereg.json": json.dumps(prereg),
            "tasks/widget/task.json": json.dumps(task),
            "tasks/widget/probes/zz_probe.test.ts": "probe new|new\nprobe missing|absent\n",
        })

    def cli(self, *args, check=True):
        command = [sys.executable, str(CLI), *map(str, args), "--config-dir", str(self.config), "--repo", str(self.repo)]
        env = dict(os.environ, ANTHROPIC_API_KEY="must-be-removed")
        done = subprocess.run(command, capture_output=True, text=True, env=env)
        if check and done.returncode != 0:
            raise AssertionError(f"{args}: {done.returncode}\n{done.stdout}\n{done.stderr}")
        return done

    def matrix_args(self, out):
        return ("matrix", "--eval-ref", "HEAD", "--out", out, "--model", "run-model",
                "--agent-bin", self.agent, "--credentials", self.credentials, "--seed", "7")

    def close(self):
        self.temp.cleanup()


class FixtureCase(unittest.TestCase):
    hold = False
    hold_judge = False

    def setUp(self):
        self.fx = Fixture(hold=self.hold, hold_judge=self.hold_judge)
        self.addCleanup(self.fx.close)
