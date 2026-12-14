# ADIF design

Status: approved 2026-12-14.

## Intent

Make existing coding agents behave like disciplined engineering assistants
(research, plan, approval, implementation, QA, security) without a new
interface and without per-project setup.

## Goals

- `npm install -g adif-framework`, then `adif install`. The name `adif` on npm
  belongs to an unrelated package.
- Global, user-level integration. Nothing is written into repositories.
- Backups, idempotent install, and an uninstall that removes only ADIF's parts.
- Honest reporting: untested agents are never described as compatible.
- Research prefers free and open-source options that are also safe.

## Non-goals

Chat UI, editor, terminal, dashboard, server, API keys, telemetry, database,
mandatory slash commands.

## Approaches considered

1. **Native global files and hooks, one adapter per agent (chosen).** Works with
   each agent's own mechanism; ADIF must merge configuration carefully.
2. **Claude Code plugin.** Simpler packaging, but Claude only.
3. **MCP server.** Extra process, and the agent may ignore it.

## Design

- Node.js, no runtime dependencies.
- **Policy:** `~/.claude/rules/adif.md`. `CLAUDE.md` is not modified. Small tasks
  proceed directly; significant ones need a plan approved in normal chat.
  Project instructions and other planning workflows take precedence, so approval
  is not requested twice.
- **Hooks** in `~/.claude/settings.json`:
  - SessionStart: inject a short description of the detected stack.
  - PreToolUse: ask before destructive commands and secret-file access.
  - PostToolUse / Stop: remind once when code changed and no check ran.
- Hooks fail open: an internal error never blocks the agent.
- **CLI:** `install`, `status`, `doctor`, `uninstall`.
- **Adapters:** Claude Code is full. Codex is experimental (hooks need user trust;
  it cannot "ask", only deny). Cursor and Claude Desktop are detected and
  documented only.

## Limits

Policy text guides a model and cannot force it. Hooks match patterns and are not
a security sandbox.

## Verification

Tests use temporary home directories. Publishing to npm and installing into the
real home directory each need separate approval.
