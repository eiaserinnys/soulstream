"""Long stages keep their state in the output folder and can run as a detached child that `wait` follows."""
import os
import subprocess
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .common import HARNESS_DIR, HarnessError, read_json, write_json

WAIT_LIMIT = 540
STAGES = {"matrix": ("state.json", "replicates"), "grade": ("grade-state.json", "graded")}


def state_path(out, stage):
    return Path(out) / STAGES[stage][0]


def new_state(total, **counts):
    return {"status": "running", "total": total, "done": 0, "failed": 0, **counts}


def progress(stage, state):
    leaked = f", {state['leaked']} leaked" if "leaked" in state else ""
    return f"{state['status']}: {state['done']}/{state['total']} {STAGES[stage][1]}, {state['failed']} failed{leaked}"


def run_stage(out, stage, state, items, one, concurrency, tally=lambda state, result: None):
    """Run every item, recording progress; one failing item does not stop the others."""
    path = state_path(out, stage)
    state["pid"] = os.getpid()
    write_json(path, state)
    try:
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            for future in as_completed([pool.submit(one, item) for item in items]):
                try:
                    tally(state, future.result())
                except Exception:
                    traceback.print_exc()
                    state["failed"] += 1
                state["done"] += 1
                write_json(path, state)
                print(progress(stage, state), flush=True)
        state["status"] = "failed" if state["failed"] else "done"
    except BaseException:
        state["status"] = "failed"
        raise
    finally:
        write_json(path, state)
    return 1 if state["failed"] else 0


def detach(out, stage, arguments):
    command = [sys.executable, str(HARNESS_DIR / "ablate.py"), *map(str, arguments)]
    log_path = out / f"{stage}.log"
    with open(log_path, "ab") as log:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                   start_new_session=True)
    (out / f"{stage}.pid").write_text(f"{process.pid}\n")
    print(f"{stage} started: pid {process.pid}, log {log_path}")
    return 0


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def wait(out, stage, timeout):
    out = Path(out).resolve()
    path = state_path(out, stage)
    if not path.is_file():
        raise HarnessError(f"no {stage} state in {out}")
    deadline = time.monotonic() + min(timeout, WAIT_LIMIT)
    pid_file = out / f"{stage}.pid"
    while True:
        state = read_json(path)
        if state["status"] != "running":
            break
        pid = state.get("pid") or (int(pid_file.read_text()) if pid_file.is_file() else None)
        if pid and not alive(pid):
            state = read_json(path)
            if state["status"] == "running":
                state["status"] = "failed"
                print(f"{stage} process {pid} ended without finishing; see {out / f'{stage}.log'}", file=sys.stderr)
            break
        if time.monotonic() >= deadline:
            break
        time.sleep(min(1.0, max(0.05, deadline - time.monotonic())))
    print(progress(stage, state))
    return {"done": 0, "running": 3}.get(state["status"], 1)
