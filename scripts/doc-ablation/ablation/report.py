from pathlib import Path
from statistics import median

from .audit import audit_transcript
from .common import read_json, write_json
from .rules import evaluate


def failed_items(grade, prereg):
    points = {name: item["points"] for name, item in prereg["rubric"]["automatic"].items()}
    failed = [name for name, value in grade["automatic"]["items"].items() if value < points[name]]
    threshold = prereg["rubric"]["judge_item_failure_below"]
    judged = prereg["rubric"]["judge"]
    failed.extend(name for name, value in grade["judge"]["items"].items()
                  if value < threshold * judged[name]["points"])
    return failed


def collect(out, matrix, prereg, reaudit):
    grades_path = out / "private" / "grades.json"
    grades = read_json(grades_path) if grades_path.is_file() else {}
    tasks, texts, missing, leaks = {}, set(), [], []
    for item in sorted(matrix["plan"], key=lambda entry: (entry["task"], entry["condition"], entry["replicate"])):
        key = f"{item['task']}-{item['condition']}-r{item['replicate']}"
        task = tasks.setdefault(item["task"], {"conditions": {}, "domain": set(), "item_failures": {}})
        cell = task["conditions"].setdefault(item["condition"], {
            "replicates": [], "scores": [], "kept_texts": set(), "opened_texts": set(),
            "surfaced_texts": set(), "system_prompt_texts": set()})
        run_path = out / "runs" / key / "run.json"
        if not run_path.is_file():
            missing.append(f"{key}: not run")
            continue
        run = read_json(run_path)
        folder = out / "runs" / key / run["final"]
        record = read_json(folder / "build.json")
        audits = {}
        for attempt in run["attempts"]:
            attempt_folder = out / "runs" / key / attempt["folder"]
            audits[attempt["folder"]] = (audit_transcript(attempt_folder / "transcript.jsonl",
                                                          read_json(attempt_folder / "build.json"), prereg)
                                          if reaudit else read_json(attempt_folder / "audit.json"))
        audit = audits[run["final"]]
        texts.update(record["texts"])
        task["domain"].update(record["domain"])
        cell["kept_texts"].update(record["kept"])
        cell["opened_texts"].update(audit["opened_texts"])
        cell["surfaced_texts"].update(audit.get("surfaced_texts", []))
        cell["system_prompt_texts"].update(audit["system_prompt_texts"])
        for attempt in run["attempts"]:
            seen = audits[attempt["folder"]]
            leaked = seen["leaked"] if reaudit else attempt["leaked"]
            if leaked or seen["git_history"]:
                leaks.append({"run": key, "attempt": attempt["folder"], "leaked": leaked,
                              "scored": attempt["folder"] == run["final"],
                              "outside_access": seen["outside_access"], "network_fetch": seen["network_fetch"],
                              "git_history": seen["git_history"]})
        grade = grades.get(key)
        if grade is None:
            missing.append(f"{key}: not graded ({run['status']})")
            continue
        failures = failed_items(grade, prereg)
        for name in failures:
            task["item_failures"][name] = task["item_failures"].get(name, 0) + 1
        cell["scores"].append(grade["total"])
        cell["replicates"].append({
            "replicate": item["replicate"], "score": grade["total"], "status": run["status"],
            "leaked": audit["leaked"] if reaudit else run["leaked"], "automatic": grade["automatic"]["items"],
            "judge": grade["judge"]["items"], "failed_items": failures})
    return tasks, texts, missing, leaks


def report(out, reaudit=False, dest=None):
    out = Path(out).resolve()
    matrix, prereg = read_json(out / "matrix.json"), read_json(out / "prereg.json")
    judge = read_json(out / "judge.json") if (out / "judge.json").is_file() else {}
    tasks, texts, missing, leaks = collect(out, matrix, prereg, reaudit)
    verdict = None
    if not missing:
        verdict = evaluate(prereg, {name: {
            "scores": {condition: cell["scores"] for condition, cell in task["conditions"].items()},
            "domain": sorted(task["domain"]),
            "opened": set().union(*(task["conditions"][c]["opened_texts"] for c in ("A", "B"))),
            "item_failures": task["item_failures"],
        } for name, task in tasks.items()}, texts)

    opened, surfaced, kept = set(), set(), set()
    for task in tasks.values():
        task["domain"] = sorted(task["domain"])
        for cell in task["conditions"].values():
            opened.update(cell["opened_texts"])
            surfaced.update(cell["surfaced_texts"])
            kept.update(cell["kept_texts"])
            cell["never_opened"] = sorted(cell["kept_texts"] - cell["opened_texts"] - cell["surfaced_texts"])
            cell["search_only"] = sorted(cell["surfaced_texts"] - cell["opened_texts"])
            cell["kept_texts"] = sorted(cell["kept_texts"])
            cell["opened_texts"] = sorted(cell["opened_texts"])
            cell["surfaced_texts"] = sorted(cell["surfaced_texts"])
            cell["system_prompt_texts"] = sorted(cell["system_prompt_texts"])
            cell["median"] = median(cell["scores"]) if cell["scores"] else None
    card = {
        "complete": not missing, "missing": missing, "seed": matrix["seed"],
        "eval_commit": matrix["settings"]["eval_commit"],
        "versions": {"agent": matrix["settings"]["agent_version"], "judge": judge.get("version")},
        "models": {"run": matrix["settings"]["model"], "judge": judge.get("model")},
        "tasks": tasks, "verdict": verdict, "reaudited": reaudit,
        "never_opened": sorted(kept - opened - surfaced), "leaks": leaks,
    }
    dest = Path(dest).resolve() if dest else out
    dest.mkdir(parents=True, exist_ok=True)
    write_json(dest / "scorecard.json", card)
    (dest / "scorecard.md").write_text(markdown(card), encoding="utf-8")
    prune = verdict["prune"] if verdict else []
    (dest / "prune-list.txt").write_text("".join(f"{path}\n" for path in prune), encoding="utf-8")
    print(f"report written to {dest / 'scorecard.md'}; {len(prune)} texts to prune")
    if missing:
        print("incomplete: the prune rule was not applied")
    return 1 if missing else 0


