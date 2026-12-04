"""Automatic scoring of a result tree: hidden tests, probe tests, package tests, checks and typecheck."""
import os
import random
import re
import secrets
import shutil
import threading
from pathlib import Path

from .background import detach, new_state, run_stage, state_path
from .common import clean_environment, cli_version, load_task, read_json, write_json
from .judge import judge_change
from .workspace import install, restore_file, run_logged, test_files

COMMAND_TIMEOUT = 1800


def copy_tree(source, destination):
    shutil.copytree(source, destination, symlinks=True, ignore=shutil.ignore_patterns("node_modules"))


def remove_installed_modules(tree):
    for folder, directories, _ in os.walk(tree):
        if "node_modules" in directories:
            directories.remove("node_modules")
            shutil.rmtree(Path(folder) / "node_modules", ignore_errors=True)


def test_run(task, tree, folder, name, environment, files=(), extra=()):
    report = folder / f"{name}.json"
    command = [*task["test_command"], *files, "--reporter=json", f"--outputFile={report}", *extra]
    code = run_logged(command, tree, folder / f"{name}.log", environment, COMMAND_TIMEOUT)
    cases = []
    if report.is_file():
        for suite in read_json(report).get("testResults", []):
            results = suite.get("assertionResults", [])
            if suite.get("status") == "failed" and not results:
                cases.append((suite.get("name", ""), "<suite did not run>", "failed"))
            cases.extend((suite.get("name", ""), case.get("fullName", ""), case["status"]) for case in results
                         if case["status"] in ("passed", "failed"))
    return code, cases


def share(cases):
    passed = sum(status == "passed" for _, _, status in cases)
    return passed, len(cases)


def package_passes(code, cases, hidden):
    """The package run passes when nothing fails apart from the hidden tests it could not leave out."""
    if code == 0:
        return True

    def is_hidden(suite, title):
        pattern = hidden.get("name_pattern")
        return bool(pattern) and any(suite.endswith(path) for path in hidden["files"]) and re.search(pattern, title)

    failures = [(suite, title) for suite, title, status in cases if status == "failed"]
    return bool(failures) and all(is_hidden(suite, title) for suite, title in failures)


def automatic_score(repo, task, prereg, record, source, destination):
    """Score a copy of the result tree with the PR tests laid over it and the probes added."""
    tree = destination / "repo"
    logs = destination / "logs"
    logs.mkdir(parents=True)
    copy_tree(source, tree)
    # Texts removed by the condition come back, so tests that read documents behave the same for everyone.
    for path in record["removed"]:
        if not (tree / path).exists():
            restore_file(repo, record["eval_commit"], path, tree)
    for path in test_files(repo, task):
        restore_file(repo, task["merge"], path, tree)
    install(prereg, tree, logs / "install.log")
    environment = clean_environment(destination / "home")
    (destination / "home").mkdir()

    commands = [*task["required_checks"], *task["typecheck"]]
    codes = [run_logged(command, tree, logs / "checks.log", environment, COMMAND_TIMEOUT) for command in commands]

    hidden = task["hidden"]
    pattern = hidden.get("name_pattern")
    left_out = [] if pattern else [item for path in hidden["files"] for item in ("--exclude", path)]
    package_code, package_cases = test_run(task, tree, logs, "package", environment, extra=left_out)
    _, hidden_cases = test_run(task, tree, logs, "hidden", environment, hidden["files"],
                               ["-t", pattern] if pattern else [])

    probes = []
    for source_probe in sorted((Path(task["directory"]) / "probes").glob("*.test.ts")):
        relative = f"{task['probe_dir']}/{source_probe.name}"
        shutil.copyfile(source_probe, tree / task["package"] / relative)
        probes.append(relative)
    _, probe_cases = test_run(task, tree, logs, "probes", environment, probes)

    points = {name: item["points"] for name, item in prereg["rubric"]["automatic"].items()}
    hidden_passed, hidden_total = share(hidden_cases)
    probe_passed, probe_total = share(probe_cases)
    package = package_passes(package_code, package_cases, hidden)
    checks = all(code == 0 for code in codes)
    items = {
        "hidden": points["hidden"] * hidden_passed / hidden_total if hidden_total else 0,
        "probes": points["probes"] * probe_passed / probe_total if probe_total else 0,
        "package": points["package"] if package else 0,
        "checks": points["checks"] if checks else 0,
    }
    shutil.rmtree(destination / "home", ignore_errors=True)
    remove_installed_modules(tree)
    return {
        "items": items, "total": sum(items.values()),
        "hidden": [hidden_passed, hidden_total], "probes": [probe_passed, probe_total],
        "package_passed": package, "check_exit_codes": codes,
    }


