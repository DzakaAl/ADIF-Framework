# Capabilities and limitations

Last reviewed: 2026-12-14.

Policy text guides the model but cannot force it. Hooks are enforced by the agent,
but they match patterns: they catch common mistakes and are **not a security
sandbox**. A script that deletes files, for example, is not detected.

## Claude Code CLI: supported

- **Tested version:** 2.1.346 on Linux.
- **Mechanisms:** `~/.claude/rules/adif.md`; `SessionStart`, `PreToolUse`,
  `PostToolUse` and `Stop` hooks in `~/.claude/settings.json`. `CLAUDE_CONFIG_DIR`
  is respected. `CLAUDE.md` is never modified.
- **Checked in live sessions:** project scan, secret-file confirmation, QA reminder.
  These sessions loaded the generated settings explicitly from a temporary project.
- **Checked by automated tests only:** the installer writing to the user-level
  locations, uninstall, and the remaining destructive-command patterns.
- **Permissions:** write access to the Claude Code configuration directory and `~/.adif`.
- **Limitations:**
  - In non-interactive mode (`claude -p`) nobody can confirm, so the action is refused.
  - `disableAllHooks` turns the hooks off; `adif doctor` reports it.
  - The hook command contains the path of the Node.js that ran `adif install`. If
    that version is removed, run `adif install` again.
  - The QA reminder appears only in projects where ADIF recognises a check.

## Codex CLI: experimental

- **Tested version:** none. Built from documentation, parts of which were available
  only as a summary.
- **Mechanisms:** a marked block in `~/.codex/AGENTS.md` (or a non-empty
  `AGENTS.override.md`) and `~/.codex/hooks.json`. `CODEX_HOME` is respected.
- **Permissions:** you must review and trust the hooks with `/hooks`.
- **Limitations:** hooks cannot ask for confirmation, so risky commands are refused
  and you run them yourself. File reads outside the shell are not checked.

## Codex Desktop: not integrated

The documentation does not say clearly whether it shares the CLI configuration.

## Cursor: not integrated

Detected only. Its global mechanisms have not been verified.

## Claude Desktop: not integrated

Detected only. Whether it uses the Claude Code configuration has not been verified.

## Platforms

Developed on Linux. CI runs the automated tests on Linux and macOS. Windows is untested.
