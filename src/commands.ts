// Commands for scripts and coding agents. They print text or JSON and never load the terminal UI.
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import {
  AGENT_NAMES, Config, Store, absolute, compareGroups, installedNames, isSkillName, isSymlink, lexists, readSkill,
  resolveLoose, sameContents, scanGroups, skillFile, targetPaths, type InstallMode, type Skill,
} from "./core.js";
import { searchText } from "./filters.js";
import { pad, short, width } from "./text.js";

export const USAGE = `Usage: tui-skills [--root DIR]... [--project DIR] [--config-dir DIR]
       tui-skills <command> [options]

Find, edit, and install local coding-agent skills. Without a command, this opens
the interactive app.

Commands:
  add        Add the skill in this folder to the app's library
  list       List skills and the agents that have each one
  install    Copy or link a skill into agents' skills folders
  uninstall  Move a skill from agents' skills folders to the app's trash
  help       Show a command's options and examples

Options:
  --root DIR        Additional scan directory for this session, repeatable
  --project DIR     Project directory for project-local agent targets
  --config-dir DIR  Alternate app configuration and data directory
  -h, --help        Show this message

Examples:
  tui-skills
  tui-skills add
  tui-skills list --search writing --json
  tui-skills install gap-finder --agent pi,codex

Run tui-skills <command> --help for that command's options and examples.`;

const AGENT_OPTION = `  --agent LIST      Comma-separated agents: codex, claude-code, antigravity, pi,
                    or all. claude means claude-code`;

const HELP: Record<string, string> = {
  add: `Usage: tui-skills add [DIR] [options]

Adds the skill in DIR, the current folder by default, to the app's library so
the app lists it. When DIR has no SKILL.md, each subfolder with one is added.
The command asks every time whether to add a symlink, which shares later edits
to DIR, or a copy, which is an independent snapshot. To answer from a script,
pipe the answer in: printf 'copy\\n' | tui-skills add

Skills already in the library are skipped, and nothing is overwritten.

Options:
  --json            Print the result as JSON
  --config-dir DIR  Alternate app configuration and data directory
  -h, --help        Show this message

Examples:
  tui-skills add
  tui-skills add ~/dev/my-skills

Exits 0 when every skill is in the library. Exits 1 when an addition failed,
no skill was found, or the question went unanswered, and 2 for invalid options.`,

  list: `Usage: tui-skills list [options]

Lists every skill the scan finds and the agents that have a skill by that
name. Each name appears once. Other folders with a skill of that name, such as
installs for several agents, show as its copies. A full scan can list hundreds
of skills, so narrow it with --search or --agent before reading it into a
model's context.

Options:
  --search TEXT     Only skills whose name, description, or path contains TEXT
${AGENT_OPTION}. Shows only skills that
                    one of these agents has
  --json            Print a JSON array. Each item has name, description, path,
                    copies, installed, tags, and error. Each copy has path
                    and identical, which is false when its files differ.
                    installed lists agents, and error is null for a valid
                    skill
  --project DIR     Check DIR's project-local folders instead of user-wide ones
  --root DIR        Additional scan directory, repeatable
  --config-dir DIR  Alternate app configuration and data directory
  -h, --help        Show this message

Examples:
  tui-skills list
  tui-skills list --search writing --json
  tui-skills list --agent pi`,

  install: `Usage: tui-skills install <skill> --agent <agents> [options]

Copies or links a skill folder into each agent's skills folder. Agents that
already have the skill are skipped, so running a command twice is safe. The
command never overwrites an existing folder.

<skill> is a skill name from tui-skills list, or the path to a skill folder.
Use a path when several folders share a name. With a path, an agent counts as
having the skill only if its copy matches that folder.

Options:
${AGENT_OPTION}. Required
  --mode MODE       copy or link. Default copy. A link shares later edits to the
                    source folder
  --project DIR     Install into DIR's project-local folders instead of user-wide ones
  --dry-run         Report what would happen without changing anything
  --json            Print the result as JSON
  --root DIR        Additional scan directory to find the skill in, repeatable
  --config-dir DIR  Alternate app configuration and data directory
  -h, --help        Show this message

Examples:
  tui-skills install gap-finder --agent pi,codex
  tui-skills install gap-finder --agent all --mode link
  tui-skills install ./skills/seo-audit --agent claude --project .
  tui-skills install gap-finder --agent pi --dry-run --json

Exits 0 when every agent has the skill, or would with --dry-run. Exits 1 when
an agent failed or the skill wasn't found, and 2 for invalid options.`,

  uninstall: `Usage: tui-skills uninstall <skill> --agent <agents> [options]

Moves a skill's folder or link out of each agent's skills folder and into the
app's trash. Agents without the skill are skipped, so running a command twice
is safe. To restore a removed skill, open Trash in the app with t.

Options:
${AGENT_OPTION}. Required
  --project DIR     Remove from DIR's project-local folders instead of user-wide ones
  --dry-run         Report what would be removed without changing anything
  --json            Print the result as JSON
  --config-dir DIR  Alternate app configuration and data directory
  -h, --help        Show this message

Examples:
  tui-skills uninstall gap-finder --agent pi
  tui-skills uninstall gap-finder --agent all --dry-run
  tui-skills uninstall gap-finder --agent codex --project .

Exits 0 when none of the agents has the skill anymore, or would with --dry-run.
Exits 1 when a removal failed, and 2 for invalid options.`,
};

