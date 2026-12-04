import json
import os
import re
import shutil
import subprocess
from pathlib import Path

HARNESS_DIR = Path(__file__).resolve().parents[1]
HARNESS_PATH = "scripts/doc-ablation"
MARKER = ".doc-ablation-out"
BLOCKED_DOCKER = "unix:///nonexistent/doc-ablation.sock"


class HarnessError(Exception):
    pass


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def load_prereg(config_dir):
    return read_json(Path(config_dir) / "prereg.json")


def load_task(config_dir, task_id):
    directory = Path(config_dir) / "tasks" / task_id
    if not (directory / "task.json").is_file():
        raise HarnessError(f"unknown task {task_id!r}: {directory / 'task.json'} is missing")
    return dict(read_json(directory / "task.json"), directory=str(directory))


def task_ids(config_dir):
    return sorted(path.parent.name for path in (Path(config_dir) / "tasks").glob("*/task.json"))


def glob_pattern(pattern):
    parts = re.split(r"(\*\*/|/\*\*$|\*\*|\*)", pattern)
    tokens = {"**/": "(?:.*/)?", "/**": "/.*", "**": ".*", "*": "[^/]*"}
    return re.compile("".join(tokens.get(part, re.escape(part)) for part in parts) + r"\Z")


def matches(path, patterns):
    return any(glob_pattern(pattern).match(path) for pattern in patterns)


def is_text_under_test(path, corpus):
    return matches(path, corpus["include"]) and not matches(path, corpus["exclude"])


def git(repo, *args, text=True):
    done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=text)
    if done.returncode != 0:
        error = done.stderr if text else done.stderr.decode(errors="replace")
        raise HarnessError(f"git {' '.join(args)} failed: {error.strip()}")
    return done.stdout


def clean_environment(home):
    """Environment for agents, judges and graded tests: no inherited keys, databases or user config."""
    keep = ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "USER", "LOGNAME", "SHELL")
    environment = {name: os.environ[name] for name in keep if name in os.environ}
    corepack = os.environ.get("COREPACK_HOME") or str(Path.home() / ".cache" / "node" / "corepack")
    environment.update(HOME=str(home), COREPACK_HOME=corepack, DOCKER_HOST=BLOCKED_DOCKER)
    return environment


def isolated_home(home, relative_link, credentials):
    credentials = Path(credentials).expanduser().resolve()
    if not credentials.is_file():
        raise HarnessError(f"credentials file not found: {credentials}")
    link = Path(home) / relative_link
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(credentials)


def claude_credentials(path):
    """The agent CLI finds its credential store by folder, so only the real file under its own name works."""
    path = Path(path).expanduser().resolve()
    if path.name != ".credentials.json" or not path.is_file():
        raise HarnessError(f"--credentials must be a regular file named .credentials.json: {path}")
    return path


def reset_directory(path):
    """Empty and recreate an output folder this harness owns."""
    path = Path(path).resolve()
    if path.exists():
        if any(path.iterdir()) and not (path / MARKER).is_file():
            raise HarnessError(f"refusing to empty {path}: it is not a doc-ablation output folder")
        shutil.rmtree(path)
    path.mkdir(parents=True)
    (path / MARKER).write_text("")
    return path


def fresh_directory(path):
    """Create an output folder for agent runs; earlier results are never overwritten."""
    path = Path(path).resolve()
    if path.exists() and any(path.iterdir()):
        raise HarnessError(f"{path} is not empty; choose a new --out so earlier runs are kept")
    for folder in (path, *path.parents):
        for name in ("CLAUDE.md", "AGENTS.md"):
            if (folder / name).exists():
                raise HarnessError(f"{folder / name} would leak into agent runs; choose --out outside it")
    return reset_directory(path)


def cli_version(binary):
    try:
        done = subprocess.run([str(binary), "--version"], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise HarnessError(f"cannot run {binary} --version: {error}") from error
    lines = done.stdout.strip().splitlines()
    if done.returncode != 0 or not lines:
        raise HarnessError(f"{binary} --version failed: {done.stderr.strip()}")
    return lines[-1]
