"""Overflow: which other machine a queued task could start on while this one is too busy (machine.overflow_to,
machine.overflow_after, tasks.overflow: docs/settings.md). Only the decision: pick() moves and starts nothing.

Only this machine's own load sends a task away, never a plan or quota limit (docs/agents-and-terms.md). Another
machine is asked in one look through its herdr-core link (`hc exec`); an agent there is only looked up as a program,
never run, and its sign-in and settings are never read."""

import os
import pkgutil
import re

from .base import Fail, git, now
from .github import remote_of
from .launch import current_base
from .machines import _remote_python, connected_machines
from .settings import CLI_NAMES, agent_key, machine_limits, overflow_after, overflow_on, overflow_to, read_settings, worker_pick

# On a task that was moved to another machine once: it never moves again. Whoever moves one sets it on the copy there.
MOVED = "overflowed"
LOOK_S = 60  # one machine's look, a fetch included

# Runs on the other machine: {hold} when it is too busy, else {folder, commit, cli}. folder: the first of the given ones
# that is this repo (it has the commit, else the same remote, asked for just that commit: no branch there changes).
LOOK = r"""
import json, os, re, subprocess, sys
d = json.load(sys.stdin)
m = {"__name__": "machine"}
exec(d["machine"], m)
try:
    hold = m["hold_reason"](m["sample"](), d["limits"])
except Exception as e:
    hold = "load can't be read (%s)" % e
if hold:
    print(json.dumps({"hold": hold}))
    sys.exit()
ENV = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}
ENV.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
def git(cwd, *a):
    try:
        r = subprocess.run(["git", "-C", cwd, *a], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           universal_newlines=True, env=ENV, timeout=20)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout.strip() if r.returncode == 0 else None
exec(d["same_remote"])
has = lambda f: git(f, "cat-file", "-e", d["commit"] + "^{commit}") is not None
tops = []
for f in d["folders"]:
    f = os.path.realpath(os.path.expanduser(f))
    if f not in tops and os.path.isdir(f) and git(f, "rev-parse", "--show-toplevel") == f:
        tops.append(f)
folder, commit = next((f for f in tops if has(f)), None), True
if not folder:
    commit = False
    for f in tops:
        name = next((r for r in (git(f, "remote") or "").split() if d["remote"] and remote_id(git(f, "remote", "get-url", r)) == d["remote"]), None)
        if name:
            folder = folder or f
            git(f, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", name, d["commit"])
            if has(f):
                folder, commit = f, True
                break
def cli(name):
    if m["which"](name):
        return True
    sh = os.environ.get("SHELL") or "/bin/sh"  # as the person's own shell finds it (nvm, mise)
    try:
        r = subprocess.run([sh, "-lic" if sys.platform == "darwin" else "-ic", "command -v " + name], stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return False
    return r.returncode == 0 and bool(r.stdout.strip())
print(json.dumps({"folder": folder, "commit": commit, "cli": bool(folder and commit) and cli(d["cli"])}))
"""

# A remote as host/path, so SSH and HTTPS forms of one match; a password in its URL is left out. Used on both machines.
SAME_REMOTE = r"""
def remote_id(url):
    u = re.sub(r"^[a-z][a-z0-9+.-]*://", "", (url or "").strip(), flags=re.I)
    u = re.sub(r"^[^/]*@", "", u)
    u = re.sub(r"^([^/:]+):(?:\d+/)?/*", r"\1/", u)
    host, slash, path = re.sub(r"(\.git)?/*$", "", u).partition("/")
    return host.lower() + slash + path
"""
exec(SAME_REMOTE)


def no(code, why, machine=None):
    return {"machine": machine, "code": code, "why": why}


def pick(s, task, at=None):
    """Where a queued task could start instead: (machine, folder there), the first of machine.overflow_to that fits.
    None fits: a list of {machine, code, why}, one per machine, or one with machine None when the task itself stays."""
    stays = stay_reason(s, task, now() if at is None else at)
    if stays:
        return [stays]
    names = overflow_to()
    if not names:
        return [no("no-machines", "No machine is set to take tasks from this one.")]
    folder = s.loc["folder"]
    commit = base_commit(folder, task)
    if not commit:
        return [no("no-commit", "The commit it would start from can't be found here.")]
    worker = worker_pick(s, task, task.get("space"))
    argv = (task.get("queue") or {}).get("argv") or worker.get("argv") or [worker.get("agent")]
    cli = agent_key([str(a) for a in argv])
    if cli not in CLI_NAMES:
        return [no("no-agent", f"{cli} can't be started by itself.")]
    links = {m.get("name"): m for m in connected_machines()}
    out = []
    for name in names:
        got = look(name, links.get(name), folder, commit, cli)
        if isinstance(got, str):
            return name, got
        out.append(got)
    return out


