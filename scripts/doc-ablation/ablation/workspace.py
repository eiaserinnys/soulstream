import os
import re
import shutil
import subprocess
from pathlib import Path

from .common import HARNESS_PATH, HarnessError, git, is_text_under_test, matches, write_json

TEST_PATH = re.compile(r"(^|/)(tests?|__tests__|e2e)/|\.(test|spec)\.[cm]?[jt]sx?$")
COMMIT_DATE = "2026-01-01T00:00:00+00:00"


def changed_files(repo, task):
    output = git(repo, "diff", "--no-renames", "--name-only", task["base"], task["merge"])
    return [line for line in output.splitlines() if line]


def test_files(repo, task):
    return [path for path in changed_files(repo, task) if TEST_PATH.search(path)]


def source_files(repo, task):
    return [path for path in changed_files(repo, task) if not TEST_PATH.search(path)]


def exists_at(repo, commit, path):
    return subprocess.run(["git", "-C", str(repo), "cat-file", "-e", f"{commit}:{path}"],
                          capture_output=True).returncode == 0


def restore_file(repo, commit, path, root):
    """Make root/path equal to the file at commit, deleting it when the commit has none."""
    target = Path(root) / path
    if not exists_at(repo, commit, path):
        target.unlink(missing_ok=True)
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(git(repo, "show", f"{commit}:{path}", text=False))


def apply_change(repo, task, workspace, reverse):
    """Apply (or revert) the non-test change of the task. Returns True when generated files must be rebuilt."""
    files = source_files(repo, task)
    patch = git(repo, "diff", "--no-renames", "--binary", task["base"], task["merge"], "--", *files, text=False)
    command = ["git", "apply", "--whitespace=nowarn", *(["-R"] if reverse else [])]
    environment = dict(os.environ, GIT_CEILING_DIRECTORIES=str(Path(workspace).parent))

    def attempt(extra):
        return subprocess.run([*command, *extra], cwd=workspace, input=patch, capture_output=True, env=environment)

    first = attempt([])
    if first.returncode == 0:
        return False
    generated = [path for path in files if matches(path, task.get("generated_paths", []))]
    second = attempt([f"--exclude={path}" for path in generated]) if generated else first
    if second.returncode != 0:
        raise HarnessError(f"cannot apply the change of {task['id']}: {second.stderr.decode(errors='replace')}")
    return True


def run_logged(command, cwd, log, environment=None, timeout=1800):
    Path(log).parent.mkdir(parents=True, exist_ok=True)
    with open(log, "ab") as handle:
        handle.write(f"$ {' '.join(command)}\n".encode())
        handle.flush()
        try:
            return subprocess.run(command, cwd=cwd, env=environment, stdout=handle,
                                  stderr=subprocess.STDOUT, timeout=timeout).returncode
        except subprocess.TimeoutExpired:
            handle.write(b"\n[timed out]\n")
            return 124


def install(prereg, workspace, log):
    if not prereg["install"]:
        return
    environment = {key: value for key, value in os.environ.items() if key != "CI"}
    environment["NODE_ENV"] = "development"
    if run_logged(prereg["install"], workspace, log, environment) != 0:
        raise HarnessError(f"dependency install failed; see {log}")


def regenerate(task, workspace, log):
    for command in task.get("regenerate", []):
        if run_logged(command, workspace, log) != 0:
            raise HarnessError(f"regenerating generated files failed; see {log}")


def local_git(workspace, *args):
    environment = dict(os.environ, GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1",
                       GIT_AUTHOR_NAME="dev", GIT_AUTHOR_EMAIL="dev@example.invalid",
                       GIT_COMMITTER_NAME="dev", GIT_COMMITTER_EMAIL="dev@example.invalid",
                       GIT_AUTHOR_DATE=COMMIT_DATE, GIT_COMMITTER_DATE=COMMIT_DATE)
    done = subprocess.run(["git", *args], cwd=workspace, env=environment, capture_output=True, text=True)
    if done.returncode != 0:
        raise HarnessError(f"git {' '.join(args)} in workspace failed: {done.stderr.strip()}")
    return done.stdout


