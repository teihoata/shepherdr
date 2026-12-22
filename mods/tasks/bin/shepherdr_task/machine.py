"""Machine health, and where each agent shows its plan usage, run on each machine through herdr-core.
Also imported by shepherdr-task to hold queued work when the machine is busy."""

import json
import os
import re
import shutil
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
MAC = sys.platform == "darwin"

# New tasks wait while the 1-minute load stays over this many times the cores, or memory or the
# fullest disk (home, /tmp) is over this share (%): Shepherdr's start limits, and its disk alert.
HOLD = {"start_load": 1.0, "start_memory": 80, "start_disk": 90}
# Sustained: the 5-minute load is over this share of the load limit too, so a brief spike holds nothing.
# core/machines.js says the same two for the meters.
LOAD5_SHARE = 0.75
# Memory pressure (%): programs stalled waiting for memory for more than this share of the last minute. Never swap
# in use: it stays full long after the pressure ends.
PRESSURE = 10.0
PRESSURE_FILE = "/proc/pressure/memory"
# Past these the sidebar's meter turns red (Shepherdr's alert limits).
ALERT = {"load": 1.5, "memory": 90, "disk": 90}


# ---- health -------------------------------------------------------------------------------------

def _run(argv, timeout=10):
    try:
        return subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True,
                              timeout=timeout).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _memory():
    """(total, in use) in bytes: in use is what isn't available."""
    if not MAC:
        with open("/proc/meminfo") as f:
            text = f.read()

        def kb(name):
            m = re.search(r"^%s:\s+(\d+)" % name, text, re.M)
            return int(m.group(1)) * 1024 if m else 0
        total = kb("MemTotal")
        return total, max(0, total - (kb("MemAvailable") or kb("MemFree")))
    total = int(_run(["sysctl", "-n", "hw.memsize"]).strip() or 0)
    # macOS's own free share (kern.memorystatus_level: the figure memory_pressure prints) counts the
    # cache it can take back as free, which a sum of vm_stat's pages doesn't (SHEP-199, #922).
    level = _run(["sysctl", "-n", "kern.memorystatus_level"]).strip()
    if total and level.isdigit():
        return total, total * (100 - min(100, int(level))) // 100
    vm = _run(["vm_stat"])
    page = int((re.search(r"page size of (\d+)", vm) or [0, 4096])[1])

    def pages(name):
        m = re.search(r"^%s:\s+(\d+)" % re.escape(name), vm, re.M)
        return int(m.group(1)) * page if m else 0
    free = pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable")
    return total, max(0, total - free) if total else 0


def _mem_pressure():
    """The share (%) of the last minute in which some program was stalled waiting for memory (Linux PSI's
    `some avg60`), or None where the kernel doesn't say (macOS, PSI off or not built in)."""
    if MAC:
        return None
    try:
        with open(PRESSURE_FILE) as f:
            m = re.search(r"^some\b.*?\bavg60=(\d+(?:\.\d+)?)", f.read(), re.M)
    except OSError:
        return None
    return float(m.group(1)) if m else None


def _disks():
    """Home and /tmp, once each when they're one disk: % full as df counts it (used over what an
    ordinary user could have)."""
    out, seen = [], set()
    for path in (HOME, "/tmp"):
        try:
            st, dev = os.statvfs(path), os.stat(path).st_dev
        except OSError:
            continue
        if dev in seen:
            continue
        seen.add(dev)
        used = (st.f_blocks - st.f_bfree) * st.f_frsize
        avail = st.f_bavail * st.f_frsize
        if used + avail <= 0:
            continue
        out.append({"path": "home" if path == HOME else path, "pct": round(used * 100 / (used + avail)),
                    "free_gb": round(avail / 2 ** 30)})
    return out


def sample():
    """{at, cores, load, load1, load5, cpu, mem_total, mem_used, memory, mem_pressure_avg60, disk, disks}:
    cpu is the 1-minute load over the cores (%), memory in use (%), mem_pressure_avg60 the last minute's
    memory stalls (%, None when unknown), disk the fullest (%). load is load1, its name before load5."""
    cores = os.cpu_count() or 1
    load, load5 = os.getloadavg()[:2]
    total, used = _memory()
    disks = _disks()
    return {"at": int(time.time() * 1000), "cores": cores, "load": round(load, 2), "load1": round(load, 2),
            "load5": round(load5, 2), "cpu": round(load * 100 / cores),
            "mem_total": total, "mem_used": used, "memory": round(used * 100 / total) if total else 0,
            "mem_pressure_avg60": _mem_pressure(), "disk": max([d["pct"] for d in disks] or [0]), "disks": disks}


