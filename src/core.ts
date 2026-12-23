// Filesystem operations, kept independent of the terminal UI.
import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { load as loadYaml } from "js-yaml";
import { Listings } from "./listings.js";

export const AGENTS: Record<string, readonly [userWide: string, projectLocal: string]> = {
  Codex: [".agents/skills", ".agents/skills"],
  "Claude Code": [".claude/skills", ".claude/skills"],
  Antigravity: [".gemini/config/skills", ".agents/skills"],
  Pi: [".agents/skills", ".agents/skills"],
};
export const AGENT_NAMES = Object.keys(AGENTS);
export const DEFAULT_EXCLUDES = [
  ".git", ".venv", "venv", "__pycache__", "node_modules", ".Trash",
  "Library", ".cache", "Caches", ".npm", ".local/share/Trash",
];
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const isSkillName = (value: string) => value.length <= 64 && NAME.test(value);

export function absolute(value: string): string {
  const expanded = value === "~" || value.startsWith("~/") ? os.homedir() + value.slice(1) : value;
  return path.resolve(expanded);
}

/** Resolve links in the part of `p` that exists, and keep the missing rest as written. */
export function resolveLoose(p: string): string {
  const full = path.resolve(p);
  try {
    return fs.realpathSync(full);
  } catch {
    const parent = path.dirname(full);
    return parent === full ? full : path.join(resolveLoose(parent), path.basename(full));
  }
}

/** True for any existing path, including broken symlinks. */
export function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isInside(child: string, ancestor: string): boolean {
  const rel = path.relative(ancestor, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.tui-skills-${randomBytes(6).toString("hex")}`);
  try {
    fs.writeFileSync(temp, text, { encoding: "utf-8", flag: "wx" });
    if (fs.existsSync(file)) fs.chmodSync(temp, fs.statSync(file).mode & 0o777);
    fs.renameSync(temp, file);
  } finally {
    if (lexists(temp)) fs.unlinkSync(temp);
  }
}

export class Config {
  constructor(
    public home: string,
    public roots: string[],
    public library: string,
    public targets: Record<string, string>,
    public excludes: string[] = [...DEFAULT_EXCLUDES],
  ) {}

  static load(home?: string): Config {
    home = home ?? absolute(process.env.TUI_SKILLS_HOME || "~/.config/tui-skills");
    const file = path.join(home, "config.json");
    if (fs.existsSync(file)) return Config.fromText(home, fs.readFileSync(file, "utf-8"));
    const targets = Object.fromEntries(
      Object.entries(AGENTS).map(([name, paths]) => [name, path.join(os.homedir(), paths[0])]),
    );
    return new Config(home, [os.homedir()], path.join(home, "library"), targets);
  }

  static fromText(home: string, text: string): Config {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (exc) {
      throw new Error(`Invalid JSON: ${(exc as Error).message}`);
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Configuration must be a JSON object");
    }
    const { roots, targets, library, excludes = DEFAULT_EXCLUDES } = data as Record<string, unknown>;
    const nonempty = (x: unknown) => typeof x === "string" && x.trim() !== "";
    if (!Array.isArray(roots) || !roots.every(nonempty)) {
      throw new Error("roots must be a list of nonempty paths");
    }
    if (!targets || typeof targets !== "object" || Array.isArray(targets)
        || Object.keys(targets).sort().join("\n") !== [...AGENT_NAMES].sort().join("\n")) {
      throw new Error("targets must contain Codex, Claude Code, Antigravity, and Pi");
    }
    if (!Object.values(targets).every(nonempty)) throw new Error("Each target must be a nonempty path");
    if (!nonempty(library)) throw new Error("library must be a nonempty path");
    if (!Array.isArray(excludes) || !excludes.every((x) => typeof x === "string")) {
      throw new Error("excludes must be a list of directory names or path suffixes");
    }
    return new Config(home, roots as string[], library as string,
      targets as Record<string, string>, excludes as string[]);
  }

  text(): string {
    return JSON.stringify({ roots: this.roots, library: this.library,
      targets: this.targets, excludes: this.excludes }, null, 2) + "\n";
  }

  save(): void {
    atomicWrite(path.join(this.home, "config.json"), this.text());
  }

  scanRoots(): string[] {
    // Explicit roots are scanned even when their ancestors are excluded.
    return [this.library, ...Object.values(this.targets), ...this.roots].map(absolute);
  }
}

export interface Skill {
  directory: string;
  name: string;
  description: string;
  text: string;
  error: string;
  /** Frontmatter type, category, and tags: lowercase, hyphenated, and sorted. */
  tags: string[];
  /** Other folders with a skill of this name, such as installs for other agents. Empty on a copy itself. */
  copies: Copy[];
}

/** Another folder's skill with the same name. `identical` means it holds the same files with the same contents. */
export type Copy = Skill & { identical: boolean };

export const skillFile = (skill: Skill) => path.join(skill.directory, "SKILL.md");

/** A copy is an independent snapshot. A link is a directory symlink that shares later edits. */
export type InstallMode = "copy" | "link";

/** SKILL.md frontmatter, with the two fields every skill needs. */
type Frontmatter = Record<string, unknown> & { name: string; description: string };

export function metadata(text: string): Frontmatter {
  const lines = text.split(/\r?\n/);
  if (text === "" || lines[0].trim() !== "---") {
    throw new Error("SKILL.md needs YAML frontmatter starting with ---");
  }
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (end === -1) throw new Error("Missing closing --- for frontmatter");
  let data: unknown;
  try {
    data = loadYaml(lines.slice(1, end).join("\n"));
  } catch (exc) {
    throw new Error(`Invalid YAML: ${(exc as Error).message}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Frontmatter must be a YAML mapping");
  }
  const { name, description } = data as Record<string, unknown>;
  if (typeof name !== "string" || !isSkillName(name)) {
    throw new Error("name must be 1-64 lowercase letters, numbers, and single hyphens");
  }
  if (typeof description !== "string" || !description.trim() || description.length > 1024) {
    throw new Error("description must be nonempty text, at most 1024 characters");
  }
  return data as Frontmatter;
}