def markdown(card):
    def listing(values):
        return [f"- {value}" for value in values] or ["- 없음"]

    lines = ["# 문서 ablation 점수표", ""]
    if card["reaudited"]:
        lines += ["기록된 transcript와 작업 공간 목록으로 감사를 다시 계산했다.", ""]
    lines += [
             f"- 평가 커밋: {card['eval_commit']}", f"- 순서 씨앗: {card['seed']}",
             f"- 실행: {card['models']['run']} ({card['versions']['agent']})",
             f"- 판정: {card['models']['judge']} ({card['versions']['judge']})",
             "", "## 점수", "", "| 과제 | 조건 | 복제 점수 | 중앙값 |", "|---|---|---|---|"]
    for name, task in card["tasks"].items():
        for condition, cell in sorted(task["conditions"].items()):
            scores = ", ".join(f"{score:.2f}" for score in cell["scores"])
            middle = "-" if cell["median"] is None else f"{cell['median']:.2f}"
            lines.append(f"| {name} | {condition} | {scores} | {middle} |")
    verdict = card["verdict"]
    lines += ["", "## 사전 등록 규칙 판정", ""]
    if verdict is None:
        lines += ["복제가 모자라 규칙을 적용하지 않았다.", *listing(card["missing"])]
    else:
        for name, values in verdict["medians"].items():
            lines.append(f"- {name}: A-B {values['A'] - values['B']:+.2f}, B-C {values['B'] - values['C']:+.2f}, "
                         f"pass_B {'예' if verdict['pass_B'][name] else '아니오'}")
        for title, key in (("지울 글", "prune"), ("남길 영역 글", "kept"), ("평가 안 됨", "unevaluated")):
            lines += ["", f"### {title}", "", *listing(verdict[key])]
        lines += ["", "### 덧붙인 글이 해침", "", *listing(
            f"{item['task']} {item['comparison']} {item['delta']:+.2f}" for item in verdict["harm"])]
        lines += ["", "### 반복 실패", "", *listing(
            f"{item['task']} {item['item']} {item['count']}회" for item in verdict["repeated_failures"])]
    lines += ["", "## 도구로 연 글", ""]
    for name, task in card["tasks"].items():
        lines.append(f"- {name} 영역 글: {', '.join(task['domain']) or '없음'}")
        for condition, cell in sorted(task["conditions"].items()):
            lines.append(f"- {name} {condition} 연 글: {', '.join(cell['opened_texts']) or '없음'} "
                         f"(시스템 프롬프트: {', '.join(cell['system_prompt_texts']) or '없음'})")
            lines.append(f"- {name} {condition} 검색에 걸린 글: {', '.join(cell['surfaced_texts']) or '없음'}")
            lines.append(f"- {name} {condition} 한 번도 안 열린 글: {', '.join(cell['never_opened']) or '없음'}")
            lines.append(f"- {name} {condition} 검색에만 걸린 글: {', '.join(cell['search_only']) or '없음'}")
    lines += ["", "## 한 번도 안 열린 글", "", *listing(card["never_opened"]), "", "## 누수와 이력 조회", ""]
    lines += listing(
        f"{item['run']} {item['attempt']}: {'누수' if item['leaked'] else '이력 조회'}"
        f"{'' if item['scored'] else ' (버림)'}, 밖 경로 {len(item['outside_access'])}, "
        f"네트워크 {len(item['network_fetch'])}, 이력 {len(item['git_history'])}" for item in card["leaks"])
    return "\n".join(lines) + "\n"
