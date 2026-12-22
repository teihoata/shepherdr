"""Overflow: a queued task starts on another machine while this one is too busy (machine.overflow_to,
machine.overflow_after, tasks.overflow: docs/settings.md). pick() decides; turn(), the queue's one call (tick.py), sends
the task there once and follows it.

What the task here keeps ("overflow"): {from, tried: {machine: {code, why, at}}} while no machine fits; {from, to, folder,
key, asked, unsure} while it is on its way; {from, to, folder, ref, state, checked} once it is there. It stays queued here,
never starting, until the one there is done, so what comes after it waits for the real work. core/machines.js says it.

Only this machine's own load sends a task away, never a plan or quota limit (docs/agents-and-terms.md). Another
machine is asked in one look through its herdr-core link (`hc exec`); an agent there is only looked up as a program,
never run, and its sign-in and settings are never read."""

import json
import os
import pkgutil
import re
import secrets

from .base import Fail, git, now
from .github import released, remote_of
from .launch import base_ref, core_spaces, current_base, everything_of, set_branch, space_for_folder, spaces_there
from .machines import _remote_python, connected_machines
from .queues import EXT_EVERY, ext_state, machine_hold
from .settings import (
    CLI_NAMES, SPEEDS, agent_key, machine_limits, machine_name, notes, overflow_after, overflow_on, overflow_to, read_settings, settings_for,
    several_reviewers, worker_argv, worker_pick, worktrees_on)

# On a task that was moved to another machine once: it never moves again. Whoever moves one sets it on the copy there.
MOVED = "overflowed"
LOOK_S = 60  # one machine's look, a fetch included
LOOK_EVERY = 60000  # a machine that couldn't take a task is asked again about it after this (ms)
ASK_EVERY = 30000  # a machine that didn't say whether it took a task is asked again after this (ms)
QUIET = ("off", "too-soon", "not-held", "not-queued", "started")  # why it stays, not worth a word on its row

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
folder, commit = None, False
for f in tops:
    if not has(f):
        name = next((r for r in (git(f, "remote") or "").split() if d["remote"] and remote_id(git(f, "remote", "get-url", r)) == d["remote"]), None)
        if not name:
            continue  # another repo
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


def pick(s, task, at=None, budget=None, skip=()):
    """Where a queued task could start instead: (machine, folder there), the first of machine.overflow_to that fits.
    None fits: a list of {machine, code, why}, one per machine, or one with machine None when the task itself stays.
    skip: machines not to ask now. budget: [other machines asked this pass, at most], one kept for the move itself."""
    stays = stay_reason(s, task, now() if at is None else at)
    if stays:
        return [stays]
    names = overflow_to()
    if not names:
        return [no("no-machines", "No machine is set to take tasks from this one.")]
    names = [n for n in names if n not in skip]
    if not names or (budget is not None and budget[0] <= 1):
        return []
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
        if budget is not None and (links.get(name) or {}).get("state") == "connected":
            if budget[0] <= 1:
                break
            budget[0] -= 1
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


# ---- the move -----------------------------------------------------------------------------------

def turn(s, t, held, budget, report, at):
    """A queued task's overflow, once a pass (tick.py): follows one that moved, else moves one this machine has held for
    long enough. True: it is there, or may be, so it never starts here. budget: other machines asked this pass."""
    if not (t.get("overflow") or {}).get("to"):
        got = choose(s, t, budget, at) if held else None
        if t.get("state") != "queued" or not listed(s, t):
            return True  # started, changed or removed while the other machines were asked
        if not isinstance(got, tuple):
            if got != t.get("overflow"):
                t.update(overflow=got)
                if not got:
                    t.pop("overflow")
                s.dirty = True
            return False
        t["overflow"] = {"from": machine_name(), "to": got[0], "folder": got[1], "key": secrets.token_hex(8)}
    if t["overflow"].get("ref"):
        follow(s, t, budget, report, at)
    else:
        send(s, t, budget, report, at)
    return t.get("state") != "queued" or bool((t.get("overflow") or {}).get("to"))


def listed(s, t):
    return any(x is t for x in s.data["tasks"])