function parseSkill(directory: string, read: () => string): Skill {
  let text = "";
  try {
    text = read();
    const data = metadata(text);
    const nested = data.metadata && typeof data.metadata === "object"
      ? data.metadata as Record<string, unknown> : {};
    const tags = [data.type, data.category, data.tags, nested.type, nested.category, nested.tags]
      .flatMap((value) => Array.isArray(value) ? value : [value])
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim().toLowerCase().replace(/[\s_]+/g, "-"));
    return { directory, name: data.name, description: data.description, text, error: "",
      tags: [...new Set(tags.filter(Boolean))].sort(), copies: [] };
  } catch (exc) {
    return { directory, name: path.basename(directory), description: "Invalid skill", text,
      error: (exc as Error).message, tags: [], copies: [] };
  }
}

export function readSkill(directory: string): Skill {
  return parseSkill(directory, () => fs.readFileSync(path.join(directory, "SKILL.md"), "utf-8"));
}

// Callback-based readFile has lower overhead for many small files on Node 22.
const readFile = promisify(fs.readFile);

async function readSkillAsync(directory: string): Promise<Skill> {
  let text: string;
  try {
    text = await readFile(path.join(directory, "SKILL.md"), "utf-8");
  } catch (exc) {
    return parseSkill(directory, () => { throw exc; });
  }
  return parseSkill(directory, () => text);
}

export const byNameThenPath = (a: Skill, b: Skill) => {
  const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
  if (x !== y) return x < y ? -1 : 1;
  return a.directory < b.directory ? -1 : a.directory > b.directory ? 1 : 0;
};

/** Directories read at once. Sequential awaits leave the disk and thread pool mostly idle. */
const SCAN_CONCURRENCY = 32;
/** How long a scan checks known folders, in milliseconds, before it lets the app handle keys and draw. */
const SCAN_SLICE = 6;
/** Save the listings after a scan that read this many folders. Reading fewer takes less time than saving. */
const SAVE_AFTER = 2000;

/** Receives the skills found so far, unsorted, as a scan goes. `known` marks the list that the last scan saved. */
type Progress = (skills: Skill[], known?: boolean) => void;

