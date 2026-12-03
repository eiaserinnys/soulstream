import os
import random
import secrets
import subprocess
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .common import (HarnessError, cli_version, fresh_directory, git, load_prereg, load_task, read_json,
                     task_ids, write_json)
from .runner import attempt, run_replicate

WAIT_LIMIT = 540


def run_settings(args, prereg):
    minutes = args.time_limit_min or prereg["time_limit_minutes"]
    return {
        "repo": str(Path(args.repo).resolve()),
        "eval_commit": git(args.repo, "rev-parse", f"{args.eval_ref}^{{commit}}").strip(),
        "model": args.model, "agent_bin": str(args.agent_bin),
        "agent_version": cli_version(args.agent_bin),
        "credentials": str(args.credentials), "time_limit_seconds": int(minutes * 60),
    }


def start_output(args, prereg, plan, seed):
    out = fresh_directory(args.out)
    settings = run_settings(args, prereg)
    write_json(out / "prereg.json", prereg)
    write_json(out / "matrix.json", {
        "settings": settings, "seed": seed, "config_dir": str(Path(args.config_dir).resolve()),
        "plan": [{"task": task, "condition": condition, "replicate": number} for task, condition, number in plan],
    })
    write_json(out / "state.json", {"status": "running", "total": len(plan), "done": 0, "failed": 0, "leaked": 0})
    return out


def prepare(args):
    prereg = load_prereg(args.config_dir)
    tasks = args.tasks or task_ids(args.config_dir)
    for task in tasks:
        load_task(args.config_dir, task)
    plan = [(task, condition, number) for task in tasks for condition in prereg["conditions"]
            for number in range(1, prereg["replicates"] + 1)]
    seed = args.seed if args.seed is not None else secrets.randbelow(2**31)
    random.Random(seed).shuffle(plan)
    return start_output(args, prereg, plan, seed)


def execute(out, concurrency):
    out = Path(out).resolve()
    matrix = read_json(out / "matrix.json")
    prereg = read_json(out / "prereg.json")
    state = read_json(out / "state.json")
    state["pid"] = os.getpid()
    write_json(out / "state.json", state)

    def one(item):
        task = load_task(matrix["config_dir"], item["task"])
        return run_replicate(matrix["settings"], task, prereg, item["condition"], item["replicate"], out)

    try:
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            futures = [pool.submit(one, item) for item in matrix["plan"]]
            for future in as_completed(futures):
                try:
                    run = future.result()
                    state["failed"] += run["status"] == "failed"
                    state["leaked"] += run["leaked"]
                except Exception:
                    traceback.print_exc()
                    state["failed"] += 1
                state["done"] += 1
                write_json(out / "state.json", state)
                print(progress(state), flush=True)
        state["status"] = "failed" if state["failed"] else "done"
    except BaseException:
        state["status"] = "failed"
        raise
    finally:
        write_json(out / "state.json", state)
    return 1 if state["failed"] else 0


def detach(out, concurrency):
    command = [sys.executable, str(Path(__file__).resolve().parents[1] / "ablate.py"), "matrix-worker",
               "--out", str(out), "--concurrency", str(concurrency)]
    with open(out / "matrix.log", "ab") as log:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=True)
    (out / "matrix.pid").write_text(f"{process.pid}\n")
    print(f"matrix started: pid {process.pid}, log {out / 'matrix.log'}")
    return 0


def progress(state):
    return (f"{state['status']}: {state['done']}/{state['total']} replicates, "
            f"{state['failed']} failed, {state['leaked']} leaked")


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def wait(out, timeout):
    out = Path(out).resolve()
    if not (out / "state.json").is_file():
        raise HarnessError(f"no matrix state in {out}")
    deadline = time.monotonic() + min(timeout, WAIT_LIMIT)
    pid_file = out / "matrix.pid"
    while True:
        state = read_json(out / "state.json")
        if state["status"] != "running":
            break
        pid = state.get("pid") or (int(pid_file.read_text()) if pid_file.is_file() else None)
        if pid and not alive(pid):
            state = read_json(out / "state.json")
            if state["status"] == "running":
                state["status"] = "failed"
                print(f"matrix process {pid} ended without finishing; see {out / 'matrix.log'}", file=sys.stderr)
            break
        if time.monotonic() >= deadline:
            break
        time.sleep(min(1.0, max(0.05, deadline - time.monotonic())))
    print(progress(state))
    return {"done": 0, "running": 3}.get(state["status"], 1)


def smoke(args):
    """One short instruction through the real run path: credentials, isolation, transcript and audit."""
    prereg = load_prereg(args.config_dir)
    task = load_task(args.config_dir, args.task or task_ids(args.config_dir)[0])
    out = start_output(args, prereg, [], 0)
    settings = read_json(out / "matrix.json")["settings"]
    prompt = ("Use the Read tool on AGENTS.md and reply with its first heading. Do not change any file.\n\n"
              + prereg["prompt_suffix"] + "\n")
    result = attempt(settings, task, prereg, "C", out / "runs" / "smoke", out, prompt, with_install=False)
    audit = read_json(out / "runs" / "smoke" / "audit.json")
    checks = {
        "agent finished": result["status"] == "ok",
        "transcript has an init event": audit["init"] is not None,
        "no MCP servers": audit["init"] is not None and not audit["init"].get("mcp_servers"),
        "audit saw AGENTS.md being read": "AGENTS.md" in audit["opened_texts"],
        "no leak": not audit["leaked"],
    }
    for name, passed in checks.items():
        print(f"{'ok  ' if passed else 'FAIL'} {name}")
    return 0 if all(checks.values()) else 1
