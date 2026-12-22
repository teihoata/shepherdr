"""`spaces list` and `spaces add`: the CLI's way to the service's own New space (service/spaces.ts newSpace).

A space is made by the running service only, over its API on 127.0.0.1 with its own token, so there is one way to
make one: its rules (one space per folder, its name, its Assistant) are the web app's. Without a service here there is
nothing to talk to, and this says so rather than writing the list itself."""

import http.client
import json
import os
import urllib.error
import urllib.parse
import urllib.request

from .base import Fail, WHERE
from .launch import everything_of

# As the service's own idleTimeout: making a space waits for its Assistant to start, on a slow machine for minutes.
TIMEOUT = 180


class Service:
    """Shepherdr's service on this machine, once it has shown it is that (service/main.ts SERVICE_ID)."""

    def __init__(self):
        data = os.environ.get("SHEPHERDR_DATA") or WHERE.path("service")
        # no proxy, ever: the token stays on this machine
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.token = None
        away = ("Shepherdr's service isn't running on this machine. Run this on the machine that serves the web app "
                "(`shepherdr web status` says which), with --on <machine> for a space on another one.")
        try:
            with open(os.path.join(data, "service.json")) as f:
                file = json.load(f)
            self.base = f"http://127.0.0.1:{int(file['port'])}"
            health = self.call("/api/health", timeout=10)
            # another app on the port, or an old file: it never gets the token
            if not file.get("id") or health.get("id") != file["id"]:
                raise Fail(away)
            with open(os.path.join(data, "token")) as f:
                self.token = f.read().strip()
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            raise Fail(away) from None

    def call(self, path, body=None, timeout=TIMEOUT):
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        if body is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, None if body is None else json.dumps(body).encode(), headers)
        try:
            with self.opener.open(req, timeout=timeout) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            try:
                why = json.load(e)["error"]
            except (ValueError, KeyError, TypeError):
                why = f"Shepherdr's service refused it (HTTP {e.code})."
            raise Fail(why) from None
        except http.client.HTTPException as e:
            raise OSError(str(e)) from None

    def spaces(self):
        value = self.call("/api/state").get("value") or {}
        return [s for s in value.get("spaces") or [] if isinstance(s, dict) and s.get("id")]


def rows(spaces):
    """[{id, name, folder, machine}] as the app names them (machine None: this one)."""
    every = everything_of([s for s in spaces if not s.get("machine") and s.get("folder")])
    home = os.path.realpath(os.path.expanduser("~"))
    out = []
    for s in spaces:
        folder, machine = s.get("folder") or "", s.get("machine") or None
        if not machine and s["id"] == every:
            name = "Everything"
        elif not machine and folder and os.path.realpath(folder) == home and s.get("name") in (None, "", "~"):
            name = "~"
        else:
            name = s.get("name") or os.path.basename(folder.rstrip("/"))
        out.append({"id": s["id"], "name": name, "folder": folder, "machine": machine})
    return out


def cmd_spaces_list(args):
    out = rows(Service().spaces())
    if args.json:
        print(json.dumps(out))
        return
    for s in out:
        print(f"{s['id']}  {s['name']}  {s['folder']}" + (f"  on {s['machine']}" if s["machine"] else ""))
    if not out:
        print("No spaces yet.")


def _local_folder(path):
    folder = os.path.abspath(os.path.expanduser(path))
    if not os.path.isdir(folder):
        raise Fail(f"There's no folder at {folder}. Make it first, or check the path.")
    return folder


def _there_folder(service, machine, path):
    """The path on a linked machine, seen to be a folder there."""
    if not (path.startswith("/") or path == "~" or path.startswith("~/")):
        raise Fail(f"A folder on {machine} needs its whole path, starting with / or ~/.")
    q = urllib.parse.urlencode({"machine": machine})
    service.call(f"/api/newspace?{q}")   # an unknown or unreachable machine: said as that, not as a missing folder
    q = urllib.parse.urlencode({"machine": machine, "path": path})
    if not service.call(f"/api/folders?{q}").get("dir"):
        raise Fail(f"There's no folder at {path} on {machine}. Make it there first, or check the path.")
    return path


def cmd_spaces_add(args):
    if not args.path or (args.on is not None and not args.on):
        raise Fail("Pick a folder." if not args.path else "--on needs a machine's name.")
    service = Service()
    if args.on:
        folder = _there_folder(service, args.on, args.path)
    else:
        folder = _local_folder(args.path)
        # the same folder by another route (a symlink) is the same folder; home is the service's to choose
        real = os.path.realpath(folder)
        if real != os.path.realpath(os.path.expanduser("~")):
            for s in rows(service.spaces()):
                if not s["machine"] and s["folder"] and os.path.realpath(os.path.expanduser(s["folder"])) == real:
                    return _say(args, s, True)
    body = {"path": folder, "machine": args.on, "name": args.name, "icon": args.icon}
    try:
        made = service.call("/api/spaces", {k: v for k, v in body.items() if v})
    except OSError as e:
        raise Fail(f"The service didn't answer ({e}). The space may still be made: see `shepherdr-task spaces list`, "
                   "and running this again never makes a second one.") from None
    place = str(made["place"])
    machine, _, sid = place.rpartition("/")
    found = next((s for s in rows(service.spaces()) if s["id"] == sid and (s["machine"] or "") == machine), None)
    existed = bool(made.get("existed"))
    # an existing one's warning only says it was opened in the app
    return _say(args, found or {"id": sid, "name": args.name or "", "folder": folder, "machine": machine or None},
                existed, None if existed else made.get("warning"))


def _say(args, space, existed, warning=None):
    if args.json:
        print(json.dumps({**space, "existed": existed, **({"warning": warning} if warning else {})}))
        return
    where = space["folder"] + (f" on {space['machine']}" if space["machine"] else "")
    if existed:
        print(f"Already a space: {space['name']} ({space['id']}) works in {where}. Nothing was changed.")
    else:
        print(f"Made the space {space['name']} ({space['id']}) in {where}.")
    if warning:
        print(warning)