/** Find every directory containing SKILL.md under the configured roots. */
export async function discover(
  config: Config, cancelled: () => boolean = () => false, progress?: Progress,
): Promise<[Skill[], string[]]> {
  const [groups, errors] = await scanGroups(config, cancelled, progress);
  return [await compareGroups(groups, cancelled), errors];
}

type SkillGroup = [primary: Skill, copies: Skill[]];

const childPath = (directory: string, name: string) => (directory.endsWith("/") ? directory : directory + "/") + name;

/**
 * The path a link in the folder `real` points to, if that follows from the text alone. A target with .. after a
 * folder name depends on whether that folder is a link itself, so it has none.
 */
function plainTarget(real: string, target: string): string | undefined {
  let up = 0;
  while (target.startsWith("../", up)) {
    up += 3;
    real = path.dirname(real);
  }
  const rest = target.slice(up);
  return rest && !rest.startsWith("/") && !rest.includes("..") ? childPath(real, rest) : undefined;
}

/** Commands can narrow the results by name or path before comparing supporting files. */
export async function scanGroups(
  config: Config, cancelled: () => boolean = () => false, progress?: Progress, saveAfter = SAVE_AFTER,
): Promise<[SkillGroup[], string[]]> {
  const skills: Skill[] = [];
  const errors: string[] = [];
  const visited = new Set<string>();
  const excludedNames = new Set(config.excludes);
  const suffixes = config.excludes.filter((rule) => rule.includes("/")).map((rule) => "/" + rule);
  const trash = resolveLoose(path.join(config.home, "trash"));
  const backups = resolveLoose(path.join(config.home, "backups"));
  const fail = (directory: string, exc: unknown) => {
    if (errors.length < 100) errors.push(`${directory}: ${(exc as Error).message}`);
  };

  // Listings hold no excluded folders, so they are only good for the same exclusions. Only the home directory's
  // file system is trusted to report changes. Network and FAT drives may not.
  const cacheFile = path.join(config.home, "scan-cache");
  const roots = config.scanRoots();
  const device = fs.statSync(os.homedir(), { throwIfNoEntry: false })?.dev ?? -1;
  const known = Listings.load(cacheFile, config.excludes, roots);
  const found = new Listings();
  let reads = 0;

  /** `real` is the resolved path, `folder` its number in `found`, and `before` its number in `known` or -1. */
  type Folder = { directory: string; real: string; folder: number; before: number };
  /** `real` is the resolved path of the folder that holds the link. `index` is the link's number in `found`. */
  type Link = { directory: string; real: string; index: number };

  /** Mark a folder as visited. False if it already was, or if the scan leaves it out. */
  const claim = (real: string) => {
    if (visited.has(real) || real === trash || real === backups) return false;
    visited.add(real);
    return true;
  };

  /** Skills to show while the scan runs: the ones it found, and the ones from the last scan that still exist. */
  const early = new Map<string, Skill>();
  const shown: Skill[] = [];
  const addSkill = async (directory: string) => {
    let skill = early.get(directory);
    if (!skill) {
      skill = await readSkillAsync(directory);
      shown.push(skill);
      progress?.(shown);
    }
    skills.push(skill);
    found.skillFolders.push(directory);
  };

  const read = async ({ directory, real, folder, before }: Folder, queue: Folder[], links: Link[]) => {
    const readAt = Date.now();
    reads++;
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    const marker = entries.find((e) => e.name === "SKILL.md");
    if (marker && (marker.isFile() || (marker.isSymbolicLink() && isFile(path.join(directory, marker.name))))) {
      found.skills[folder] = 1;
      // What a linked SKILL.md points to can go away without a change to this folder.
      if (marker.isFile()) found.settle(folder, directory, device, readAt);
      // Assets and references are part of this skill, not scan roots.
      return addSkill(directory);
    }
    const earlier = known.subfolders(before);
    found.firstFolder[folder] = found.names.length;
    found.firstLink[folder] = found.linkNames.length;
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (excludedNames.has(entry.name)) continue;
      const child = childPath(directory, entry.name);
      if (suffixes.some((suffix) => child.endsWith(suffix))) continue;
      if (entry.isDirectory()) {
        // A plain subdirectory's real path is its parent's real path plus its name, so only roots and symlinks
        // need a realpath call to detect cycles.
        queue.push({ directory: child, real: real === directory ? child : childPath(real, entry.name),
          folder: found.add(entry.name), before: earlier.get(entry.name) ?? -1 });
      } else {
        links.push({ directory: child, real, index: found.addLink(entry.name, "", 0) });
      }
    }
    found.folderCount[folder] = found.names.length - found.firstFolder[folder];
    found.linkCount[folder] = found.linkNames.length - found.firstLink[folder];
    if (!marker) found.settle(folder, directory, device, readAt);
  };

  /** Use the listing from an earlier scan. Returns false if the folder has to be read. */
  const reuse = ({ directory, real, folder, before }: Folder, queue: Folder[], links: Link[]) => {
    if (!known.current(before, directory, device)) return false;
    found.times[folder] = known.times[before];
    found.skills[folder] = known.skills[before];
    found.firstFolder[folder] = found.names.length;
    found.folderCount[folder] = known.folderCount[before];
    found.firstLink[folder] = found.linkNames.length;
    found.linkCount[folder] = known.linkCount[before];
    const folders = known.firstFolder[before];
    for (let i = folders; i < folders + known.folderCount[before]; i++) {
      const name = known.names[i];
      const child = childPath(directory, name);
      queue.push({ directory: child, real: real === directory ? child : childPath(real, name), folder: found.add(name), before: i });
    }
    const first = known.firstLink[before];
    for (let i = first; i < first + known.linkCount[before]; i++) {
      const name = known.linkNames[i];
      const index = found.addLink(name, known.linkTargets[i], known.linkSeen[i]);
      if (!known.linkSeen[i]) links.push({ directory: childPath(directory, name), real, index });
    }
    return true;
  };

  /** Whether a link leads to a folder the scan has visited, going by a target that is known already. */
  const seen = ({ real, index }: Link) => {
    const target = found.linkTargets[index] && plainTarget(real, found.linkTargets[index]);
    if (!target || !visited.has(target)) return false;
    found.linkSeen[index] = 1;
    return true;
  };

  const followLink = async (link: Link, queue: Folder[]) => {
    const { directory } = link;
    let real: string;
    try {
      if (!found.linkTargets[link.index]) {
        found.linkTargets[link.index] = await fsp.readlink(directory);
        // The regular tree is complete, so a link into it needs no further calls.
        if (seen(link)) return;
      }
      if (!(await fsp.stat(directory)).isDirectory()) return;
      real = await fsp.realpath(directory);
    } catch {
      return; // Broken links are not directories.
    }
    queue.push(walk(directory, real));
  };

  /** The first folder of a walk. */
  const walk = (directory: string, real: string): Folder => {
    const folder = found.add("");
    found.starts.set(directory, { real, folder });
    return { directory, real, folder, before: known.start(directory, real) };
  };

  // Show the skills from the last scan first. The walk below decides which of them stay.
  if (progress && known.skillFolders.length) {
    let next = 0;
    await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, async () => {
      while (next < known.skillFolders.length && !cancelled()) {
        const directory = known.skillFolders[next++];
        const skill = await readSkillAsync(directory);
        if (!skill.text) continue; // Gone, moved, or empty.
        early.set(directory, skill);
        shown.push(skill);
      }
    }));
    progress(shown, true);
  }

  // Roots run one after another so the library and agent targets claim their skills
  // before a broader root such as the home directory reaches the same folders.
  for (let root of roots) {
    if (cancelled()) break;
    try {
      if (isFile(root)) root = path.dirname(root);
      const queue: Folder[] = [walk(root, await fsp.realpath(root))];
      // Linked directories wait until the regular tree is done, so a folder reachable both
      // directly and through a link is listed at its real location.
      let links: Link[] = [];
      let following: Link[] = [];
      let active = 0;
      let next = 0;
      let nextLink = 0;
      await new Promise<void>((resolve) => {
        const start = (directory: string, work: Promise<void>) => {
          active++;
          void work.catch((exc) => fail(directory, exc)).finally(() => {
            active--;
            pump();
          });
        };
        let paused = false;
        const pump = () => {
          if (paused) return;
          const until = performance.now() + SCAN_SLICE;
          // Breadth-first traversal reaches skills in other branches before spending
          // the whole scan on one deep, unrelated directory tree.
          for (let steps = 1; active < SCAN_CONCURRENCY && !cancelled(); steps++) {
            if (steps % 64 === 0 && performance.now() > until) {
              paused = true;
              setImmediate(() => {
                paused = false;
                pump();
              });
              return;
            }
            if (nextLink < following.length) {
              const link = following[nextLink++];
              if (!seen(link)) start(link.directory, followLink(link, queue));
            } else if (next < queue.length) {
              const folder = queue[next++];
              if (!claim(folder.real)) continue;
              if (!reuse(folder, queue, links)) start(folder.directory, read(folder, queue, links));
              else if (found.skills[folder.folder]) start(folder.directory, addSkill(folder.directory));
            } else {
              if (active || !links.length) break;
              [following, links, nextLink] = [links, [], 0];
              queue.length = next = 0;
            }
          }
          if (active === 0) resolve();
        };
        pump();
      });
    } catch (exc) {
      if ((exc as NodeJS.ErrnoException).code !== "ENOENT") fail(root, exc);
    }
  }
  if (reads >= saveAfter && !cancelled()) void found.save(cacheFile, config.excludes, roots);
  return [copyGroups(skills.sort(byNameThenPath), Object.values(config.targets).map(absolute)), errors];
}