/** Bad options or arguments, which exit with 2. Other errors exit with 1. */
class UsageError extends Error {}

export interface Output {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Ask a question and return the answer, or undefined when input ends first. */
  ask: (question: string) => Promise<string | undefined>;
}

const SHARED = {
  agent: { type: "string", multiple: true, default: [] },
  project: { type: "string", default: "" },
  "config-dir": { type: "string" },
  json: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} satisfies ParseArgsOptionsConfig;
const ROOT = { root: { type: "string", multiple: true, default: [] } } satisfies ParseArgsOptionsConfig;
const DRY_RUN = { "dry-run": { type: "boolean", default: false } } satisfies ParseArgsOptionsConfig;
const OPTIONS = {
  add: { "config-dir": SHARED["config-dir"], json: SHARED.json, help: SHARED.help },
  list: { ...SHARED, ...ROOT, search: { type: "string", default: "" } },
  install: { ...SHARED, ...ROOT, ...DRY_RUN, mode: { type: "string", default: "copy" } },
  uninstall: { ...SHARED, ...DRY_RUN },
} satisfies Record<string, ParseArgsOptionsConfig>;
/** Every command's options, to tell option values from positional arguments. */
const ANY_OPTION = { ...OPTIONS.add, ...OPTIONS.list, ...OPTIONS.install, ...OPTIONS.uninstall };

type Outcome =
  | { status: "installed" | "already-installed" | "would-install" | "not-installed" | "would-remove" | "added"
      | "already-added" }
  | { status: "removed"; trash: string }
  | { status: "failed"; error: string };
type Result = Outcome & { agent: string; path: string };

/**
 * The command is the first positional argument, so options can come before it.
 * Without one, the caller opens the interactive app.
 */
export function findCommand(argv: string[]): { name: string; args: string[] } | undefined {
  const { tokens } = parseArgs({ args: argv, options: ANY_OPTION, allowPositionals: true, strict: false, tokens: true });
  const first = tokens.find((token) => token.kind === "positional");
  return first && { name: first.value, args: argv.toSpliced(first.index, 1) };
}

/** Run a command and return its exit status. */
export async function run(name: string, args: string[], io: Output): Promise<number> {
  try {
    if (name === "add") return await add(args, io);
    if (name === "list") return await list(args, io);
    if (name === "install") return await install(args, io);
    if (name === "uninstall") return await uninstall(args, io);
    if (name === "help") return help(args, io);
    throw new UsageError(`Unknown command "${name}". The commands are add, list, install, uninstall, and help.`);
  } catch (exc) {
    io.err(`tui-skills: ${(exc as Error).message}\n`);
    return exc instanceof UsageError ? 2 : 1;
  }
}

function help(args: string[], io: Output): number {
  const { positionals } = parseArgs({ args, options: ANY_OPTION, allowPositionals: true, strict: false });
  const [topic = "help", ...rest] = positionals;
  if (rest.length || (topic !== "help" && !Object.hasOwn(HELP, topic))) {
    throw new UsageError(`No help for "${positionals.join(" ")}". The commands are add, list, install, uninstall, and help.`);
  }
  return print(io, topic === "help" ? USAGE : HELP[topic]);
}

