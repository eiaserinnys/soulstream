import os
import random
import secrets
from pathlib import Path

from .background import detach, new_state, run_stage, state_path
from .common import (HarnessError, claude_credentials, cli_version, fresh_directory, git, load_prereg, load_task,
                     read_json, task_ids, write_json)
from .runner import attempt, run_replicate


def run_settings(args, prereg):
    credentials = claude_credentials(args.credentials)
    minutes = args.time_limit_min or prereg["time_limit_minutes"]
    return {
        "repo": str(Path(args.repo).resolve()),
        "eval_commit": git(args.repo, "rev-parse", f"{args.eval_ref}^{{commit}}").strip(),
        "model": args.model, "agent_bin": str(args.agent_bin),
        "agent_version": cli_version(args.agent_bin),
        "credentials": str(credentials), "time_limit_seconds": int(minutes * 60),
    }


def start_output(args, prereg, plan, seed):
    out = fresh_directory(args.out)
    settings = run_settings(args, prereg)
    write_json(out / "prereg.json", prereg)
    write_json(out / "matrix.json", {
        "settings": settings, "seed": seed, "config_dir": str(Path(args.config_dir).resolve()),
        "plan": [{"task": task, "condition": condition, "replicate": number} for task, condition, number in plan],
    })
    write_json(state_path(out, "matrix"), new_state(len(plan), leaked=0))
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

    def one(item):
        task = load_task(matrix["config_dir"], item["task"])
        return run_replicate(matrix["settings"], task, prereg, item["condition"], item["replicate"], out)

    def tally(state, run):
        state["failed"] += run["status"] == "failed"
        state["leaked"] += run["leaked"]

    state = read_json(state_path(out, "matrix"))
    return run_stage(out, "matrix", state, matrix["plan"], one, concurrency, tally)


def execute_detached(out, concurrency):
    return detach(out, "matrix", ["matrix-worker", "--out", out, "--concurrency", concurrency])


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
    credentials = Path(settings["credentials"])
    checks = {
        "agent finished": result["status"] == "ok",
        "transcript has an init event": audit["init"] is not None,
        "no MCP servers": audit["init"] is not None and not audit["init"].get("mcp_servers"),
        "audit saw AGENTS.md being read": "AGENTS.md" in audit["opened_texts"],
        "no leak": not audit["leaked"],
        "no .credentials.json appeared in the isolated HOME":
            not os.path.lexists(Path(result["sandbox"]) / "home" / ".claude" / ".credentials.json"),
        "the credentials source is still a regular file": credentials.is_file() and not credentials.is_symlink(),
    }
    for name, passed in checks.items():
        print(f"{'ok  ' if passed else 'FAIL'} {name}")
    return 0 if all(checks.values()) else 1