/**
 * List each skill name once, with the other folders that have it as copies, such as installs for several agents.
 * The entry's folder is a valid one that isn't an agent's copy when there is one. `skills` must be sorted by name.
 */
function copyGroups(skills: Skill[], targets: string[]): SkillGroup[] {
  const agentFolders = [...new Set([...targets, ...Object.values(AGENTS).flat()])];
  const isAgentCopy = (skill: Skill) => {
    const parent = path.dirname(skill.directory);
    return agentFolders.some((folder) => parent === folder || parent.endsWith(path.sep + folder));
  };
  const groups: SkillGroup[] = [];
  for (let start = 0; start < skills.length;) {
    let end = start;
    while (end < skills.length && skills[end].name === skills[start].name) end++;
    // A stable sort keeps path order within each kind of folder.
    const [first, ...rest] = skills.slice(start, end)
      .sort((a, b) => Number(!!a.error) - Number(!!b.error) || Number(isAgentCopy(a)) - Number(isAgentCopy(b)));
    groups.push([first, rest]);
    start = end;
  }
  return groups;
}

export function mergeCopies(skills: Skill[], targets: string[]): Skill[] {
  return copyGroups(skills, targets).map(([first, rest]) => ({ ...first, copies: rest.map((copy) =>
    ({ ...copy, identical: copy.text === first.text && sameContents(first.directory, copy.directory) })) }));
}

