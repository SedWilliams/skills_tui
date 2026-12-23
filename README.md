<div align="center">

<img src="docs/assets/social-card.png" alt="Skills cabinet. Find every SKILL.md on your machine. Install it for all your agents at once." width="820">

# Skills cabinet

**Find, fix, and install the agent skills scattered across your disk.**

[![License: MIT](https://img.shields.io/badge/license-MIT-5ccfe6.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2020-8fd69f.svg)](https://nodejs.org)
[![API keys](https://img.shields.io/badge/API%20keys-none-e8c27a.svg)](#quick-start)

</div>

Codex, Claude Code, Antigravity, and Pi each read skills from their own folders. Skills pile up in all of them, in cloned skill packs, and in Downloads. Skills cabinet scans your disk for every `SKILL.md`, shows which agents already have each skill, and flags broken frontmatter. Pick a skill and some agents, and it copies or links the folder into each agent's skills directory. Editing a skill backs up the original first.

The app is written in TypeScript with Ink. You don't need API keys or a running agent. A coding agent can also install skills for you through [commands](#scripts-and-agents) that print text or JSON instead of opening the interface.

![Searching skills, filtering by folder, installing seo-audit for Codex and Claude Code, then adding a line to its SKILL.md with Vim keys](docs/assets/demo.gif)

## Quick start

You need Node.js 20 or newer.

```sh
git clone https://github.com/SedWilliams/skills_tui.git
cd skills_tui
./run.sh
```

The launcher installs dependencies and builds the app on first use, and rebuilds after source changes. The layout fits terminals down to 80×24. Colors follow your terminal theme.

To run `tui-skills` from any directory, build and link it once. Run `npm run build` again after you pull changes.

```sh
npm install
npm run build
npm link
```

The launcher and `tui-skills` take the same flags:

```sh
./run.sh --root ~/dev --root /Volumes/Projects
./run.sh --project ~/dev/my-project
./run.sh --config-dir /tmp/skills-demo
```

`--root` adds folders to scan for this session. Save Sources or Settings to keep them for next time. `--config-dir` changes where the app stores its data. It still scans your home directory and uses your usual agent folders by default.

## Use

The left pane lists skills. The right pane shows the selected skill's location, install status, validation errors, description, and instructions. The key bar at the bottom always shows the keys for the current screen.

| Key | Action |
| --- | --- |
| ↑ ↓ / j k | Select a skill. g and G jump to the first and last |
| PgUp PgDn | Scroll the preview |
| / | Search names, descriptions, and paths. Enter keeps the search, Esc clears it |
| f | Filter by folder, install status, or tag. See [Filtering](#filtering) |
| [ ] | Step to the previous or next folder at the same level |
| p | Set a project directory for project-local targets. Blank means user-wide |
| Enter / a | Apply: choose agents and copy or link the complete skill folder |
| e | Edit the selected skill with Vim keys. See [Editing](#editing) |
| n | Create a `SKILL.md` in the app's library |
| Space | Mark the selected skill and move down. A marks every listed skill, or unmarks them all |
| x | Move the selected folder, or every marked folder, to the app's trash after confirmation |
| t | Trash: restore removed folders and links |
| s | Sources: set scan folders, one path per line |
| c | Settings: edit library, agent targets, scan roots, and exclusions as JSON |
| r | Rescan in the background |
| ? | Help, including scan warnings |
| q | Quit |

To remove several skills at once, mark them with Space and press **x**. To clear out a skill pack, filter to its folder, press A to mark everything listed, then press **x**. One confirmation lists every folder that will move. Marks stay put when you change the search or filter, so you can collect skills from several folders before you remove them. Esc clears the marks. Under a folder filter, a mark or **x** acts on the skill's folder inside the filtered folder, so a copy in your library stays.

In Apply, use ↑ ↓ to move, Space to toggle an agent or the copy/link mode, A to toggle all agents, and Enter to apply. **x** uninstalls the selected agent copies or links. It lists the exact paths and asks for confirmation. When two agents share a path, removing it takes the skill away from both. The project field in Apply affects that operation only.

## Editing

The editor that **e** and **n** open uses Vim keys and starts in Normal mode. Press i to type and Esc or Ctrl+C to stop. Counts, motions, operators, text objects, Visual mode, registers, macros, marks, search, `:s`, `:g`, undo, and `.` behave as they do in Neovim. `src/vim.test.ts` checks 246 key sequences against what Neovim 0.12 does with them. `ds`, `cs`, `ys`, and `gc` work as in vim-surround and vim-commentary.

| Key | Action |
| --- | --- |
| :w | Save and keep editing |
| :x, ZZ, Ctrl+S | Save and close |
| :q | Close, unless there are unsaved changes |
| :q!, ZQ | Close and drop unsaved changes |
| Ctrl+G | Open the text in `$VISUAL` or `$EDITOR`, then load the result. u undoes it |

Line numbers count from the cursor line, as with Vim's `relativenumber`, so you can read a count such as 5j off the screen. Registers, the last search, and the last change carry over from one editor to the next, so a section yanked in one skill puts into another. Indents are two spaces and the view keeps 8 lines of context around the cursor. `gq` formats paragraphs to 79 columns, and `gc` comments lines out with `<!-- -->`.

The editor has no folds, windows, or shell filters, and no `+` or `*` clipboard registers. Paste with your terminal instead.

## Filtering

Press **f** to open the filter panel in place of the preview. It has three sections, and each row shows how many skills it would list:

- **Folders** shows where your skills live as a tree. A folder that leads to only one other folder merges into it, so `~/.codex/.tmp/plugins/plugins` is one row instead of four. → and ← open and close folders, and * opens every folder below the highlighted one.
- **Status** narrows to skills that are installed or not installed at the current targets, skills with invalid frontmatter, or skills that share a name with another skill.
- **Tags** lists the `type`, `category`, and `tags` values from skill frontmatter.

The skill list previews whichever row you highlight. Space selects the row and keeps the panel open, so you can combine a folder with a status or a tag. Enter selects the row and closes the panel. Esc closes the panel without selecting the highlighted row.

To read a large collection in pieces, select one folder, go through its skills, then press **]** for the next folder at the same level or **[** for the previous one. The steps skip folders with no matching skills. When a level runs out, the next step goes past the parent folder.

Search and filters combine. Each count reflects the search and the other filters, so with **Not installed** selected, the folder counts show where your uninstalled skills are. While searching, Tab opens the filter panel. Esc in the skill list clears the search and every filter. Filters last for the current session.

To tag a skill, add `type: marketing`, `category: writing`, or `tags: [marketing, writing]` to its YAML frontmatter. These fields also work inside a `metadata` mapping. Tags are lowercase, with spaces and underscores converted to hyphens.

## Scripts and agents

Four commands run without the interface. When you ask Claude Code or Codex to "install gap-finder for Pi and Codex", it can run:

```sh
tui-skills install gap-finder --agent pi,codex
```

```text
gap-finder (copy of ~/.claude/skills/gap-finder)
  pi     installed  ~/.agents/skills/gap-finder
  codex  installed  ~/.agents/skills/gap-finder
```

| Command | What it does |
| --- | --- |
| `add [DIR]` | Adds the skill in the current folder, or DIR, to the app's library. Asks each time whether to symlink or copy it. Without a `SKILL.md` in the folder, it adds each subfolder that has one |
| `list` | Prints each skill folder and the agents that have a skill by that name. `--search TEXT` and `--agent LIST` narrow the list |
| `install <skill>` | Copies the skill folder into each agent's skills folder, or links it with `--mode link` |
| `uninstall <skill>` | Moves each agent's copy or link to the app's trash, where Trash in the app can restore it |

To add a skill you're working on, run `tui-skills add` in its folder and answer `s` for a symlink, which picks up later edits, or `c` for a copy. Scripts can pipe the answer in: `printf 'copy\n' | tui-skills add`.

Every command takes `--json` and `--config-dir DIR`, every command except `add` takes `--project DIR`, and `tui-skills <command> --help` shows its options with examples. `install` and `uninstall` also take `--dry-run`, which reports what would change and runs the same checks as a real run. `--agent` takes `codex`, `claude-code`, `antigravity`, `pi`, or `all`, separated by commas. `claude` also works for Claude Code.

You can run the same command twice. Agents that already have a skill by that name show `already installed`, agents without it show `not installed` on uninstall, and nothing gets overwritten. If folders with different contents share a name, `install` stops and prints one command per folder with the path in place of the name. Copies that `install` made still match their source, so they don't count as a different skill. With a path, an agent's existing copy has to match that folder, and a different version stays put until you uninstall it.

Errors go to stderr with a command that fixes them, such as the right `--agent` value or a skill name that's one letter off. Exit status 0 means success, 1 means a skill wasn't found or an agent failed, and 2 means bad options. The full `list --json` for a home directory can run to hundreds of kilobytes, so have agents search instead.

## Discovery

The first launch scans your home directory, the app's library, and all configured user-wide targets, including hidden directories. Add directories anywhere on disk through Sources or `--root`.

The scanner looks for `SKILL.md`. Once it finds one, it treats that folder as a skill and stops searching inside it. It ignores Markdown files with other names. Skills with invalid frontmatter stay in the list so you can fix them.

Scans skip Git internals, virtual environments, `node_modules`, `Library`, and common caches by default. To find skills inside a skipped folder, add the skill directory itself in Sources. Check Help for permission errors. The scanner lists each physical folder once and skips symlink cycles.

After a scan that reads 2,000 folders or more, the app saves the folder listings in `scan-cache`. The next scan checks each folder's change time and reads only the folders that changed. The list opens with the skills from the last scan while that check runs. Every scan reads each `SKILL.md` again.

## Agent targets

| Agent | User-wide | Project-local |
| --- | --- | --- |
| Codex | `~/.agents/skills` | `<project>/.agents/skills` |
| Claude Code | `~/.claude/skills` | `<project>/.claude/skills` |
| Antigravity | `~/.gemini/config/skills` | `<project>/.agents/skills` |
| Pi | `~/.agents/skills` | `<project>/.agents/skills` |

Antigravity versions differ. Older standalone IDE installations use `~/.gemini/antigravity/skills` and `<project>/.agent/skills`. Change the user-wide target in Settings for older versions. To use any custom project target, set its absolute path as a target in Settings and leave the project field blank. The home scan also finds legacy folders such as `~/.codex/skills`.

Pi reads `.agents/skills` as well as its own `~/.pi/agent/skills` and `<project>/.pi/skills`, and a skill in both places conflicts. The app installs Pi skills only to `.agents/skills`, which Pi shares with Codex, and with Antigravity in projects, so one install serves all of them. The preview only checks whether a skill with that name exists in each target folder. It doesn't compare contents or check what an agent has loaded.

Reference documentation: [Codex](https://developers.openai.com/codex/skills/), [Claude Code](https://code.claude.com/docs/en/skills), [Antigravity](https://antigravity.google/docs/skills), [Pi](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/skills.md).

Restart or reload your agent after installing or editing skills. Pi supports `/reload`. The app only writes files. It doesn't change a running agent session or translate agent-specific instructions.

## Copies, links, and safety

- Copy installs `SKILL.md` plus supporting scripts, references, and assets. Copies are independent snapshots.
- Link installs a directory symlink. Edits affect every agent using the same source. Keep that source in place.
- The app won't overwrite an existing destination. Remove the previous installation through Apply, then apply again.
- Copy mode rejects embedded symlinks rather than following them outside the skill. Use link mode for those skills.
- Editing backs up the original Markdown and refuses to overwrite a file changed externally since the editor opened.
- Remove moves the whole selected skill directory, including supporting files. Removing a symlink moves only the link. The confirmation states which operation will happen.
- Restore won't overwrite an existing path. The app keeps trash and backups until you delete them yourself.
- The app does not execute skills. Review unfamiliar instructions and supporting files before enabling them in an agent.

Configuration and data live in `~/.config/tui-skills` by default, or `$TUI_SKILLS_HOME`:

```text
config.json   Saved preferences, created when you save Sources or Settings
scan-cache    Folder listings that make the next scan faster, safe to delete
library/      New skills
backups/      Original SKILL.md versions saved before edits
trash/        Removed folders or links and their original paths
```

The editor checks the `name` and `description` fields before saving. Names must use lowercase letters, numbers, and single hyphens, up to 64 characters. Descriptions must contain text, up to 1024 characters. Changing `name` does not rename the source folder. New installations use the new name.

## Development

```sh
npm install
npm test            # vitest: core logic, commands, and headless UI sessions
npm run typecheck
npm run build       # compiles src/ to dist/ and bundles the app
npm run assets      # rebuilds the README images from the real app
```

Tests use temporary directories and headless Ink sessions through `ink-testing-library`. They cover discovery, saved folder listings, exclusions, malformed skills, filtering, copying assets, symlinks, overwrite protection, backups, trash restoration, the commands, the editor's Vim keys, and UI operations. They do not install skills into your real agents.

`npm run assets` builds the app and drives it through a scripted session in a throwaway home directory full of demo skills. Headless Chrome renders each frame, and the script writes the social card and demo GIF at the top of this page to `docs/assets/`. Run it after you change a screen so the README matches the app. It needs Node 22, Google Chrome, and Python 3.

```text
src/cli.tsx          command-line flags and startup
src/commands.ts      add, list, install, and uninstall for scripts and agents
src/app.tsx          screens and key handling
src/components.tsx   panels, the key bar, the search field, and the editor's view
src/vim.ts           the editor's Vim keys, without Ink or React
src/core.ts          discovery, validation, installs, backups, and trash
src/filters.ts       the folder tree, filter counts, and folder steps
src/text.ts          display width, wrapping, and the Markdown preview
marketing/tools/     README image capture, not part of the app
docs/assets/         images this README shows
```

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and the checks to run before a pull request.

## License

[MIT](LICENSE) © SedWilliams
