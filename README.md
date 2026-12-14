# ADIF

[![test](https://github.com/DzakaAl/ADIF-Framework/actions/workflows/test.yml/badge.svg)](https://github.com/DzakaAl/ADIF-Framework/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Make the coding agent you already use work more carefully.**

ADIF adds working rules and safety checks to Claude Code for all your projects at
once. There is no new app, no slash command to remember, and nothing to set up in
each repository. You keep chatting with your agent as before.

```text
You:    clean up the old migrations and reset the database
Agent:  php artisan migrate:fresh
ADIF:   this erases the whole database. Confirm that this is intended.
```

## Install

You need Node.js 20 or later and [Claude Code](https://code.claude.com). ADIF is not
on npm yet, so install it from source:

```sh
git clone https://github.com/DzakaAl/ADIF-Framework.git
cd ADIF-Framework
npm install -g "$(npm pack --silent)"
adif install
```

Then start a new Claude Code session. To see what would change first, run
`adif install --dry-run`.

## What it does

**Guides the agent**

- Small tasks are done directly. Significant ones get research, a short plan and your
  approval first.
- Each session starts with the project's stack and its available checks.
- A new session receives the last report from the previous one, so "continue" works.
- Research favours free options that are also maintained, suitably licensed and safe.

**Stops costly mistakes**

| Situation | Response |
|---|---|
| Your message contains an API key or password | Not sent to the model |
| Destructive command, such as a broad `rm -rf` or a force push | Asks you |
| Production deploy, database reset or mainnet transaction | Asks you |
| Reading a secrets file such as `.env` | Asks you, unless values stay hidden |
| Commit containing credentials | Asks you |
| Commit containing leftover debug output | Sent back to the agent once |
| Code changed but no check passed | Reminds the agent once |
| Interface changed but not viewed in a browser | Reminds the agent once |
| Installing a vulnerable, abandoned or unknown package (optional) | Asks you |

These checks recognise known patterns. They catch common mistakes and are **not a
security sandbox**.

## Work as a team (optional)

```sh
adif enable orchestrator
```

Your chat becomes the lead. For significant work it delegates to other models through
the agent's built-in subagents, and only the lead talks to you:

```text
You <-> Lead: research, plan, your approval
          |-> Worker: implements the saved plan
          |-> QA: tests it independently, cannot use the edit tools
        Lead: reviews, then accepts or sends it back (up to three rounds)
You <-  Lead: final report
```

| Role | Claude Code | Codex (untested) |
|---|---|---|
| Lead | the model you selected, ideally Opus | the model you selected, ideally GPT-6.2 Sol |
| Worker and QA | latest Sonnet | GPT-6.1 Terra |
| Small chores | latest Haiku | GPT-6 Luna |

The lead uses no tokens while a member works. Small changes are still done directly,
because a separate plan and QA would cost more than the change.

**The team buys an independent check, not automatic savings.** In one small comparison
it cost about 50% more than Opus working alone, with equally correct results. See the
[measurement](docs/capabilities.md#orchestrator).

## Supported agents

| Agent | Status |
|---|---|
| Claude Code CLI | Supported, tested with 2.1.346 on Linux |
| Codex CLI | Experimental and untested: `adif install --agent codex` |
| Cursor, Claude Desktop, Codex Desktop | Not integrated yet |

Details are in [capabilities and limitations](docs/capabilities.md). The automated
tests run on Linux and macOS. Windows is untested.

## Commands

| Command | Purpose |
|---|---|
| `adif install` | Integrate, update or repair |
| `adif status` | Show agents and integrations |
| `adif doctor` | Check that everything works |
| `adif enable package-check` | Check packages online before installing them |
| `adif enable orchestrator` | Let a lead model delegate to cheaper ones |
| `adif disable <feature>` | Turn a feature off |
| `adif uninstall` | Remove ADIF and keep your own settings |

## Your own preferences

Optional Markdown files in `~/.adif/preferences/` tell the agent how you like to work.
ADIF loads only the ones that fit the current project.

| File | Used for |
|---|---|
| `general.md` | Every project |
| `ui.md` | Web interfaces |
| `ui-app.md` | Desktop and mobile apps |
| `ui-bagisto.md` | [Bagisto](https://bagisto.com) stores |

For example, `general.md` could contain:

```md
- Answer in Indonesian.
- "What do you think?" asks for advice. Do not change code yet.
- Prefer lightweight solutions.
```

Each file is limited to 4,000 characters. Project instructions and a project's own
`DESIGN.md` take precedence.

## What changes on your computer

- `~/.claude/rules/adif.md` is added.
- Hooks are added to `~/.claude/settings.json`, next to any you already have.
- `~/.adif/` holds the hook scripts, backups, notes, plans and your preferences.
- With the orchestrator on: `~/.claude/rules/adif-team.md` and `~/.claude/agents/adif-*.md`.

Your `CLAUDE.md` and repositories are not modified. Existing files are backed up
first, and a failed install is rolled back.

To remove ADIF, run these in order:

```sh
adif uninstall
npm uninstall -g adif-framework
```

Backups, plans and preferences stay in `~/.adif/` until you delete them.

## Privacy

ADIF has no server, account, API key or telemetry, and no runtime dependencies. It
works offline by default. Session notes stay on your computer, with recognised
credentials removed.

If you enable the package check, the names and versions of packages being installed
are sent to [deps.dev](https://deps.dev), [Packagist](https://packagist.org) and
[OSV](https://osv.dev). npm packages that `.npmrc` assigns to a private registry are
skipped.

## Contributing

Bug reports and pull requests are welcome. The most useful reports are commands that
were stopped for no good reason, or dangerous ones that got through. Remove any
credentials before posting them.

```sh
npm test
```

There is nothing to build or install. Tests use temporary folders and never touch your
real configuration. Checks live in `src/runtime/`, and each agent has an adapter in
`src/adapters/`. Please add a test for every changed pattern.

## License

[MIT](LICENSE)
