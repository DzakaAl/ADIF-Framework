# Capabilities and limitations

Last reviewed: 2026-12-14.

Policy text guides the model but cannot force it. Hooks are enforced by the agent,
but they match patterns: they catch common mistakes and are **not a security
sandbox**. A script that deletes files, for example, is not detected.

## Claude Code CLI: supported

- **Tested version:** 2.1.346 on Linux.
- **Mechanisms:** `~/.claude/rules/adif.md`; `SessionStart`,
  `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure` and `Stop` hooks in `~/.claude/settings.json`. `CLAUDE_CONFIG_DIR`
  is respected. `CLAUDE.md` is never modified.
- **Checked in live sessions:** global install, policy loading, project scan and
  secret-file confirmation from the user-level configuration. The QA reminder was
  checked with the generated settings loaded explicitly.
- **Checked by automated tests only:** uninstall and the remaining
  destructive-command patterns.
- **Permissions:** write access to the Claude Code configuration directory and `~/.adif`.
- **Limitations:**
  - In non-interactive mode (`claude -p`) nobody can confirm, so the action is refused.
  - `disableAllHooks` turns the hooks off; `adif doctor` reports it.
  - The hook command contains the path of the Node.js that ran `adif install`. If
    that version is removed, run `adif install` again.
  - The test reminder appears only in projects where ADIF recognises a check.
  - The browser reminder recognises web file types and browser MCP tools. It cannot
    tell whether the right page was viewed, and native UI code (such as Rust) is not covered.

## What each check can and cannot see

- **Credentials in prompts:** recognises common key formats, and random strings near
  words such as "api key". A blocked prompt does not reach the model, but the agent
  may still keep it in its local input history. Replace any key you pasted.
- **Deleting what agents created:** outside the project, a command that only deletes
  paths an agent created is approved without a question. The record is shared by all
  sessions, the lead, devs and QA, and holds times and paths for seven days in
  `~/.adif/state/created.jsonl`. A path counts when a tool call named it, in the command or
  written out in a script file it ran, and it appeared during that call. Everything inside a
  folder must have been made and last changed during tool calls; one file you added or
  edited yourself makes ADIF ask as usual. Also asked: paths a script builds from variables,
  output that a background process writes later, folders with more than 10,000 entries
  (not counting `node_modules` and `.git`), a local `git clone` with hard links,
  on macOS any file that an install, unpack or clone gives an old date, globs, a deletion combined with other
  commands, and file systems without birth times. A file you save into an agent's folder
  while one of its commands is running looks like the agent's own, as does a
  folder you create at that moment under a path the running script names. A file you put in
  `node_modules` or `.git` is recognised only until a command replaces it.
  Two known gaps can approve deleting your own file: a file you put in an agent's folder
  that a command first replaces (as `sed -i` does) and later moves or whose folder it
  renames, and an old file that a script moves in from another disk in the same command as,
  or during, an install, unpack or clone.
- **Commits:** reviews lines added by `git commit`, including files staged in the same
  command. Commits made by scripts or outside the agent are not seen. Debug output is
  reported once per set of findings; repeating the commit goes through.
- **Production:** recognises common CLIs (Vercel, Netlify, Wrangler, Fly, Firebase,
  Supabase, Artisan, Prisma, Foundry, Hardhat, Solana and others) and scripts named
  `deploy` or `release`. A push that triggers a deployment, and deployments through
  MCP tools, are not detected.
- **Session notes:** the agent's last message in a session that edited files, at most
  one per project, with recognised credentials removed. Deleted after 60 days and on
  uninstall. Two sessions in one project overwrite each other's note.
- **Package check:** npm, PyPI, crates.io and Packagist, up to eight packages per
  command. Direct packages only, not their dependencies. Version ranges are checked
  as the latest release.

## Orchestrator

Checked in a live Claude Code session with Opus as lead and Sonnet as dev (then called worker) and QA. The
test began with a faulty implementation and a false "all done" report: QA rejected it,
the lead sent it back, QA passed the second version, and the lead reported.

- A dev cannot start without a saved plan in `~/.adif/plans/`; a hook enforces this.
  The user's approval of that plan, when to delegate, and the three-round limit are
  instructions to the model, not enforced.
- The model of your main conversation cannot be switched automatically.
- QA has no edit tools, but it can run shell commands, so it is not strictly read-only.
- If a member is cut off, for example by a usage limit, test reminders pause for up to
  two hours in that session.
- **Cost, measured on one task** (2026-12-14, Opus lead, Sonnet dev, then called worker, and QA): a new
  CLI of about 220 lines plus tests, from plan through approval to final report.

  | Run | Cost reported by Claude Code | Time after approval |
  |---|---|---|
  | Opus alone | $0.71 | 84 s |
  | Team, one round | $1.08 | 146 s |
  | Team with limited tools, two rounds | $1.32 | 295 s |
  | No instruction: the lead chose to work alone | $0.75 | 80 s |

  All four results handled the same eleven manual checks correctly. Each run happened
  once, so this is not a benchmark. Limiting tools cut a member's starting context from
  about 33,000 to 6,000 tokens, but the second round cost more than that saved.
  Delegation can only pay off when it replaces many calls of the lead, such as long
  edit-and-test cycles late in a large conversation. That case is not measured.
