# The chat

What you can type in a chat's box besides a message, and the keys that help.

## Sign in

When Claude Code, Codex or a connector needs you to sign in, its chat shows a card that says what to run, and a
waiting task also appears under **Needs you**. Tap **Open terminal** and sign in there yourself: Shepherdr never
types a sign-in command, pastes a code or keeps a key for you.

- Claude Code: run `/login` (a connector: `/mcp`).
- Codex: run `codex login`, or `codex login --device-auth` on a machine without a browser (a connector:
  `codex mcp login <name>`).

[Claude Code authentication](https://code.claude.com/docs/en/authentication) ·
[Claude Code connectors](https://code.claude.com/docs/en/mcp) ·
[Codex authentication](https://learn.chatgpt.com/docs/auth) ·
[Codex connector login](https://github.com/openai/codex/blob/main/codex-rs/cli/src/mcp_cmd.rs)

## Commands with `!`

A line that starts with `!` runs as a shell command in the agent's own folder, the way Claude Code's and Codex's own
boxes do. The box shows it: **Run as a command** above it, the line in monospace. Sending it puts a command row in the
chat, on your side: the command, then how it went (Sending…, Running…, Done, Failed) and what it printed under it (its
last 8000 characters when long). A quoted reply or files in the box stay there for your next message: a command goes
alone, or it would arrive as a message.

What each agent does with it (checked with Claude Code 2.1.331 and Codex 0.163.0):

| | Claude Code | Codex |
| --- | --- | --- |
| Runs it | yes, in its bash mode | yes, as its `!` shell command |
| While it works | waits in its queue, runs when the turn ends | not checked yet |
| The agent sees it | yes: the command and its output are in its context | yes: the command, exit code and output |
| Done or Failed from | where it printed (success to stdout, failure to stderr; nothing at all on a silent failure) | its exit code |

Before this, the line went in the same way and ran, but the chat showed nothing: the logs keep `!` runs as their own
lines (`<bash-input>`/`<bash-stdout>` in Claude Code's, `<user_shell_command>` in Codex's), which the chat skipped.

An agent with no such shell (none that Shepherdr starts today) can't run it: the box says so, Send stays off, and
**Open your terminal** opens your own shell under the chat instead.

For more than a line or two, your own terminal is the better place: the space's name menu › Terminal, or Ctrl+`.

## Usage

`/usage`, `/stats` or `/cost` in a Claude Code chat opens Usage over the chat; nothing goes to the agent. (Claude Code
would open its own panel in the terminal, which shows nothing in the chat and swallows every message after it.) It is
in Settings › Usage and in the palette too.

- It shows the last 5 hours, 24 hours or 7 days: total tokens, output, input, cache write, cache read, replies (one
  answer of the model, each step with a tool is one) and sessions, then each model's and the top spaces' share, and
  tasks that stopped at their agent's limit.
- The numbers are counted from Claude Code's own logs (`~/.claude/projects`) on the machine that serves Shepherdr
  (`GET /api/usage`, `service/usage.ts`). Agents on other machines, and Codex and the rest, are not in them. The logs
  are read again after 30 seconds, or at once with Refresh.
- Your plan's limits are not here: type `/usage` in the agent's terminal to see those, then press Esc.
- If a panel like that is open in an agent's terminal, a message from the app is not sent and says so. Open the
  terminal, press Esc, then Retry.

## Keys

| Keys | What they do |
| --- | --- |
| Enter | Send |
| Shift+Enter | A new line. A phone's keyboard has none: turn off Settings › General › Enter sends the message, and Enter adds a line there |
| Ctrl+Enter (⌘+Enter) | Send, held until the agent's turn ends |
| Ctrl+K (⌘+K) | Search spaces, tasks and artifacts |
| Ctrl+` | Open or close your own terminal under the chat |
| Esc | Close a menu or the message's quick actions |
