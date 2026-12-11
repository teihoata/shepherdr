"""Tests for Antigravity (agy) and OpenCode (opencode) first-party integration in shepherdr-task."""
import home_guard  # noqa: F401
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "mods", "tasks", "bin"))

from shepherdr_task import agents, flags, launch, revive, settings


class AgyAndOpencodeTaskSupport(unittest.TestCase):
    def test_settings_agents_and_argv_for(self):
        self.assertIn("agy", settings.AGENTS)
        self.assertIn("opencode", settings.AGENTS)
        settings.require_task_cli("agy")
        settings.require_task_cli("opencode")

        self.assertEqual(
            settings.argv_for({"agent": "agy", "model": "gemini-4-neon-high", "effort": "high", "perm": "accept-edits"}),
            ["agy", "--model", "gemini-4-neon-high", "--effort", "high", "--mode", "accept-edits"],
        )
        self.assertEqual(
            settings.argv_for({"agent": "agy", "perm": "bypassPermissions"}),
            ["agy", "--dangerously-skip-permissions"],
        )
        # A fresh OpenCode launch names its own session (created when it does not exist), so the
        # chat reader binds this process by cmdline instead of guessing by folder.
        auto = settings.argv_for({"agent": "opencode", "perm": "auto"})
        self.assertEqual(auto[:3], ["opencode", "--auto", "--session"])
        self.assertRegex(auto[3], r"^ses_[A-Za-z0-9]{22}$")
        self.assertNotEqual(auto[3], settings.argv_for({"agent": "opencode", "perm": "auto"})[3])
        plan = settings.argv_for({"agent": "opencode", "model": "opencode-go/kimi-k3.1-pro", "perm": "plan"})
        self.assertEqual(plan[:6], ["opencode", "mini", "--model", "opencode-go/kimi-k3.1-pro", "--agent", "plan"])
        self.assertEqual(plan[6], "--session")
        self.assertRegex(plan[7], r"^ses_[A-Za-z0-9]{22}$")

    def test_argv_perm(self):
        self.assertEqual(settings.argv_perm(["agy", "--mode", "auto"]), "auto")
        self.assertEqual(settings.argv_perm(["agy", "--dangerously-skip-permissions"]), "bypassPermissions")
        self.assertEqual(settings.argv_perm(["opencode", "--auto"]), "auto")
        self.assertEqual(settings.argv_perm(["opencode", "mini", "--agent", "plan"]), "plan")

    def test_reviewer_command_and_helper_hc(self):
        agy_cmd = settings.reviewer_command("agy", model="gemini-4-neon-high", effort="high")
        self.assertIn("agy --mode plan --model gemini-4-neon-high --effort high", agy_cmd)

        oc_cmd = settings.reviewer_command("opencode", model="opencode-go/kimi-k3.1-pro")
        self.assertIn("opencode mini --agent plan --model opencode-go/kimi-k3.1-pro", oc_cmd)

        self.assertTrue(launch.helper_hc([
            "hc", "run", "--bg", "--name", "SHEP-1-review", "--label", "shepherdr.agent=agy",
            "--", "agy", "--mode", "plan", "--model", "gemini-4-neon-high",
        ]))
        self.assertTrue(launch.helper_hc([
            "hc", "run", "--bg", "--name", "SHEP-1-review", "--label", "shepherdr.agent=opencode",
            "--", "opencode", "mini", "--agent", "plan", "--model", "opencode-go/kimi-k3.1-pro",
        ]))

    def test_flags_parse(self):
        self.assertEqual(flags.parse("agy", "--sandbox --project myproj"), ["--sandbox", "--project=myproj"])
        self.assertEqual(flags.parse("opencode", "--standalone --print-logs"), ["--standalone", "--print-logs"])

    def test_revive_and_launch_resume(self):
        self.assertEqual(revive.kind_of("/usr/local/bin/agy"), "agy")
        self.assertEqual(revive.kind_of("/home/user/.opencode/bin/opencode"), "opencode")

        kind, base = revive.base_argv(["agy", "--model", "gemini-4-neon-high", "--resume", "abc-123"])
        self.assertEqual(kind, "agy")
        self.assertEqual(base, ["agy", "--model", "gemini-4-neon-high"])
        self.assertEqual(revive.resume_argv("agy", base, "abc-123"), ["agy", "--model", "gemini-4-neon-high", "--resume", "abc-123"])
        self.assertEqual(launch.resume_argv(["agy", "--model", "gemini-4-neon-high"], "abc-123"), ["agy", "--model", "gemini-4-neon-high", "--resume", "abc-123"])

        kind, base = revive.base_argv(["opencode", "mini", "--model", "opencode/big-pickle", "--session", "ses_1"])
        self.assertEqual(kind, "opencode")
        self.assertEqual(base, ["opencode", "mini", "--model", "opencode/big-pickle"])
        self.assertEqual(revive.resume_argv("opencode", base, "ses_1"), ["opencode", "mini", "--model", "opencode/big-pickle", "--session", "ses_1"])
        self.assertEqual(launch.resume_argv(["opencode", "--auto"], "ses_1"), ["opencode", "--auto", "--session", "ses_1"])
        # Resuming a fresh launch's argv replaces the session it named at launch (one --session).
        fresh = settings.argv_for({"agent": "opencode", "perm": "auto"})
        self.assertEqual(launch.resume_argv(fresh, "ses_1"), ["opencode", "--auto", "--session", "ses_1"])

    def test_agents_front_and_log_parsing(self):
        self.assertEqual(agents.front({"state": "live", "labels": {"shepherdr.agent": "agy"}, "foreground": {"name": "agy"}}), "agent")
        self.assertEqual(agents.front({"state": "live", "labels": {"shepherdr.agent": "opencode"}, "foreground": {"name": "opencode"}}), "agent")
        self.assertEqual(agents.front({"state": "live", "labels": {"shepherdr.agent": "agy"}, "foreground": {"name": "vim"}}), "other")

        self.assertEqual(agents.said({"type": "PLANNER_RESPONSE", "content": "All set"}), "All set")
        self.assertEqual(agents.from_person({"type": "USER_INPUT", "content": "<USER_REQUEST>\nFix it\n</USER_REQUEST>"}), "Fix it")


if __name__ == "__main__":
    unittest.main()