def blind_markers(out, runs, record):
    markers = [str(out), record["workspace"], record["eval_commit"], record["base_commit"]]
    for run in runs:
        markers.append(run["key"])
        markers.extend(Path(item["sandbox"]).name for item in run["attempts"])
    return markers


def grading_plan(out):
    """All runs, those still to grade, and those that cannot be graded because the agent run failed."""
    runs = [read_json(path) for path in sorted((out / "runs").glob("*/run.json"))]
    grades_path = out / "private" / "grades.json"
    grades = read_json(grades_path) if grades_path.is_file() else {}
    pending = [run for run in runs if run["status"] != "failed" and run["key"] not in grades]
    return runs, pending, sorted(run["key"] for run in runs if run["status"] == "failed")


def grade(out, judge_bin, judge_model, codex_auth, concurrency):
    out = Path(out).resolve()
    matrix = read_json(out / "matrix.json")
    prereg = read_json(out / "prereg.json")
    repo = matrix["settings"]["repo"]
    write_json(out / "judge.json", {"model": judge_model, "version": cli_version(judge_bin)})
    runs, pending, ungraded = grading_plan(out)
    grades_path = out / "private" / "grades.json"
    key_path = out / "private" / "key.json"
    grades = read_json(grades_path) if grades_path.is_file() else {}
    key = read_json(key_path) if key_path.is_file() else {}
    writing = threading.Lock()

    def one(run):
        blind = secrets.token_hex(8)
        with writing:
            key[blind] = run["key"]
            write_json(key_path, key)
        task = load_task(matrix["config_dir"], run["task"])
        folder = out / "runs" / run["key"] / run["final"]
        record = read_json(folder / "build.json")
        destination = out / "grade" / blind
        automatic = automatic_score(repo, task, prereg, record, record["workspace"], destination)
        markers = blind_markers(out, runs, record) + [task["base"], task["merge"]]
        patch = (folder / "result.patch").read_text(encoding="utf-8")
        verdict = judge_change(judge_bin, judge_model, codex_auth, task, prereg, patch, markers, destination)
        with writing:
            grades[run["key"]] = {
                "blind_id": blind, "automatic": automatic, "judge": verdict,
                "total": automatic["total"] + sum(verdict["items"].values()),
            }
            write_json(grades_path, grades)
        print(f"graded {blind}", flush=True)

    if ungraded:
        print(f"not graded because the agent run failed: {', '.join(ungraded)}", flush=True)
    random.SystemRandom().shuffle(pending)
    state = new_state(len(pending))
    state["failed"] = len(ungraded)
    return run_stage(out, "grade", state, pending, one, concurrency)


def grade_detached(out, judge_bin, judge_model, codex_auth, concurrency):
    out = Path(out).resolve()
    _, pending, _ = grading_plan(out)
    write_json(state_path(out, "grade"), new_state(len(pending)))
    return detach(out, "grade", ["grade", "--out", out, "--judge-model", judge_model, "--judge-bin", judge_bin,
                                 "--codex-auth", codex_auth, "--concurrency", concurrency])