async function add(args: string[], io: Output): Promise<number> {
  const { values, positionals } = parse("add", () => parseArgs({ args, options: OPTIONS.add, allowPositionals: true }));
  if (values.help) return print(io, HELP.add);
  if (positionals.length > 1) throw new UsageError("add takes at most one folder:\n  tui-skills add ~/my-skills");
  const { config } = setup({ ...values, project: "" });
  const library = absolute(config.library);
  const skills = skillsIn(positionals[0] ?? ".");
  const dest = (skill: Skill) => path.join(library, skill.name);
  const outcomes = new Map<Skill, Outcome>();
  for (const skill of skills) {
    if (skill.error) outcomes.set(skill, { status: "failed", error: `${short(skillFile(skill))} is invalid: ${skill.error}` });
    else if (!lexists(dest(skill))) continue;
    else if (sameContents(skill.directory, dest(skill))) outcomes.set(skill, { status: "already-added" });
    else outcomes.set(skill, { status: "failed", error: `A different ${skill.name} is already in the library at `
      + `${short(dest(skill))}. Rename or remove one of them, then run this command again.` });
  }
  const pending = skills.filter((skill) => !outcomes.has(skill));
  const mode = pending.length ? await askMode(io, pending.map((skill) => skill.name)) : undefined;
  const store = new Store(config);
  for (const skill of pending) {
    try {
      store.install(skill, library, mode!);
      outcomes.set(skill, { status: "added" });
    } catch (exc) {
      outcomes.set(skill, { status: "failed", error: (exc as Error).message });
    }
  }

  const results = skills.map((skill) => ({ skill: skill.name, source: skill.directory, path: dest(skill),
    ...outcomes.get(skill)! }));
  if (values.json) print(io, JSON.stringify({ library, mode: mode ?? null, results }, null, 2));
  else {
    report(io, `${mode ? `${mode === "link" ? "Symlinked" : "Copied"} into` : "Library:"} ${short(library)}`,
      results.map((result) => [result.skill, result]));
  }
  return results.some((result) => result.status === "failed") ? 1 : 0;
}

/** The skill in a folder, or else the skills in its subfolders. */
function skillsIn(value: string): Skill[] {
  const directory = absolute(value);
  if (fs.existsSync(path.join(directory, "SKILL.md"))) return [readSkill(directory)];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (exc) {
    throw new Error(`Cannot read ${short(directory)}: ${(exc as Error).message}`);
  }
  const skills = entries.map((entry) => path.join(directory, entry.name))
    .filter((child) => fs.existsSync(path.join(child, "SKILL.md"))).sort().map(readSkill);
  if (!skills.length) throw new Error(`No SKILL.md in ${short(directory)} or its subfolders`);
  return skills;
}

/** Ask whether to symlink or copy, until the answer is one of them. */
async function askMode(io: Output, names: string[]): Promise<InstallMode> {
  const what = names.length === 1 ? names[0] : `${names.length} skills (${names.join(", ")})`;
  for (let question = `Add ${what} to the library as a symlink or a copy? [s/c] `; ;
    question = "Type s for a symlink or c for a copy: ") {
    const answer = (await io.ask(question))?.trim().toLowerCase();
    if (answer === undefined) throw new Error("No answer, so nothing was added. To answer from a script, run:\n"
      + "  printf 'copy\\n' | tui-skills add");
    if (["s", "symlink", "l", "link"].includes(answer)) return "link";
    if (["c", "copy"].includes(answer)) return "copy";
  }
}