export async function compareGroups(groups: SkillGroup[], cancelled: () => boolean = () => false): Promise<Skill[]> {
  const merged = groups.map(([first, rest]) => ({ ...first, copies: rest.map((copy) => ({ ...copy, identical: false })) }));
  // Compare up to three copies with the same source per batch, four batches at once, four files at a time.
  const batches: { source: Skill; copies: Copy[] }[] = [];
  for (const source of merged) {
    if (!source.copies.length) continue;
    const candidates = source.copies.filter((copy) => copy.text === source.text);
    for (let i = 0; i < candidates.length; i += 3) {
      batches.push({ source, copies: candidates.slice(i, i + 3) });
    }
  }
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, batches.length) }, async () => {
    while (next < batches.length && !cancelled()) {
      const { source, copies } = batches[next++];
      await compareCopies(source, copies, cancelled);
    }
  }));
  return merged;
}

/** File names relative to the skill. Links count as files and are never walked as directories. */
async function fileList(dir: string, cancelled: () => boolean): Promise<string[] | null> {
  const files: string[] = [];
  const pending = [""];
  while (pending.length) {
    if (cancelled()) return null;
    const folder = pending.pop()!;
    const entries = await fsp.readdir(path.join(dir, folder), { withFileTypes: true });
    for (const entry of entries) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else files.push(file);
    }
  }
  return files.sort();
}

