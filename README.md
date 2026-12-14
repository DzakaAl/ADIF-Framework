# ADIF

ADIF makes the coding agent you already use work more carefully: research first,
a plan you approve for significant changes, real checks before "done", and a
confirmation before destructive commands. You keep the same interface and need no
setup per project.

## Install

Requires Node.js 20 or later.

```sh
npm install -g adif-framework
adif install
```

The package is not on npm yet. Until then, install from source:

```sh
git clone https://github.com/DzakaAl/ADIF-Framework-AI.git
cd ADIF-Framework-AI
npm install -g "$(npm pack --silent)"
adif install
```

Start a new agent session afterwards and work as usual.

## What it does

| When | ADIF |
|---|---|
| Session starts | Tells the agent the project's stack and available checks |
| You ask for something significant | Policy: research, short plan, your approval, then code |
| You ask for something small | Policy: just do it |
| A command is destructive or reads a secrets file | Hook: asks you to confirm |
| Code changed but no check passed | Hook: reminds the agent once |

Research favours free and open-source options, provided they are maintained,
suitably licensed and have no known unresolved vulnerabilities.

## Supported agents

| Agent | Status |
|---|---|
| Claude Code CLI | Supported |
| Codex CLI | Experimental and untested; opt in with `adif install --agent codex` |
| Cursor, Claude Desktop, Codex Desktop | Not integrated |

See [capabilities and limitations](docs/capabilities.md).

## Commands

| Command | Purpose |
|---|---|
| `adif install --dry-run` | Show what would change |
| `adif status` | Show agents and integrations |
| `adif doctor` | Check that the integration works |
| `adif uninstall` | Remove ADIF and keep your settings |

Run `adif uninstall` **before** `npm uninstall -g adif-framework`.

Existing files are backed up to `~/.adif/backups`. A failed install is rolled back.
Uninstalling removes only ADIF's entries, including when you changed your settings
in the meantime.

## Privacy

ADIF has no server, account, API key, telemetry or runtime dependencies. Hooks run
locally and make no network requests. Session state holds only whether code changed
since the last check, and is deleted after seven days.

## Development

```sh
npm test
```
