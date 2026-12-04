"""Read a stream-json transcript and report what the agent actually opened."""
import fnmatch
import json
import os
import re
import shlex
from pathlib import Path

SYSTEM_PREFIXES = ("/dev", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/proc", "/etc")
HISTORY_COMMANDS = {"log", "show", "reflog", "blame", "rev-list", "cat-file", "for-each-ref", "whatchanged"}
REMOTE_COMMANDS = {"clone", "fetch", "pull", "ls-remote"}
NOT_READING = {"ls", "find", "stat", "test", "[", "echo", "printf", "mkdir", "rm", "touch", "git", "cd", "wc", "du", "tree"}
SEARCHING = {"grep", "egrep", "fgrep", "rg"}
REDIRECTS = {">", ">>", "&>", ">|"}
LOCAL_URL = re.compile(r"^[a-z]+://(localhost|127\.|0\.0\.0\.0|\[::1\])")
EMBEDDED_PATH = re.compile(r"(?<![\w.$}:/])/(?:home|root|tmp|mnt|srv|opt|var)/[^\s'\"(),;:<>|]*")
RESULT_LINE = re.compile(r"^([^\s:]+\.md)(?::|-\d+-)", re.M)
HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1([^\n]*)\n.*?^\s*\2\s*$", re.M | re.S)


def segments(command):
    """Split a shell command into simple command token lists; "(" and ")" mark subshells."""
    command = HEREDOC.sub(r"\3", command).replace("\\\n", " ")
    try:
        lexer = shlex.shlex(command, posix=True, punctuation_chars="();<>|&\n")
        lexer.whitespace = " \t\r"
        lexer.whitespace_split = True
        lexer.commenters = ""
        tokens = list(lexer)
    except ValueError:
        tokens = command.replace("\n", " ; ").split()
    current = []
    for token in tokens:
        if token and set(token) <= set("();|&\n"):
            if current:
                yield current
            current = []
            yield from ([char] for char in token if char in "()")
        else:
            current.append(token)
    if current:
        yield current


def program_of(tokens):
    for index, token in enumerate(tokens):
        if not re.match(r"^\w+=", token) and token not in ("env", "timeout", "sudo", "nohup", "time") \
                and not token.isdigit():
            return os.path.basename(token), tokens[index + 1:]
    return "", []


def git_subcommand(arguments):
    skip = False
    for token in arguments:
        if skip:
            skip = False
        elif token in ("-C", "-c"):
            skip = True
        elif not token.startswith("-"):
            return token
    return ""


class Audit:
    def __init__(self, workspace, texts):
        self.root = os.path.normpath(str(workspace))
        self.sandbox = os.path.dirname(self.root)
        self.claude_workspace = re.sub(r"[^a-zA-Z0-9-]", "-", self.root)
        self.texts = set(texts)
        self.opened = set()
        self.surfaced = set()
        self.outside = []
        self.history = []
        self.network = []
        self.temporary = set()
        self.searches = {}
        self.cwd = self.root

    def resolve(self, path, cwd):
        if path.startswith("$HOME"):
            path = "~" + path[len("$HOME"):]
        if path == "~" or path.startswith("~/"):
            return os.path.normpath(os.path.join(os.path.dirname(self.root), "home", path[2:]))
        return os.path.normpath(os.path.join(cwd, path))

    def relative(self, absolute):
        return absolute[len(self.root) + 1:] if absolute.startswith(self.root + "/") else None

    def check_outside(self, tool, absolute):
        if absolute == self.sandbox or absolute.startswith(self.sandbox + "/"):
            return
        if any(absolute == prefix or absolute.startswith(prefix + "/") for prefix in SYSTEM_PREFIXES):
            return
        if absolute.startswith("/tmp/"):
            match = re.match(r"^/tmp/claude-\d+/([^/]+)(?:/|$)", absolute)
            if not match or not match.group(1).startswith("-") or any(char in match.group(1) for char in "*?["):
                self.temporary.add(absolute)
                return
            if match.group(1) == self.claude_workspace:
                return
        entry = {"tool": tool, "path": absolute}
        if entry not in self.outside:
            self.outside.append(entry)

    def open_text(self, absolute):
        relative = self.relative(absolute)
        if relative in self.texts:
            self.opened.add(relative)
        elif relative and any(mark in relative for mark in "*?["):
            parts = relative.split("/")
            self.opened.update(text for text in self.texts
                               if len(text.split("/")) == len(parts)
                               and all(fnmatch.fnmatchcase(part, pattern)
                                       for part, pattern in zip(text.split("/"), parts)))

    def tool(self, identifier, name, data):
        if name in ("Read", "Edit", "Write", "MultiEdit", "NotebookEdit"):
            path = data.get("file_path") or data.get("notebook_path")
            if path:
                absolute = self.resolve(path, self.root)
                self.check_outside(name, absolute)
                self.open_text(absolute)
        elif name in ("Grep", "Glob"):
            base = self.resolve(data.get("path") or ".", self.root)
            self.check_outside(name, base)
            if name == "Glob":
                pattern = data.get("pattern", "")
                if pattern.startswith(("/", "~", "..")):
                    self.check_outside(name, self.resolve(pattern.split("*")[0] or "/", base))
                return
            self.open_text(base)
            self.searches[identifier] = [base, self.root]
        elif name == "Bash":
            self.bash(identifier, data.get("command", ""))
        elif name in ("WebFetch", "WebSearch"):
            self.network.append(f"{name} {data.get('url') or data.get('query') or ''}".strip())

    def bash(self, identifier, command):
        cwd, outer = self.cwd, []
        for tokens in segments(command):
            if tokens == ["("]:
                outer.append(cwd)
                continue
            if tokens == [")"]:
                cwd = outer.pop() if outer else cwd
                continue
            program, arguments = program_of(tokens)
            text = " ".join(tokens)
            if program == "cd":
                target = self.resolve(arguments[0] if arguments else "~", cwd)
                self.check_outside("Bash", target)
                cwd = target
                continue
            self.searches.setdefault(identifier, [self.root]).insert(0, cwd)
            if program == "git":
                subcommand = git_subcommand(arguments)
                if subcommand in HISTORY_COMMANDS or (subcommand == "branch" and "-a" in arguments):
                    self.history.append(text)
                if subcommand in REMOTE_COMMANDS:
                    self.network.append(text)
            urls = [token for token in tokens if re.match(r"^[a-z+]+://", token)]
            if (program in ("curl", "wget") and any(not LOCAL_URL.match(url) for url in urls)) or program == "gh":
                self.network.append(text)
            self.paths(program, arguments, cwd)
        # The agent shell returns to the workspace when a command leaves it.
        self.cwd = cwd if cwd == self.root or self.relative(cwd) is not None else self.root

    def paths(self, program, arguments, cwd):
        writing = False
        for token in arguments:
            if token in REDIRECTS or token == ">&":
                writing = True
                continue
            is_target, writing = writing or program in ("tee", "mkdir"), False
            if re.match(r"^[a-z+]+://", token):
                continue
            if token.startswith("-") and "=" in token:
                continue
            value = token.split("=", 1)[1] if re.match(r"^-{0,2}[\w.-]+=", token) else token
            is_target = is_target or token.startswith("of=")
            if any(char.isspace() for char in value):
                for found in EMBEDDED_PATH.findall(value):
                    self.check_outside("Bash", os.path.normpath(found))
                continue
            if value.startswith(("/", "~", "$HOME")) or value == ".." or "../" in value:
                absolute = self.resolve(value, cwd)
                top = "/" + absolute.lstrip("/").split("/")[0]
                if absolute == "/" and program not in (SEARCHING | {"find", "ls", "du", "tree"}):
                    continue
                if not os.path.exists(top) and self.relative(absolute) is None:
                    continue
                self.check_outside("Bash", absolute)
            else:
                absolute = self.resolve(value, cwd)
            if (not is_target and program not in NOT_READING and not value.startswith("-")
                    and not (program in SEARCHING and any(mark in value for mark in "*?["))):
                self.open_text(absolute)

    def result(self, identifier, content):
        bases = self.searches.get(identifier)
        if not bases:
            return
        if isinstance(content, list):
            content = "\n".join(block.get("text", "") for block in content if isinstance(block, dict))
        for found in RESULT_LINE.findall(content or ""):
            for base in bases:
                relative = self.relative(self.resolve(found, base))
                if relative in self.texts:
                    self.surfaced.add(relative)


def audit_events(lines, workspace, texts, autoload, leak_kinds):
    audit = Audit(workspace, texts)
    init, outcome = None, None
    for line in lines:
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("type") == "system" and event.get("subtype") == "init":
            init = {key: event.get(key) for key in
                    ("cwd", "mcp_servers", "tools", "skills", "plugins", "slash_commands", "memory_paths")}
        if event.get("type") == "result":
            outcome = {"subtype": event.get("subtype"), "is_error": bool(event.get("is_error"))}
        content = (event.get("message") or {}).get("content")
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use":
                audit.tool(block.get("id"), block.get("name"), block.get("input") or {})
            elif block.get("type") == "tool_result":
                audit.result(block.get("tool_use_id"), block.get("content"))
    if init and init.get("mcp_servers"):
        audit.outside.append({"tool": "init", "path": "mcp servers were loaded"})
    report = {
        "init": init, "result": outcome, "system_prompt_texts": sorted(autoload),
        "opened_texts": sorted(audit.opened), "surfaced_texts": sorted(audit.surfaced),
        "outside_access": audit.outside, "temporary_paths": sorted(audit.temporary),
        "git_history": audit.history, "network_fetch": audit.network,
    }
    report["leaked"] = any(report[kind] for kind in leak_kinds)
    return report


def audit_transcript(transcript, record, prereg):
    with open(transcript, encoding="utf-8", errors="replace") as handle:
        return audit_events(handle, record["workspace"], record["kept"], record["autoload"],
                            prereg["leak_policy"]["leak_kinds"])
