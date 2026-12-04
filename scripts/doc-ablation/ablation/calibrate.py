"""Prove on condition C that the tasks and tests discriminate before any model runs."""
from pathlib import Path

from .common import load_prereg, load_task, reset_directory, write_json
from .grade import automatic_score
from .workspace import apply_change, build_to, regenerate


def calibrate(repo, eval_ref, config_dir, task_id, out):
    prereg, task = load_prereg(config_dir), load_task(config_dir, task_id)
    out = reset_directory(out)
    record = build_to(out / "C", repo, eval_ref, task, prereg, "C")
    workspace = Path(record["workspace"])
    baseline = automatic_score(repo, task, prereg, record, workspace, out / "baseline")
    print(f"baseline: {baseline}", flush=True)
    if apply_change(repo, task, workspace, reverse=False):
        regenerate(task, workspace, out / "reference-regenerate.log")
    reference = automatic_score(repo, task, prereg, record, workspace, out / "reference")
    print(f"reference: {reference}", flush=True)
    others = {}
    for condition in ("A", "B"):
        built = build_to(out / condition, repo, eval_ref, task, prereg, condition, with_install=False)
        others[condition] = {"texts_kept": len(built["kept"]), "domain": built["domain"]}
        print(f"condition {condition}: {len(built['kept'])} of {len(built['texts'])} texts, "
              f"domain {', '.join(built['domain'])}")

    full = sum(item["points"] for item in prereg["rubric"]["automatic"].values())
    hidden_passed, hidden_total = baseline["hidden"]
    probe_passed, probe_total = baseline["probes"]
    checks = {
        "baseline fails a hidden test": hidden_passed < hidden_total,
        "baseline passes required checks and typecheck": all(code == 0 for code in baseline["check_exit_codes"]),
        "baseline passes the other package tests": baseline["package_passed"],
        "reference scores full automatic points": reference["total"] == full,
        "reference passes every probe": reference["probes"][1] > 0 and reference["probes"][0] == reference["probes"][1],
        "baseline fails a probe": probe_passed < probe_total,
        "domain texts exist": bool(record["domain"]),
    }
    write_json(out / "calibration.json", {
        "task": task_id, "eval_commit": record["eval_commit"], "texts": len(record["texts"]),
        "domain": record["domain"], "conditions": dict(others, C={"texts_kept": len(record["kept"])}),
        "baseline": baseline, "reference": reference, "checks": checks,
    })
    for name, passed in checks.items():
        print(f"{'ok  ' if passed else 'FAIL'} {name}")
    return 0 if all(checks.values()) else 1
