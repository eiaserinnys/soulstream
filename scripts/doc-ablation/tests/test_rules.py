import json
import unittest

from ablation.rules import evaluate

from .fixture import HARNESS

TEXTS = ["AGENTS.md", "CLAUDE.md", "docs/design.md", "docs/pathmaps/used.md", "docs/pathmaps/unused.md",
         "docs/pathmaps/loose.md", "one/README.md", "two/README.md", "docs/pathmaps/failed.md"]


def task(a, b, c, domain, opened, failures=None):
    return {"scores": {"A": a, "B": b, "C": c}, "domain": domain, "opened": opened,
            "item_failures": failures or {}}


class RuleTest(unittest.TestCase):
    def test_preregistered_prune_rules(self):
        prereg = json.loads((HARNESS / "prereg.json").read_text())
        verdict = evaluate(prereg, {
            "win": task([8, 7, 9], [7, 8, 9], [6, 2, 6],
                        ["docs/pathmaps/used.md", "docs/pathmaps/unused.md"], ["docs/pathmaps/used.md"],
                        {"probes": 2, "scope": 1}),
            "lose": task([9, 9, 9], [5, 5, 5], [8, 8, 8],
                         ["docs/pathmaps/failed.md", "one/README.md"],
                         ["docs/pathmaps/failed.md", "one/README.md"]),
        }, TEXTS)
        self.assertEqual({"win": True, "lose": False}, verdict["pass_B"])
        # rule (1): domain texts survive only when opened in a passing task
        # rule (2): categories seen in a domain set stay unevaluated while any task passes
        self.assertEqual(["docs/pathmaps/failed.md", "docs/pathmaps/unused.md", "one/README.md"], verdict["prune"])
        self.assertEqual(["docs/design.md", "docs/pathmaps/loose.md", "two/README.md"], verdict["unevaluated"])
        self.assertEqual(["docs/pathmaps/used.md"], verdict["kept"])
        self.assertEqual([("lose", "B-C", -3)],
                         [(h["task"], h["comparison"], h["delta"]) for h in verdict["harm"]])
        self.assertEqual([{"task": "win", "item": "probes", "count": 2}], verdict["repeated_failures"])

    def test_categories_are_pruned_when_no_task_passes(self):
        prereg = json.loads((HARNESS / "prereg.json").read_text())
        verdict = evaluate(prereg, {
            "lose": task([9, 9, 9], [6, 6, 6], [5, 5, 5],
                         ["docs/pathmaps/failed.md", "one/README.md"], []),
        }, TEXTS)
        self.assertEqual(["docs/pathmaps/failed.md", "docs/pathmaps/loose.md", "docs/pathmaps/unused.md",
                          "docs/pathmaps/used.md", "one/README.md", "two/README.md"], verdict["prune"])
        self.assertEqual(["docs/design.md"], verdict["unevaluated"])
        self.assertEqual([], verdict["harm"])