async function list(args: string[], io: Output): Promise<number> {
  const { values, positionals } = parse("list", () => parseArgs({ args, options: OPTIONS.list, allowPositionals: true }));
  if (values.help) return print(io, HELP.list);
  if (positionals.length) {
    throw new UsageError("list takes no arguments. To search, run:\n"
      + `  tui-skills list --search ${quote(positionals.join(" "))}`);
  }
  const only = values.agent.length ? chooseAgents(values.agent, "tui-skills list --agent pi") : undefined;
  const { config, targets } = setup(values);
  const [groups, errors] = await scanGroups(config);
  if (errors.length) io.err(`tui-skills: skipped ${errors.length} unreadable folders, such as ${errors[0]}\n`);
  // Codex and Pi can share a directory. Read each distinct target only once.
  const byTarget = new Map([...new Set(Object.values(targets))].map((dir) => [dir, installedNames({ dir })]));
  const agentsOf = (skill: Skill) => AGENT_NAMES.filter((agent) => byTarget.get(targets[agent])!.has(skill.name));
  const query = values.search.toLowerCase();
  const shown = await compareGroups(groups.filter(([skill, copies]) => (!query || searchText(skill, copies).includes(query))
    && (!only || agentsOf(skill).some((agent) => only.includes(agent)))));
  if (values.json) {
    const items = shown.map((skill) => ({ name: skill.name, description: skill.description, path: skill.directory,
      copies: skill.copies.map((copy) => ({ path: copy.directory, identical: copy.identical })),
      installed: agentsOf(skill).map(slug), tags: skill.tags, error: skill.error || null }));
    return print(io, JSON.stringify(items, null, 2));
  }
  if (!shown.length) {
    io.err("No skills found.\n");
    return 0;
  }
  return print(io, table(shown.map((skill) => [skill.name, agentsOf(skill).map(slug).join(",") || "-",
    short(skill.directory) + copyCount(skill)
      + (skill.error ? `  invalid: ${skill.error}` : "")])));
}

/** How many other folders have the skill, such as " (+3 copies, 1 differs)". */
function copyCount({ copies }: Skill): string {
  if (!copies.length) return "";
  const differ = copies.filter((copy) => !copy.identical).length;
  return ` (+${copies.length} ${copies.length === 1 ? "copy" : "copies"}${differ ? `, ${differ} ${differ === 1 ? "differs" : "differ"}` : ""})`;
}

async function install(args: string[], io: Output): Promise<number> {
  const { values, positionals, tokens } = parse("install",
    () => parseArgs({ args, options: OPTIONS.install, allowPositionals: true, tokens: true }));
  if (values.help) return print(io, HELP.install);
  if (positionals.length !== 1) {
    throw new UsageError("install takes one skill name or folder:\n  tui-skills install gap-finder --agent pi,codex");
  }
  const [wanted] = positionals;
  const agents = chooseAgents(values.agent, `tui-skills install ${quote(wanted)} --agent pi,codex`);
  const { mode } = values;
  if (mode !== "copy" && mode !== "link") throw new UsageError(`--mode must be copy or link, not "${mode}"`);
  const { config, targets } = setup(values);
  const store = new Store(config);
  // This command again with another skill, for errors that offer a choice.
  const at = tokens.find((token) => token.kind === "positional")!.index;
  const retry = (skill: string) => ["tui-skills", "install", ...args.toSpliced(at, 1, skill)].map(quote).join(" ");

  // A path names one folder. A name can match several, so it is looked up only for agents without the skill.
  const isPath = wanted.includes("/") || wanted.startsWith(".") || wanted.startsWith("~");
  let source = isPath ? skillAt(wanted) : undefined;
  const name = source?.name ?? wanted;
  const dest = (agent: string) => path.join(targets[agent], name);
  const outcomes = new Map<string, Outcome>();
  for (const agent of agents) {
    if (!lexists(dest(agent))) continue;
    if (source ? sameContents(source.directory, dest(agent)) : fs.existsSync(path.join(dest(agent), "SKILL.md"))) {
      outcomes.set(agent, { status: "already-installed" });
    } else {
      const uninstall = ["tui-skills", "uninstall", name, "--agent", slug(agent),
        ...(values.project ? ["--project", values.project] : []),
        ...(values["config-dir"] ? ["--config-dir", values["config-dir"]] : [])].map(quote).join(" ");
      outcomes.set(agent, { status: "failed", error: source
        ? `A different ${name} is already there. To replace it, run ${uninstall}, then run this command again.`
        : `${short(dest(agent))} exists but has no SKILL.md. Move it away, then run this command again.` });
    }
  }
  const pending = agents.filter((agent) => !outcomes.has(agent));
  if (pending.length) {
    const skill = source ??= await findSkill(config, name, retry);
    const shared = new Map<string, Outcome>(); // Agents that share a folder share one installation.
    for (const agent of pending) {
      const key = path.join(resolveLoose(targets[agent]), name);
      let outcome = shared.get(key);
      if (!outcome) {
        try {
          if (values["dry-run"]) store.checkInstall(skill, targets[agent], mode);
          else store.install(skill, targets[agent], mode);
          outcome = { status: values["dry-run"] ? "would-install" : "installed" };
        } catch (exc) {
          outcome = { status: "failed", error: (exc as Error).message };
        }
        shared.set(key, outcome);
      }
      outcomes.set(agent, outcome);
    }
  }

  const results: Result[] = agents.map((agent) => ({ agent: slug(agent), path: dest(agent), ...outcomes.get(agent)! }));
  if (values.json) print(io, JSON.stringify({ skill: name, source: source?.directory ?? null, mode, results }, null, 2));
  else report(io, source ? `${name} (${mode === "link" ? "link to" : "copy of"} ${short(source.directory)})` : name,
    results.map((result) => [result.agent, result]));
  return results.some((result) => result.status === "failed") ? 1 : 0;
}