/** Compare bytes even for SKILL.md, since different bytes can decode to the same text. */
async function compareCopies(source: Skill, copies: Copy[], cancelled: () => boolean) {
  const [files, ...others] = await Promise.all([source, ...copies].map((skill) =>
    fileList(skill.directory, cancelled).catch(() => null)));
  if (!files) return;
  let matching = copies.filter((_, i) => {
    const list = others[i];
    return list && list.length === files.length && list.every((file, j) => file === files[j]);
  });
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < files.length && matching.length && !cancelled()) {
      const file = files[next++];
      const checked = matching;
      const [original, ...contents] = await Promise.all([source, ...checked].map((skill) =>
        readFile(path.join(skill.directory, file)).catch(() => null)));
      const differs = new Set(checked.filter((_, i) => !original || !contents[i]?.equals(original)));
      if (differs.size) matching = matching.filter((copy) => !differs.has(copy));
    }
  }));
  if (cancelled()) return;
  for (const copy of matching) copy.identical = true;
}

export function targetPaths(config: Config, project = ""): Record<string, string> {
  if (project.trim()) {
    const root = absolute(project);
    if (!isDir(root)) throw new Error("Project directory does not exist");
    return Object.fromEntries(Object.entries(AGENTS).map(([agent, paths]) => [agent, path.join(root, paths[1])]));
  }
  return Object.fromEntries(Object.entries(config.targets).map(([agent, p]) => [agent, absolute(p)]));
}

export function installationStatus(skill: Skill, targets: Record<string, string>): string {
  const installed = [];
  for (const [agent, root] of Object.entries(targets)) {
    const dest = path.join(root, skill.name);
    if (isFile(path.join(dest, "SKILL.md"))) installed.push(agent + (isSymlink(dest) ? " ↗" : ""));
  }
  return installed.join(", ") || "Not installed at selected targets";
}

/** Names of the skills installed in any of the target folders, by the same test as installationStatus. */
export function installedNames(targets: Record<string, string>): Set<string> {
  const names = new Set<string>();
  for (const root of new Set(Object.values(targets))) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(root);
    } catch {
      // A target that doesn't exist yet has nothing installed.
    }
    for (const name of entries) if (isFile(path.join(root, name, "SKILL.md"))) names.add(name);
  }
  return names;
}

/** Whether two paths are the same folder, or folders holding the same files with the same contents. */
export function sameContents(a: string, b: string): boolean {
  try {
    const [x, y] = [fs.realpathSync(a), fs.realpathSync(b)];
    if (x === y) return true;
    const files = (dir: string) => fs.readdirSync(dir, { recursive: true, encoding: "utf-8" })
      .filter((file) => !fs.lstatSync(path.join(dir, file)).isDirectory()).sort();
    const [left, right] = [files(x), files(y)];
    return left.length === right.length && left.every((file, i) => file === right[i]
      && fs.readFileSync(path.join(x, file)).equals(fs.readFileSync(path.join(y, file))));
  } catch {
    // A broken link or unreadable file can't be shown to match.
    return false;
  }
}

