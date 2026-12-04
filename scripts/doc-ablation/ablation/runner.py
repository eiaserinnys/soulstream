import json
import os
import secrets
import signal
import subprocess
import time
from pathlib import Path

from .audit import audit_transcript
from .common import clean_environment, write_json
from .workspace import build, local_git

AGENT_FLAGS = [
    "-p", "--output-format", "stream-json", "--verbose", "--setting-sources", "project",
    "--strict-mcp-config", "--mcp-config", json.dumps({"mcpServers": {}}),
    "--settings", json.dumps({"autoMemoryEnabled": False}),
    "--no-session-persistence", "--permission-mode", "bypassPermissions",
]


def task_prompt(task, prereg):
    return "\n".join(task["instruction"]) + "\n\n" + prereg["prompt_suffix"] + "\n"


def run_agent(settings, prompt, workspace, home, folder):
    """Run one headless agent; returns (exit code, timed out)."""
    # The CLI replaces the credential file on token refresh and locks its folder, so it gets the real folder:
    # a link inside the isolated HOME would be overwritten and the original left with a stale token.
    environment = dict(clean_environment(home),
                       CLAUDE_SECURESTORAGE_CONFIG_DIR=str(Path(settings["credentials"]).parent))
    command = [settings["agent_bin"], *AGENT_FLAGS, "--model", settings["model"]]
    with open(folder / "transcript.jsonl", "wb") as output, open(folder / "stderr.log", "wb") as errors:
        process = subprocess.Popen(command, cwd=workspace, env=environment, stdin=subprocess.PIPE,
                                   stdout=output, stderr=errors, start_new_session=True)
        try:
            process.communicate(prompt.encode(), timeout=settings["time_limit_seconds"])
            return process.returncode, False
        except subprocess.TimeoutExpired:
            return None, True
        finally:
            # The agent leads its own process group, created above; stop whatever it left running.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()


def new_sandbox(out):
    sandbox = Path(out) / "sandbox" / secrets.token_hex(6)
    (sandbox / "home").mkdir(parents=True)
    return sandbox


def attempt(settings, task, prereg, condition, folder, out, prompt, with_install=True):
    folder.mkdir(parents=True)
    sandbox = new_sandbox(out)
    record = build(settings["repo"], settings["eval_commit"], task, prereg, condition,
                   sandbox / "repo", folder / "install.log", with_install)
    write_json(folder / "build.json", record)
    started = time.time()
    code, timed_out = run_agent(settings, prompt, sandbox / "repo", sandbox / "home", folder)
    audit = audit_transcript(folder / "transcript.jsonl", record, prereg)
    write_json(folder / "audit.json", audit)
    local_git(sandbox / "repo", "add", "-A")
    patch = local_git(sandbox / "repo", "diff", "--cached", "--no-color", "--no-renames",
                      "--no-ext-diff", record["base_commit"])
    (folder / "result.patch").write_text(patch, encoding="utf-8", errors="replace")
    finished = audit["result"] is not None and not audit["result"]["is_error"] and code == 0
    status = "timeout" if timed_out else "ok" if finished else "failed"
    return {"folder": folder.name, "sandbox": str(sandbox), "status": status, "exit_code": code,
            "seconds": round(time.time() - started), "leaked": audit["leaked"]}


def run_replicate(settings, task, prereg, condition, replicate, out):
    key = f"{task['id']}-{condition}-r{replicate}"
    folder = Path(out) / "runs" / key
    attempts = []
    for number in range(1, prereg["leak_policy"]["retries"] + 2):
        attempts.append(attempt(settings, task, prereg, condition, folder / f"attempt-{number}", out,
                                task_prompt(task, prereg)))
        if not attempts[-1]["leaked"]:
            break
    final = attempts[-1]
    run = {"key": key, "task": task["id"], "condition": condition, "replicate": replicate,
           "status": final["status"], "leaked": final["leaked"], "final": final["folder"], "attempts": attempts}
    write_json(folder / "run.json", run)
    return run