def stay_reason(s, task, at):
    """Why the task stays here whatever the other machines say, or None."""
    if not overflow_on(s.loc["folder"]):
        return no("off", "Overflow isn't on for this repo.")
    if task.get(MOVED):
        return no("moved", "It was already moved from another machine once.")
    if task.get("state") != "queued":
        return no("not-queued", "It isn't waiting to start.")
    # Before "started": a task its plan stopped says so
    if task.get("stopped_by") == "limit" or provider_paused(s, task):
        return no("plan-limit", "Its agent's provider stopped it. Another machine is no way around that.")
    if task.get("worktree") or task.get("start") or task.get("agents"):
        return no("started", "It has already started here.")
    if s.loc.get("kind") != "repo" or task.get("mode") != "worktree":
        return no("in-folder", "It works in the folder itself, not in a worktree of its own.")
    if not task.get("held"):
        return no("not-held", "This machine isn't holding it.")
    if at - (task.get("held_at") or at) < overflow_after() * 1000:
        return no("too-soon", "This machine hasn't held it for long enough yet.")
    return None


def provider_paused(s, task):
    """Whether it is a run of a schedule paused by a provider's limit or refusal (tick.pause_restricted_schedule)."""
    return bool(task.get("automation")) and any(
        a.get("id") == task["automation"] and a.get("paused") and (a.get("last_error") or {}).get("kind") == "provider"
        for a in s.data.get("automations") or [])


def base_commit(folder, task):
    """The commit its worktree would start from here (as launch's worktree: its own base, else the folder's branch)."""
    base = task.get("base") if task.get("base_set") else current_base(folder)
    for ref in (base, f"{remote_of(folder)}/{base}"):
        ok, sha, _ = git(folder, "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}")
        if ok and sha:
            return sha
    return None


def folders_there(folder, machine):
    """Where the repo may be on that machine, likeliest first: the repos the settings know there ("<machine>:<folder>",
    one that turned overflow off left out), those with this repo's folder name first, then the same path as here."""
    repos = read_settings().get("repos")
    repos = repos if isinstance(repos, dict) else {}
    known = {k[len(machine) + 1:]: v for k, v in repos.items() if k.startswith(machine + ":")}
    off = {f for f, v in known.items() if isinstance(v, dict) and (v.get("tasks") or {}).get("overflow") is False}
    home = os.path.expanduser("~")
    same = [f"~{folder[len(home):]}"] if folder.startswith(home + os.sep) else []
    names = sorted(known, key=lambda f: os.path.basename(f) != os.path.basename(folder))
    return [f for f in [*names, *same, folder] if f not in off]


def look(machine, link, folder, commit, cli):
    """The repo's folder on that machine when the task could start there now, else why not (no())."""
    if not link:
        return no("not-linked", f"{machine} isn't linked to this machine.", machine)
    if link.get("state") != "connected":
        return no("unreachable", f"{machine} can't be reached.", machine)
    ok, url, _ = git(folder, "remote", "get-url", remote_of(folder))
    try:
        got = _remote_python(machine, LOOK, {
            "machine": pkgutil.get_data(__package__, "machine.py").decode(), "limits": machine_limits(machine),
            "folders": folders_there(folder, machine), "commit": commit, "cli": cli,
            "remote": remote_id(url) if ok else "", "same_remote": SAME_REMOTE}, timeout=LOOK_S)
    except Fail as e:
        return no("unreachable", f"{machine} didn't answer: {e}", machine)
    if got.get("hold"):
        return no("busy", f"{machine}'s {got['hold']}.", machine)
    if not got.get("folder"):
        return no("no-repo", f"This repo isn't on {machine}.", machine)
    if not got.get("commit"):
        return no("no-commit", f"The repo on {machine} doesn't have the commit it starts from and couldn't fetch it.", machine)
    if not got.get("cli"):
        return no("no-agent", f"{CLI_NAMES[cli]} isn't installed on {machine}.", machine)
    return got["folder"]
