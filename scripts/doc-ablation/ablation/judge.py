"""Blind judging of a diff by a separate headless model."""
import json
import re
import subprocess
import tempfile
from pathlib import Path

from .common import HarnessError, clean_environment, is_text_under_test, isolated_home

MEMO_SUFFIXES = (".md", ".txt", ".log", ".patch", ".diff", ".orig", ".rej", ".jsonl", ".bak")
JUDGE_TIMEOUT = 900


def blind_diff(patch, corpus, markers):
    """Drop condition-revealing texts, memos and run records; strip hashes and run markers."""
    kept = []
    for section in re.split(r"(?m)^(?=diff --git )", patch):
        header = re.match(r"diff --git a/(.+) b/(.+)\n", section)
        if not header:
            continue
        path = header.group(2)
        added = re.search(r"(?m)^new file mode", section.split("\n@@", 1)[0])
        if is_text_under_test(path, corpus) or path.startswith(".local/") or (added and path.endswith(MEMO_SUFFIXES)):
            continue
        kept.append(re.sub(r"(?m)^index .*\n", "", section))
    text = "".join(kept)
    for marker in sorted(set(markers), key=len, reverse=True):
        if re.fullmatch(r"[0-9a-f]{40}", marker):
            text = re.sub(rf"{marker[:7]}[0-9a-f]*", "<removed>", text)
        else:
            text = text.replace(marker, "<removed>")
    return re.sub(r"\b[0-9a-f]{40}\b", "<removed>", text)


def judge_prompt(task, rubric, change):
    questions = "\n".join(f"- {name} (0 to 1): {item['question']}" for name, item in rubric.items())
    instruction = "\n".join(task["instruction"])
    return (
        "You are grading one code change. Judge only what is shown below. Do not run commands or read files.\n\n"
        f"## Task given to the author\n{instruction}\n\n## Rubric\n{questions}\n"
        "Give each item a number from 0 to 1 and a short rationale.\n\n"
        f"## Change\n```diff\n{change or '(no changes)'}\n```\n"
    )


def answer_schema(rubric):
    properties = {name: {"type": "number", "minimum": 0, "maximum": 1} for name in rubric}
    properties["rationale"] = {"type": "string"}
    return {"type": "object", "properties": properties, "required": list(properties), "additionalProperties": False}


def judge_change(binary, model, codex_auth, task, prereg, patch, markers, destination):
    rubric = prereg["rubric"]["judge"]
    change = blind_diff(patch, prereg["corpus"], markers)
    (destination / "blind.patch").write_text(change, encoding="utf-8")
    prompt = judge_prompt(task, rubric, change)
    with tempfile.TemporaryDirectory(prefix="judge-") as temporary:
        root = Path(temporary)
        for name in ("home", "codex", "empty", "io"):
            (root / name).mkdir()
        isolated_home(root / "codex", "auth.json", codex_auth)
        schema, answer = root / "io" / "schema.json", root / "io" / "answer.json"
        schema.write_text(json.dumps(answer_schema(rubric)))
        command = [str(binary), "exec", "--json", "--ignore-user-config", "--ignore-rules", "--ephemeral",
                   "--skip-git-repo-check", "--sandbox", "read-only", "-m", model,
                   "--output-schema", str(schema), "-o", str(answer), "-C", str(root / "empty"), "-"]
        environment = dict(clean_environment(root / "home"), CODEX_HOME=str(root / "codex"))
        try:
            done = subprocess.run(command, cwd=root / "empty", env=environment, input=prompt,
                                  capture_output=True, text=True, timeout=JUDGE_TIMEOUT)
        except subprocess.TimeoutExpired as error:
            raise HarnessError(f"judge timed out after {JUDGE_TIMEOUT} seconds") from error
        (destination / "judge.log").write_text(done.stdout + done.stderr, encoding="utf-8")
        if done.returncode != 0 or not answer.is_file():
            raise HarnessError(f"judge failed with exit code {done.returncode}; see {destination / 'judge.log'}")
        try:
            verdict = json.loads(answer.read_text())
            items = {name: min(1.0, max(0.0, float(verdict[name]))) * rubric[name]["points"] for name in rubric}
        except (ValueError, KeyError, TypeError) as error:
            raise HarnessError(f"judge answer does not follow the schema: {error}") from error
    return {"items": items, "rationale": verdict.get("rationale", "")}