def biggest(path, n=3, timeout=120):
    """What fills `path`'s disk under it: its n biggest folders, biggest first, each [folder, bytes,
    its biggest folder or None when none holds most of it]. du on that disk only (-x), two levels
    deep; None when du fails or takes longer than timeout seconds (a slow disk: no detail)."""
    try:
        r = subprocess.run(["du", "-x", "-k", "-d", "2", path], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return None
    root = os.path.normpath(path)
    sizes = {}
    for ln in r.stdout.splitlines():
        size, _, p = ln.partition("\t")
        if size.strip().isdigit() and p:
            sizes[os.path.normpath(p)] = int(size) * 1024
    if not sizes:
        return None
    top = sorted((p for p in sizes if os.path.dirname(p) == root), key=lambda p: -sizes[p])[:n]
    top = [p for p in top if sizes[p] * 20 >= sizes[top[0]]]  # a folder far smaller than the biggest says nothing
    out = []
    for p in top:
        kids = sorted((k for k in sizes if os.path.dirname(k) == p), key=lambda k: -sizes[k])
        out.append([p, sizes[p], kids[0] if kids and sizes[kids[0]] * 2 > sizes[p] else None])
    return out


def size_words(n):
    return f"{n / 2 ** 30:.0f} GB" if n >= 10 * 2 ** 30 else f"{n / 2 ** 30:.1f} GB" if n >= 2 ** 30 else f"{n // 2 ** 20} MB"


def biggest_words(top):
    """[[folder, bytes, child]] in a few words: "~/dev 120 GB (mostly ~/dev/app), ~/.cache 20 GB"."""
    home = lambda p: "~" + p[len(HOME):] if p == HOME or p.startswith(HOME + os.sep) else p
    return ", ".join(f"{home(p)} {size_words(n)}" + (f" (mostly {home(k)})" if k else "") for p, n, k in top or [])


def hold_limits(given=None):
    """The start limits, from `given` (Settings' for this machine) over Shepherdr's defaults. A
    limit set to None is off."""
    out = dict(HOLD)
    for k, v in (given or {}).items():
        if k in out:
            out[k] = v
    return out


def hold_reason(h, limits=None):
    """Why new tasks wait on this machine, in plain words ("memory is 92% full"), or None when
    there's room. A sample without load5 or mem_pressure_avg60 is judged on the rest."""
    lim = hold_limits(limits)
    if lim["start_memory"] is not None and h["memory"] > lim["start_memory"]:
        return "memory is %d%% full" % h["memory"]
    pressure = h.get("mem_pressure_avg60")
    if lim["start_memory"] is not None and pressure is not None and pressure > PRESSURE:
        return "memory is short (programs waited on it %d%% of the last minute)" % round(pressure)
    top = None if lim["start_load"] is None else lim["start_load"] * h["cores"]
    if top is not None and h["load"] > top and h.get("load5", h["load"]) > top * LOAD5_SHARE:
        return "CPU is %d%% busy" % h["cpu"]
    if lim["start_disk"] is not None and h["disk"] > lim["start_disk"]:
        return "disk is %d%% full" % h["disk"]
    return None


# ---- plan limits --------------------------------------------------------------------------------
# Each installed agent CLI reads {"state": "no-access", "why"}: where to see its usage. A CLI not here is left out.

PATHS = [os.path.join(HOME, ".local", "bin"), "/usr/local/bin", "/opt/homebrew/bin",
         os.path.join(HOME, ".npm-global", "bin"), os.path.join(HOME, ".bun", "bin"),
         os.path.join(HOME, ".claude", "local"), os.path.join(HOME, ".opencode", "bin")]


def which(name):
    return shutil.which(name, path=os.pathsep.join([os.environ.get("PATH", ""), *PATHS]))


# Plan usage is never read here: only each agent's own command shows it (#ban-risk second pass). Claude Code's
# /usage and Codex's /status, in the person's own session.
NO_USAGE = {"claude": "Shepherdr doesn't read Claude plan usage. Open Claude Code and run /usage.",
            "codex": "Shepherdr doesn't read Codex plan usage. Open Codex and run /status.",
            "agy": "Shepherdr doesn't read Antigravity plan usage. Open Antigravity and run agy usage.",
            "opencode": "Shepherdr doesn't read OpenCode plan usage. Open OpenCode and run opencode stats."}


def limits():
    at = int(time.time() * 1000)
    return {cli: {"state": "no-access", "why": why, "at": at} for cli, why in NO_USAGE.items() if which(cli)}


def tasks_usage():
    """What shepherdr-task's leftover pass last saw here (leftovers.py usage): memory per task, the kept ones, the last stops."""
    one = os.environ.get("SHEPHERDR_HOME")
    state = os.path.join(one, "state") if one and os.path.isabs(one) else os.path.join(
        os.environ.get("XDG_STATE_HOME") if os.path.isabs(os.environ.get("XDG_STATE_HOME") or "") else os.path.join(HOME, ".local", "state"), "shepherdr")
    try:
        with open(os.path.join(state, "leftovers", "usage.json")) as f:
            d = json.load(f)
    except (OSError, ValueError):
        return None
    return d if isinstance(d, dict) else None


def main(argv):
    out = {"health": sample()}
    u = tasks_usage()
    if u:
        out["tasks"] = u
    if "--limits" in argv:
        out["limits"] = limits()
    sys.stdout.write(json.dumps(out) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