async function uninstall(args: string[], io: Output): Promise<number> {
  const { values, positionals } = parse("uninstall",
    () => parseArgs({ args, options: OPTIONS.uninstall, allowPositionals: true }));
  if (values.help) return print(io, HELP.uninstall);
  if (positionals.length !== 1) {
    throw new UsageError("uninstall takes one skill name:\n  tui-skills uninstall gap-finder --agent pi");
  }
  const [name] = positionals;
  if (!isSkillName(name)) {
    throw new UsageError(`"${name}" isn't a skill name. Names use lowercase letters, numbers, and hyphens:\n`
      + "  tui-skills uninstall gap-finder --agent pi");
  }
  const agents = chooseAgents(values.agent, `tui-skills uninstall ${name} --agent pi`);
  const { config, targets } = setup(values);
  const store = new Store(config);
  const dest = (agent: string) => path.join(targets[agent], name);
  const key = (agent: string) => path.join(resolveLoose(targets[agent]), name);
  const warnings: string[] = [];
  const remove = (agent: string): Outcome => {
    const target = dest(agent);
    if (!lexists(target)) return { status: "not-installed" };
    // Agents left out of this command lose the skill too if they share the folder or link to it.
    const losing = AGENT_NAMES.filter((other) => !agents.includes(other) && (key(other) === key(agent)
      || (!isSymlink(target) && isSymlink(dest(other)) && resolveLoose(dest(other)) === resolveLoose(target))));
    try {
      if (values["dry-run"]) store.checkTrash(target);
      const outcome: Outcome = values["dry-run"]
        ? { status: "would-remove" } : { status: "removed", trash: store.trash(target) };
      warnings.push(...losing.map((other) => `${slug(other)} also uses ${short(target)}, so it loses ${name} too.`));
      return outcome;
    } catch (exc) {
      return { status: "failed", error: (exc as Error).message };
    }
  };
  const shared = new Map<string, Outcome>(); // Agents that share a folder share one removal.
  const results: Result[] = agents.map((agent) => {
    const outcome = shared.get(key(agent)) ?? remove(agent);
    shared.set(key(agent), outcome);
    return { agent: slug(agent), path: dest(agent), ...outcome };
  });

  if (values.json) print(io, JSON.stringify({ skill: name, results, warnings }, null, 2));
  else {
    const removed = results.some((result) => result.status === "removed");
    report(io, name, results.map((result) => [result.agent, result]),
      [...warnings.map((warning) => `warning: ${warning}`), ...(removed ? ["To restore, open Trash in the app with t."] : [])]);
  }
  return results.some((result) => result.status === "failed") ? 1 : 0;
}

/** Turn parseArgs errors into usage errors that point to the command's help. */
function parse<T>(command: string, parser: () => T): T {
  try {
    return parser();
  } catch (exc) {
    throw new UsageError(`${(exc as Error).message}\nRun tui-skills ${command} --help for options and examples.`);
  }
}

/** The configuration with this run's --root folders, and the user-wide or --project agent folders. */
function setup(values: { "config-dir"?: string; root?: string[]; project: string }) {
  let config: Config;
  try {
    config = Config.load(values["config-dir"] ? absolute(values["config-dir"]) : undefined);
  } catch (exc) {
    throw new Error(`Could not load configuration: ${(exc as Error).message}`);
  }
  config.roots.push(...(values.root ?? []).map(absolute));
  try {
    return { config, targets: targetPaths(config, values.project) };
  } catch (exc) {
    throw new UsageError(`${(exc as Error).message}: ${values.project}`);
  }
}

/** Command-line agent names: codex, claude-code, antigravity, and pi. */
const slug = (agent: string) => agent.toLowerCase().replaceAll(" ", "-");