def list_files(root):
    found = []
    for folder, directories, names in os.walk(root):
        directories[:] = [name for name in directories if name not in (".git", "node_modules")]
        found.extend(Path(folder, name).relative_to(root).as_posix() for name in names)
    return sorted(found)


def domain_texts(workspace, texts, task, corpus):
    readme = f"{task['package']}/README.md"

    def belongs(path):
        body = (Path(workspace) / path).read_text(encoding="utf-8", errors="replace")
        return path == readme or any(marker in body for marker in task["domain_markers"])

    return [path for path in texts if path not in corpus["root"] and belongs(path)]


def autoloaded_texts(workspace, kept):
    """CLAUDE.md and the texts it pulls in with @path lines are in the system prompt from the start."""
    loaded, queue = set(), ["CLAUDE.md"]
    while queue:
        path = queue.pop()
        if path in loaded or path not in kept:
            continue
        loaded.add(path)
        body = (Path(workspace) / path).read_text(encoding="utf-8", errors="replace")
        queue.extend(os.path.normpath(os.path.join(os.path.dirname(path), found))
                     for found in re.findall(r"(?m)^@(\S+)\s*$", body))
    return sorted(loaded)


def build(repo, eval_ref, task, prereg, condition, workspace, log, with_install=True):
    """Create a single-commit workspace that differs between conditions only in the text under test."""
    if condition not in prereg["conditions"]:
        raise HarnessError(f"unknown condition {condition!r}")
    workspace = Path(workspace).resolve()
    workspace.mkdir(parents=True)
    commit = git(repo, "rev-parse", f"{eval_ref}^{{commit}}").strip()
    archive = git(repo, "archive", "--format=tar", commit, text=False)
    subprocess.run(["tar", "-x", "-C", str(workspace)], input=archive, check=True)

    needs_regeneration = apply_change(repo, task, workspace, reverse=True)
    for path in test_files(repo, task):
        restore_file(repo, task["base"], path, workspace)
    shutil.rmtree(workspace / HARNESS_PATH, ignore_errors=True)

    corpus = prereg["corpus"]
    texts = [path for path in list_files(workspace) if is_text_under_test(path, corpus)]
    domain = domain_texts(workspace, texts, task, corpus)
    root = [path for path in texts if path in corpus["root"]]
    kept = {"A": texts, "B": sorted(set(root) | set(domain)), "C": root}[condition]
    removed = sorted(set(texts) - set(kept))
    for path in removed:
        (workspace / path).unlink()

    local_git(workspace, "init", "-q", "-b", "main")
    (workspace / ".git" / "info").mkdir(exist_ok=True)
    with open(workspace / ".git" / "info" / "exclude", "a", encoding="utf-8") as handle:
        handle.write("\nnode_modules\n")
    local_git(workspace, "add", "-A", "-f")
    if with_install:
        install(prereg, workspace, log)
        if needs_regeneration:
            regenerate(task, workspace, log)
        local_git(workspace, "add", "-A")
    elif needs_regeneration:
        log_note = "generated files were not rebuilt because the install was skipped\n"
        Path(log).parent.mkdir(parents=True, exist_ok=True)
        Path(log).write_text(log_note)
    local_git(workspace, "commit", "-q", "--no-verify", "-m", "workspace")
    return {
        "task": task["id"], "condition": condition, "eval_commit": commit,
        "workspace": str(workspace), "base_commit": local_git(workspace, "rev-parse", "HEAD").strip(),
        "texts": texts, "domain": domain, "kept": kept, "removed": removed,
        "autoload": autoloaded_texts(workspace, kept),
        "regenerated": needs_regeneration and with_install,
    }


def build_to(out, repo, eval_ref, task, prereg, condition, with_install=True):
    out = Path(out)
    record = build(repo, eval_ref, task, prereg, condition, out / "repo", out / "install.log", with_install)
    write_json(out / "build.json", record)
    return record