def choose(s, t, budget, at):
    """(machine, folder there) for a held task, else what its "overflow" says now (None: nothing worth a word)."""
    stays = stay_reason(s, t, at)
    if not stays and t.get("automation"):
        # Its schedule pauses when a provider refuses a run (tick.pause_restricted_schedule): only a run here tells it
        stays = no("schedule", "A schedule's runs stay on its machine.")
    if stays:
        return None if stays["code"] in QUIET else {"from": machine_name(), "stays": {k: stays[k] for k in ("code", "why")}}
    tried = {m: x for m, x in ((t.get("overflow") or {}).get("tried") or {}).items() if m in overflow_to()}
    with released(s):  # a look can take a minute
        got = pick(s, json.loads(json.dumps(t)), at, budget, [m for m, x in tried.items() if at - x["at"] < LOOK_EVERY])
    if isinstance(got, tuple):
        return got
    for x in got:
        if not x["machine"]:
            return {"from": machine_name(), "stays": {k: x[k] for k in ("code", "why")}}
        tried[x["machine"]] = {"code": x["code"], "why": x["why"], "at": at}
    return {"from": machine_name(), "tried": tried} if tried else None


def send(s, t, budget, report, at):
    """Hands the task to the machine picked, under one key: asked again after a lost answer, that machine gives the task it
    already made (take()). Only a sure "it isn't there" lets the task wait here again."""
    from .cli import remote_run
    o = t["overflow"]
    if budget[0] <= 0 or at - (o.get("asked") or 0) < ASK_EVERY:
        return
    budget[0] -= 1
    was, key, to = o.get("unsure"), o["key"], o["to"]
    o.update(asked=at, unsure=True)  # saved before it goes: a tick that dies now asks again, never starts it here
    s.dirty = True
    try:
        body = json.dumps({**parcel(s, t, key), "space": space_of(to, o["folder"])})
        with released(s):
            ref, why, sure = answer(remote_run(to, ["_take", "--folder", o["folder"], "--json", "--task", body]))
    except (Fail, OSError) as e:
        ref, why, sure = None, str(e), "not sent"
    o = t.get("overflow") or {}
    if o.get("key") != key or not listed(s, t):
        return
    s.dirty = True
    if ref:
        prefix, _, n = ref.rpartition("-")
        t["overflow"] = {"from": o.get("from"), "to": to, "folder": o["folder"], "ref": ref, "prefix": prefix, "id": int(n),
                         "state": "queued", "checked": at}
        t.pop("held", None)
        t.pop("held_at", None)
        report.setdefault("moved", []).append({"ref": s.ref(t), "to": to, "there": ref})
    elif sure is True or (sure == "not sent" and not was):
        t["overflow"] = {"from": o.get("from"), "tried": {to: {"code": "refused", "why": why, "at": at}}}


def answer(r):
    """(its key there, why not, whether that is sure) from _take's run. "not sent": sure for this call only, not for an
    earlier one whose answer was lost."""
    try:
        d = json.loads(r.stdout)
    except ValueError:
        d = None
    d = d if isinstance(d, dict) else {}
    if d.get("ref"):
        return d["ref"], None, True
    if d.get("refused"):
        return None, d["refused"], True
    if r.returncode == 2 and not d:
        return None, "Its Shepherdr needs an update.", "not sent"
    if d.get("maybe") is False:
        return None, "It can't be reached.", "not sent"
    return None, d.get("error") or (r.stderr or "").strip()[-300:] or "It didn't answer.", False


def follow(s, t, budget, report, at):
    """The task there, asked now and then: done there, it is done here; removed there, it is To do here again."""
    x = dict(t["overflow"], machine=t["overflow"]["to"])
    if budget[0] <= 0 or at - x["checked"] < EXT_EVERY:
        return
    budget[0] -= 1
    try:
        with released(s):
            state = ext_state(x) or "gone"
    except Fail:
        state = None  # not reached: as it was
    o = t.get("overflow") or {}
    if o.get("ref") != x["ref"] or t.get("state") != "queued":
        return
    o["checked"] = at
    s.dirty = True
    if state in ("done", "gone"):
        for k in ("queue", "queued_at", "held", "held_at"):
            t.pop(k, None)
    if state == "done":
        t["state"], t["done_at"], o["state"] = "done", at, state
        if x.get("merged"):
            t["merged"] = True
        report.setdefault("done", []).append(t["id"])
    elif state == "gone":
        t.pop("overflow")
        t["state"], t[MOVED] = "todo", {"to": x["to"]}
    elif state:
        o["state"] = state


def refuse_moved(s, t):
    """A task that moved, or is on its way, changes and starts only there."""
    o = t.get("overflow") or {}
    if o.get("ref"):
        raise Fail(f"{s.name(t)} moved to {o['to']} because this machine was busy. Change it there: "
                   f"shepherdr-task --on {o['to']} show {o['ref']}")
    if o.get("to"):
        raise Fail(f"{s.name(t)} is on its way to {o['to']}, which hasn't answered yet, so it may have started there. Try again once it has.")