/** Rename, or copy and then delete when the destination is on another device. */
export function move(source: string, destination: string): void {
  try {
    fs.renameSync(source, destination);
  } catch (exc) {
    if ((exc as NodeJS.ErrnoException).code !== "EXDEV") throw exc;
    fs.cpSync(source, destination, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-`
    + `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export class Store {
  /** Replaceable so tests can simulate a failed cross-device move. */
  move: (source: string, destination: string) => void = move;

  constructor(public config: Config) {}

  create(text: string): string {
    const { name } = metadata(text);
    const directory = path.join(absolute(this.config.library), name);
    fs.mkdirSync(path.dirname(directory), { recursive: true });
    try {
      fs.mkdirSync(directory);
    } catch (exc) {
      if ((exc as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Already exists: ${directory}`);
      throw exc;
    }
    try {
      atomicWrite(path.join(directory, "SKILL.md"), text);
    } catch (exc) {
      fs.rmdirSync(directory);
      throw exc;
    }
    return directory;
  }

  save(skill: Skill, text: string): void {
    metadata(text);
    const file = fs.realpathSync(skillFile(skill));
    if (fs.readFileSync(file, "utf-8") !== skill.text) {
      throw new Error("File changed outside this editor. Cancel and rescan before editing.");
    }
    const backup = path.join(this.config.home, "backups",
      `${randomUUID().replaceAll("-", "")}-${path.basename(skill.directory)}.md`);
    atomicWrite(backup, skill.text);
    atomicWrite(file, text);
  }

  /** Throw the error `trash` would throw, without moving anything. */
  checkTrash(target: string): void {
    target = absolute(target);
    if (isSymlink(target)) return;
    if (!isFile(path.join(target, "SKILL.md"))) throw new Error("Refusing to remove a directory without SKILL.md");
    const [resolved, trash] = [resolveLoose(target), resolveLoose(path.join(this.config.home, "trash"))];
    if (resolved === trash || isInside(trash, resolved)) {
      throw new Error("Cannot move the app's own storage or an ancestor into its trash");
    }
  }

  trash(target: string): string {
    this.checkTrash(target);
    target = absolute(target); // Do not resolve links: remove the link, not its source.
    const trash = path.join(this.config.home, "trash");
    fs.mkdirSync(trash, { recursive: true });
    const entry = path.join(trash, timestamp() + "-" + randomBytes(4).toString("hex"));
    fs.mkdirSync(entry);
    atomicWrite(path.join(entry, "entry.json"), JSON.stringify({ original: target }, null, 2));
    try {
      this.move(target, path.join(entry, "skill"));
    } catch (exc) {
      // Cross-device moves can fail after copying or partly removing the source.
      // Keep any recovered data instead of deleting the only surviving copy.
      if (!lexists(path.join(entry, "skill"))) fs.rmSync(entry, { recursive: true, force: true });
      throw exc;
    }
    return entry;
  }

  trashEntries(): string[] {
    const trash = path.join(this.config.home, "trash");
    let names: string[];
    try {
      names = fs.readdirSync(trash);
    } catch {
      return [];
    }
    return names.map((name) => path.join(trash, name, "entry.json")).filter(isFile).sort().reverse();
  }

  restore(record: string): string {
    const original = JSON.parse(fs.readFileSync(record, "utf-8")).original;
    if (typeof original !== "string") throw new Error("Unreadable trash record");
    if (lexists(original)) throw new Error(`Cannot restore: ${original} already exists`);
    fs.mkdirSync(path.dirname(original), { recursive: true });
    this.move(path.join(path.dirname(record), "skill"), original);
    fs.unlinkSync(record);
    fs.rmdirSync(path.dirname(record));
    return original;
  }

  /** Throw the error `install` would throw, without writing anything. Returns the destination. */
  checkInstall(skill: Skill, root: string, mode: InstallMode): string {
    const { name } = metadata(fs.readFileSync(skillFile(skill), "utf-8"));
    const source = fs.realpathSync(skill.directory);
    root = resolveLoose(root);
    const dest = path.join(root, name);
    if (lexists(dest)) throw new Error(`Already exists: ${dest}. Remove it first or choose another target.`);
    if (root === source || isInside(root, source)) throw new Error("Cannot install a skill inside itself");
    // Do not follow embedded links into arbitrary directories or cycles.
    if (mode === "copy" && fs.readdirSync(source, { recursive: true, withFileTypes: true }).some((e) => e.isSymbolicLink())) {
      throw new Error("This skill contains symlinks. Use link mode instead.");
    }
    return dest;
  }

  install(skill: Skill, root: string, mode: InstallMode): string {
    const dest = this.checkInstall(skill, root, mode);
    const source = fs.realpathSync(skill.directory);
    root = path.dirname(dest);
    fs.mkdirSync(root, { recursive: true });
    if (mode === "link") {
      fs.symlinkSync(source, dest, "dir");
      return dest;
    }
    const staging = fs.mkdtempSync(path.join(root, ".tui-skills-"));
    try {
      fs.cpSync(source, path.join(staging, "skill"), { recursive: true, preserveTimestamps: true });
      // mkdir reserves the name without overwriting a racing installation.
      fs.mkdirSync(dest);
      try {
        fs.renameSync(path.join(staging, "skill"), dest);
      } catch (exc) {
        fs.rmdirSync(dest);
        throw exc;
      }
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    return dest;
  }
}
