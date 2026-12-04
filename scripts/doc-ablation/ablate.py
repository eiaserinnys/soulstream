#!/usr/bin/env python3
"""Blinded ablation of repository documentation. See README.md."""
import argparse
import sys
from pathlib import Path

sys.dont_write_bytecode = True

from ablation import matrix  # noqa: E402
from ablation.audit import audit_transcript  # noqa: E402
from ablation.background import STAGES, WAIT_LIMIT, wait  # noqa: E402
from ablation.calibrate import calibrate  # noqa: E402
from ablation.common import (HARNESS_DIR, HarnessError, load_prereg, load_task, read_json,  # noqa: E402
                             reset_directory)
from ablation.grade import grade, grade_detached  # noqa: E402
from ablation.report import report  # noqa: E402
from ablation.runner import run_replicate  # noqa: E402
from ablation.workspace import build_to  # noqa: E402


def parser():
    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument("--config-dir", default=str(HARNESS_DIR), help="folder with prereg.json and tasks/")
    shared.add_argument("--repo", default=str(HARNESS_DIR.parents[1]), help="source repository")
    evaluation = argparse.ArgumentParser(add_help=False)
    evaluation.add_argument("--eval-ref", required=True)
    evaluation.add_argument("--out", required=True)
    agent = argparse.ArgumentParser(add_help=False)
    agent.add_argument("--model", required=True, help="model argument passed to the agent CLI")
    agent.add_argument("--agent-bin", default="claude")
    agent.add_argument("--credentials", default=str(Path.home() / ".claude" / ".credentials.json"))
    agent.add_argument("--time-limit-min", type=float, help="per replicate; default from prereg.json")

    top = argparse.ArgumentParser(description=__doc__)
    commands = top.add_subparsers(dest="command", required=True)

    def add(name, *parents, **options):
        return commands.add_parser(name, parents=[shared, *parents], **options)

    built = add("build", evaluation, help="build one workspace")
    built.add_argument("--task", required=True)
    built.add_argument("--condition", required=True)
    built.add_argument("--skip-install", action="store_true")
    single = add("run", evaluation, agent, help="run one replicate")
    single.add_argument("--task", required=True)
    single.add_argument("--condition", required=True)
    single.add_argument("--replicate", type=int, default=1)
    all_runs = add("matrix", evaluation, agent, help="run every task, condition and replicate")
    all_runs.add_argument("--tasks", nargs="+")
    all_runs.add_argument("--concurrency", type=int, default=2)
    all_runs.add_argument("--seed", type=int)
    all_runs.add_argument("--detach", action="store_true")
    worker = add("matrix-worker")
    worker.add_argument("--out", required=True)
    worker.add_argument("--concurrency", type=int, default=2)
    waiting = add("wait", help="exit 0 done, 3 running, 1 failed")
    waiting.add_argument("--out", required=True)
    waiting.add_argument("--stage", choices=sorted(STAGES), default="matrix")
    waiting.add_argument("--timeout", type=float, default=WAIT_LIMIT)
    smoke = add("smoke", evaluation, agent, help="check credentials, isolation, transcript and audit")
    smoke.add_argument("--task")
    audited = add("audit", help="audit a transcript again")
    audited.add_argument("--attempt", required=True, help="attempt folder with transcript.jsonl and build.json")
    graded = add("grade", help="score blinded result trees")
    graded.add_argument("--out", required=True)
    graded.add_argument("--judge-model", required=True, help="a model from a different vendor than the agent")
    graded.add_argument("--judge-bin", default="codex")
    graded.add_argument("--codex-auth", default=str(Path.home() / ".codex" / "auth.json"))
    graded.add_argument("--concurrency", type=int, default=2)
    graded.add_argument("--detach", action="store_true")
    reported = add("report", help="write the scorecard and the prune list")
    reported.add_argument("--out", required=True)
    reported.add_argument("--reaudit", action="store_true", help="recalculate every attempt from its transcript")
    reported.add_argument("--dest", help="write report files to this folder")
    calibrated = add("calibrate", evaluation, help="check the task and tests without a model")
    calibrated.add_argument("--task", required=True)
    return top


def execute(args):
    if args.command == "build":
        record = build_to(reset_directory(args.out), args.repo, args.eval_ref,
                          load_task(args.config_dir, args.task), load_prereg(args.config_dir),
                          args.condition, with_install=not args.skip_install)
        print(f"{record['workspace']}: {len(record['kept'])} of {len(record['texts'])} texts kept")
        return 0
    if args.command == "run":
        prereg, task = load_prereg(args.config_dir), load_task(args.config_dir, args.task)
        out = matrix.start_output(args, prereg, [(args.task, args.condition, args.replicate)], seed=0)
        settings = read_json(out / "matrix.json")["settings"]
        result = run_replicate(settings, task, prereg, args.condition, args.replicate, out)
        print(f"{result['key']}: {result['status']}, leaked {result['leaked']}")
        return 1 if result["status"] == "failed" else 0
    if args.command == "matrix":
        out = matrix.prepare(args)
        return (matrix.execute_detached if args.detach else matrix.execute)(out, args.concurrency)
    if args.command == "matrix-worker":
        return matrix.execute(args.out, args.concurrency)
    if args.command == "wait":
        return wait(args.out, args.stage, args.timeout)
    if args.command == "smoke":
        return matrix.smoke(args)
    if args.command == "audit":
        folder = Path(args.attempt)
        found = audit_transcript(folder / "transcript.jsonl", read_json(folder / "build.json"),
                                 load_prereg(args.config_dir))
        for name in ("system_prompt_texts", "opened_texts", "surfaced_texts", "outside_access", "temporary_paths", "git_history", "network_fetch",
                     "leaked"):
            print(f"{name}: {found[name]}")
        return 0
    if args.command == "grade":
        start = grade_detached if args.detach else grade
        return start(args.out, args.judge_bin, args.judge_model, args.codex_auth, args.concurrency)
    if args.command == "report":
        return report(args.out, args.reaudit, args.dest)
    return calibrate(args.repo, args.eval_ref, args.config_dir, args.task, args.out)


if __name__ == "__main__":
    try:
        sys.exit(execute(parser().parse_args()))
    except HarnessError as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