def space_of(machine, folder):
    """The space this machine keeps for that folder there, when one does (the serving machine names every machine's)."""
    link = next((m for m in connected_machines() if m.get("name") == machine), {})
    return next((x["id"] for x in spaces_there(machine, link.get("id")) if os.path.basename(folder) == os.path.basename(x["folder"].rstrip("/"))
                 and folder.endswith(x["folder"].rstrip("/").lstrip("~"))), None)


KEEP = ("prompt", "agent", "model", "effort", "speed", "perm", "flags", "reviewer", "reviewers", "reviewer_model", "reviewer_effort",
        "reviewer_speed", "pr_title", "pr_body", "pr_draft")


def parcel(s, t, key):
    """What goes to the other machine: the task and what it would run with here, spelled out, so that machine's own
    settings change neither its agent and model nor its review, merge and proof."""
    q, space = t.get("queue") or {}, (t.get("queue") or {}).get("space") or t.get("space")
    cfg = settings_for(s, space)
    k, rv = cfg["tasks"], cfg["reviewer"] or {}
    speed = lambda fast: next((w for w, v in SPEEDS.items() if v == fast), None)
    f = {x: t[x] for x in KEEP if t.get(x) is not None}
    run = worker_pick(s, t, space)
    if not q.get("custom") and run.get("agent") and not run.get("argv"):
        f.update({x: run[x] for x in ("agent", "model", "effort", "perm") if run.get(x)})
        f["flags"] = {**(f.get("flags") or {}), run["agent"]: run.get("flags") or []}
        if "fast" in run and speed(run["fast"]):
            f["speed"] = speed(run["fast"])
    rounds, sets = int(k.get("review_rounds") or 0), t.get("set") or {}
    f["set"] = {"review": "on" if rounds > 0 else "off", **({"review_rounds": rounds} if rounds > 0 else {}),
                "must_fix": k.get("must_fix") or "major", "merge": k.get("merge") or "ask", "proof": "off" if k.get("proof") is False else "on"}
    if "review_rounds" in sets and "review" not in sets:
        f["set"].pop("review")  # its own rounds say whether it is reviewed
    f["set"].update(sets)
    if not (t.get("reviewer") or t.get("reviewers")) and rv.get("agent"):
        f["reviewer"] = rv["agent"]
        if several_reviewers(rv.get("agents")):
            f["reviewers"] = several_reviewers(rv["agents"])
        for x in ("model", "effort"):
            if rv.get(x):
                f.setdefault(f"reviewer_{x}", rv[x])
        if "fast" in rv and speed(rv["fast"]):
            f.setdefault("reviewer_speed", speed(rv["fast"]))
    for which in ("start", "finish"):
        if notes(s, t, which, space):
            f[f"{which}_notes"] = notes(s, t, which, space)
    return {"key": key, "from": machine_name(), "title": t["title"], "fields": f,
            "argv": q.get("argv") or worker_argv(s, t, space), "custom": bool(q.get("custom")),
            "base": t.get("base") if t.get("base_set") else current_base(s.loc["folder"]),
            "branch": t.get("branch"), "pr": (t.get("pr") or {}).get("number")}


def take(s, d):
    """The other machine's side (`_take`): the task joins the queue here, once per key, and starts as any queued one.
    {ref}, or {refused: why} with nothing kept."""
    from .commands import take_pr
    t = next((x for x in s.data["tasks"] if (x.get(MOVED) or {}).get("key") == d["key"]), None)
    if t:
        return {"ref": s.ref(t)}
    hold = machine_hold()
    if hold:
        return {"refused": f"{hold}."}
    space = space_for_folder(s.loc["folder"]) or d.get("space") or everything_of(core_spaces())
    if not space:
        return {"refused": "No space there works in this repo."}
    if not worktrees_on(s, space):
        return {"refused": "Tasks there work in the folder itself, not in a worktree of their own."}
    t = s.new(d["title"], d["fields"].pop("prompt", ""), "worktree")
    t.update(d["fields"])
    try:
        if d["base"] != current_base(s.loc["folder"]):
            t["base"], t["base_set"] = base_ref(s.loc["folder"], d["base"]), True
        set_branch(s, t, d.get("branch"))
        take_pr(s, t, d.get("pr"))
    except Fail as e:
        s.data["tasks"].remove(t)
        return {"refused": str(e)}
    t["space"], t["state"], t["queued_at"] = space, "queued", now()
    t["queue"] = {"argv": d["argv"], "space": space, "parent": None, **({"custom": True} if d.get("custom") else {})}
    t[MOVED] = {"from": d.get("from"), "key": d["key"]}
    return {"ref": s.ref(t)}