/** The agents named by --agent values such as "pi,codex" or "all", in order and without repeats. */
function chooseAgents(values: string[], example: string): string[] {
  const choices = "codex, claude-code, antigravity, pi, or all";
  const words = values.flatMap((value) => value.split(",")).map((word) => word.trim().toLowerCase()).filter(Boolean);
  if (!words.length) throw new UsageError(`Choose agents with --agent: ${choices}.\n  ${example}`);
  return [...new Set(words.flatMap((word) => {
    if (word === "all") return AGENT_NAMES;
    const agent = AGENT_NAMES.find((a) => slug(a) === word) ?? (word === "claude" ? "Claude Code" : undefined);
    if (!agent) throw new UsageError(`Unknown agent "${word}". Choose from ${choices}.\n  ${example}`);
    return [agent];
  }))];
}

/** The valid skill in a folder, or in the folder of a SKILL.md path. */
function skillAt(value: string): Skill {
  let directory = absolute(value);
  if (path.basename(directory) === "SKILL.md") directory = path.dirname(directory);
  if (!fs.existsSync(path.join(directory, "SKILL.md"))) throw new Error(`No SKILL.md in ${short(directory)}`);
  const skill = readSkill(directory);
  if (skill.error) throw invalid(skill);
  return skill;
}

const invalid = (skill: Skill) =>
  new Error(`${short(skillFile(skill))} is invalid: ${skill.error}. Fix it, then run this command again.`);

/**
 * The valid skill with this name. Discovery lists the name once, at a folder that isn't an agent's copy
 * when there is one. When valid copies differ from it, the error lists a command for each folder.
 */
async function findSkill(config: Config, name: string, retry: (skill: string) => string): Promise<Skill> {
  const [groups] = await scanGroups(config);
  const group = groups.find(([skill]) => skill.name === name);
  if (group) {
    if (group[0].error) throw invalid(group[0]); // Valid copies come first.
    const [match] = await compareGroups([group]);
    const others = match.copies.filter((copy) => !copy.identical && !copy.error);
    if (!others.length) return match;
    throw new Error(`${others.length + 1} skills are named ${name}. Choose one by its folder:\n`
      + [match, ...others].map((skill) => `  ${retry(short(skill.directory))}`).join("\n"));
  }
  const near = similar(groups.filter(([skill]) => !skill.error).map(([skill]) => skill.name), name);
  const guesses = near.length ? ` Did you mean:\n${near.map((guess) => `  ${retry(guess)}`).join("\n")}` : "";
  throw new Error(`No skill named ${name}.${guesses}\n`
    + `To search names, descriptions, and paths, run tui-skills list --search ${quote(name)}`);
}

/** Up to five names within a few edits of `wanted` or containing it, closest first. */
function similar(names: string[], wanted: string): string[] {
  const target = wanted.toLowerCase();
  return names.map((name) => ({ name, edits: distance(name, target) }))
    .filter(({ name, edits }) => edits <= Math.max(2, target.length / 4) || (target.length >= 3 && name.includes(target)))
    .sort((a, b) => a.edits - b.edits || a.name.localeCompare(b.name))
    .slice(0, 5).map(({ name }) => name);
}

/** Levenshtein distance: the fewest single-character edits that turn one string into the other. */
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length];
}

/** Quote an argument for a POSIX shell when it needs it. A quoted ~/ still works, since paths go through `absolute`. */
const quote = (arg: string) => (/^[\w@%+=:,./~-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);

/** Rows padded into aligned columns. The last column isn't padded. */
function table(rows: string[][], indent = ""): string {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => width(row[i]))));
  return rows.map((row) => indent + row.map((cell, i) => (i < row.length - 1 ? pad(cell, widths[i]) : cell)).join("  "))
    .join("\n");
}

/** Results as text, with a row for each agent or skill, then any errors and notes. */
function report(io: Output, title: string, results: [label: string, Outcome & { path: string }][],
  notes: string[] = []): void {
  const rows = table(results.map(([label, result]) => [label, result.status.replaceAll("-", " "), short(result.path)]),
    "  ");
  const errors = results.flatMap(([label, result]) => (result.status === "failed" ? [`${label}: ${result.error}`] : []));
  print(io, [title, rows, ...errors, ...notes].join("\n"));
}

function print(io: Output, text: string): number {
  io.out(text + "\n");
  return 0;
}
