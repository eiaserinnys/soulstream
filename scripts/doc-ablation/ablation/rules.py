"""The preregistered prune rule. It only reads prereg.json, scores, domain sets and opened texts."""
from statistics import median

from .common import matches


def category(path, corpus):
    for name, patterns in corpus["categories"].items():
        if matches(path, patterns):
            return name
    return corpus["default_category"]


def evaluate(prereg, tasks, texts):
    rule, corpus = prereg["prune_rule"], prereg["corpus"]
    medians = {task: {condition: median(scores) for condition, scores in data["scores"].items()}
               for task, data in tasks.items()}
    passed = {task: values["B"] - values["C"] >= rule["min_gain"] for task, values in medians.items()}

    domain = {path for data in tasks.values() for path in data["domain"]} - set(corpus["root"])
    kept = {path for path in domain if any(
        passed[task] and path in data["domain"] and path in data["opened"] for task, data in tasks.items())}
    prune, unevaluated = domain - kept, set()
    groups = {category(path, corpus) for path in domain}
    for path in set(texts) - domain - set(corpus["root"]):
        if category(path, corpus) in groups and not any(passed.values()):
            prune.add(path)
        else:
            unevaluated.add(path)

    harm = [{"task": task, "comparison": f"{high}-{low}", "delta": values[high] - values[low]}
            for task, values in medians.items() for high, low in (("A", "B"), ("B", "C"))
            if values[high] - values[low] <= rule["harm_delta"]]
    repeated = [{"task": task, "item": item, "count": count}
                for task, data in tasks.items() for item, count in sorted(data["item_failures"].items())
                if count >= rule["repeated_failure_count"]]
    return {"medians": medians, "pass_B": passed, "prune": sorted(prune), "kept": sorted(kept),
            "unevaluated": sorted(unevaluated), "harm": harm, "repeated_failures": repeated}