- The team requires graphify; `adif enable orchestrator` fails without it and `adif doctor`
  reports it. A continued dev is kept under 250,000 tokens: the lead checks the total in
  the member's completion notification between rounds and otherwise starts a new dev from
  the progress file. This is an instruction to the model, not enforced, and has not been measured.
- The merge gate (team on, code changed, `git merge`, `gh pr create` or a push to
  staging/main/master/production/develop) reminds the agent once when the transcript has no
  QA result with `Verdict: PASS` after the last code change. It matches command text and
  transcript wording, so it is a reminder, not a block, and can miss unusual commands.
- Members can use files, the shell, browser tools and lerd, but no other MCP servers
  or skills.
- Codex model names are fixed in `src/team.mjs` and need updating when models change.

## Codex CLI: experimental

- **Tested version:** none. Built from documentation, parts of which were available
  only as a summary.
- **Mechanisms:** a marked block in `~/.codex/AGENTS.md` (or a non-empty
  `AGENTS.override.md`) and `~/.codex/hooks.json`. `CODEX_HOME` is respected.
- **Permissions:** you must review and trust the hooks with `/hooks`.
- **Deleting own files:** approved through `PermissionRequest`; built from documentation, not tested live.
- **Limitations:** hooks cannot ask for confirmation, so risky commands are refused
  and you run them yourself. File reads outside the shell are not checked.

## Antigravity CLI: experimental

Installed with `adif install --agent antigravity` (never automatic). Files, under
`~/.gemini/config` (or `$ANTIGRAVITY_GEMINI_DIR/config`): `rules/adif.md`, the key `adif`
in `hooks.json` (your other hook names are untouched) and, with the team on,
`rules/adif-team.md` and `agents/adif-{dev,qa,quick}.md`. `GEMINI.md` is not edited.

Tested live with agy 1.5.14 in a temporary home: the rules load, the hooks fire with the
documented payloads, a risky command is held for confirmation (`force_ask`, so a saved
"always allow" rule does not skip it), a prompt with a credential is stopped before the
model runs, the session scan is injected, and the team agents are listed.

- With `--dangerously-skip-permissions`, Antigravity ignores `force_ask` (verified live), and the
  hook input does not say that permissions are skipped. ADIF looks for the flag on its parent
  processes (`/proc` on Linux, `ps` on macOS, up to 8 levels) and then denies instead of asking,
  telling the user to confirm in chat. If the check fails it keeps `force_ask`. A skip set in a
  settings file is not detected.
- Deleting what an agent created is answered with `auto_approve` (documented; covered by automated tests only).
- Fails open: a crash or unreadable input prints nothing and exits 0.
- Context ADIF adds before a file edit (UI preferences) is dropped: Antigravity accepts
  injected context only from SessionStart and PreInvocation.
- Agents omit `model`, so they inherit the session's model. QA has no `edit_file` or
  `write_file`, but it can run commands, as with Claude Code.
- Tool names and arguments were read from live hook payloads (`run_command`/`CommandLine`,
  `read_file` and `write_file`/`Path`) and from the binary's documentation; file edit tools
  seen only in documentation are mapped but unverified.

## OpenCode: experimental

Installed with `adif install --agent opencode`. Files, under `~/.config/opencode`
(`$OPENCODE_CONFIG_DIR` or `$XDG_CONFIG_HOME` are respected): an ADIF block in `AGENTS.md`
(your content is kept), `plugins/adif.js` and, with the team on, `agents/adif-*.md`.
`opencode.json` is not edited.

Verified with opencode 1.19.6: the plugin is discovered, the agents load, and QA has
`edit` denied. Not verified live: the hooks firing inside a model run, because the free
models were out of quota. The plugin is covered by tests that import it and call its hooks.

- No confirmation: plugins cannot ask the user, so a risky action is refused with the
  reason, and the user can run it themselves.
- Deleting what an agent created is not refused, and the plugin answers OpenCode's own prompt
  when its client offers `permission.reply`. The shapes come from the 1.19.6-era binary and
  this was not verified live. If it does not work, OpenCode's normal prompt stays.
- Prompt credential check uses `chat.message` and session scan uses
  `experimental.chat.system.transform`; the latter is marked experimental upstream.
- Not covered: tool calls made by subagents (upstream issue anomalyco/opencode#5894), and
  end-of-turn reminders, because OpenCode has no hook that keeps the agent working.

## Codex Desktop: not integrated

The documentation does not say clearly whether it shares the CLI configuration.

## Cursor: not integrated

Detected only. Its global mechanisms have not been verified.

## Claude Desktop: not integrated

Detected only. Whether it uses the Claude Code configuration has not been verified.

## Platforms

Developed on Linux. CI runs the automated tests on Linux and macOS. Windows is untested.
