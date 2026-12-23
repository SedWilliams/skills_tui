// Scans with saved folder listings must find exactly what a full scan finds.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Config, Store, scanGroups, type Skill } from "./core.js";

const text = (name: string) => `---\nname: ${name}\ndescription: A test skill\n---\n`;

let tmp: string;
let root: string;
let config: Config;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tui-skills-listings-")));
  vi.stubEnv("HOME", tmp); // Listings are kept only for the home directory's file system.
  root = path.join(tmp, "root");
  config = new Config(path.join(tmp, "config"), [root], path.join(tmp, "library"), {});
  add("a/one");
  add("a/b/two");
  add("c/three");
  // Listings are kept only for folders that haven't changed for a few seconds.
  const now = Date.now;
  vi.spyOn(Date, "now").mockImplementation(() => now() + 10_000);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function add(folder: string, name = path.basename(folder)) {
  const directory = path.join(root, folder);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "SKILL.md"), text(name));
  return directory;
}

const file = () => path.join(config.home, "scan-cache");
const saved = () => fs.statSync(file(), { throwIfNoEntry: false })?.ino;

/** The folders found, relative to the root. A scan that reads any folder saves its listings. */
async function scan(options: { reads: boolean; progress?: (skills: Skill[], known?: boolean) => void }): Promise<string[]> {
  const before = saved();
  const [groups, errors] = await scanGroups(config, undefined, options.progress, 1);
  expect(errors).toEqual([]);
  if (options.reads) await vi.waitFor(() => expect(saved()).not.toBe(before));
  else {
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(saved()).toBe(before);
  }
  return groups.flatMap(([first, copies]) => [first, ...copies]).map((s) => path.relative(root, s.directory)).sort();
}

describe("saved folder listings", () => {
  it("reads no folder again when nothing changed", async () => {
    const all = await scan({ reads: true });
    expect(all).toEqual(["a/b/two", "a/one", "c/three"]);
    expect(await scan({ reads: false })).toEqual(all);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(config.home)).toEqual(["scan-cache"]);
  });

  it("notices added, removed, and renamed skills, and a folder that stops being one", async () => {
    await scan({ reads: true });
    add("a/b/four");
    expect(await scan({ reads: true })).toEqual(["a/b/four", "a/b/two", "a/one", "c/three"]);
    fs.rmSync(path.join(root, "a", "one"), { recursive: true });
    expect(await scan({ reads: true })).toEqual(["a/b/four", "a/b/two", "c/three"]);
    fs.renameSync(path.join(root, "c"), path.join(root, "d"));
    expect(await scan({ reads: true })).toEqual(["a/b/four", "a/b/two", "d/three"]);
    add("d/three/nested");
    fs.rmSync(path.join(root, "d", "three", "SKILL.md"));
    expect(await scan({ reads: true })).toEqual(["a/b/four", "a/b/two", "d/three/nested"]);
    expect(await scan({ reads: false })).toEqual(["a/b/four", "a/b/two", "d/three/nested"]);
  });

  it("reads the text of each skill again, although its folder is unchanged", async () => {
    await scan({ reads: true });
    fs.writeFileSync(path.join(root, "a", "one", "SKILL.md"), text("uno"));
    const [groups] = await scanGroups(config);
    expect(groups.map(([first]) => first.name)).toEqual(["three", "two", "uno"]);
  });

  it("notices a linked SKILL.md whose target goes away", async () => {
    const directory = path.join(root, "linked");
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(tmp, "shared.md"), text("linked"));
    fs.symlinkSync(path.join(tmp, "shared.md"), path.join(directory, "SKILL.md"));
    expect(await scan({ reads: true })).toContain("linked");
    fs.rmSync(path.join(tmp, "shared.md"));
    expect(await scan({ reads: true })).not.toContain("linked");
    fs.writeFileSync(path.join(tmp, "shared.md"), text("linked"));
    expect(await scan({ reads: true })).toContain("linked");
  });

  it("follows links to new places and into folders that changed", async () => {
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(path.join(outside, "five"), { recursive: true });
    fs.writeFileSync(path.join(outside, "five", "SKILL.md"), text("five"));
    const link = path.join(root, "link");
    fs.symlinkSync("c", link);
    expect(await scan({ reads: true })).toEqual(["a/b/two", "a/one", "c/three"]);
    fs.rmSync(link);
    fs.symlinkSync(outside, link);
    expect(await scan({ reads: true })).toEqual(["a/b/two", "a/one", "c/three", "link/five"]);
    expect(await scan({ reads: false })).toEqual(["a/b/two", "a/one", "c/three", "link/five"]);
    fs.renameSync(path.join(outside, "five"), path.join(outside, "six"));
    expect(await scan({ reads: true })).toEqual(["a/b/two", "a/one", "c/three", "link/six"]);
  });

  it("follows a link again when other roots no longer reach its folder", async () => {
    fs.symlinkSync("../c", path.join(root, "a", "link"));
    config.roots = [path.join(root, "c"), path.join(root, "a")];
    expect(await scan({ reads: true })).toEqual(["a/b/two", "a/one", "c/three"]);
    config.roots = [path.join(root, "a")];
    expect(await scan({ reads: true })).toEqual(["a/b/two", "a/link/three", "a/one"]);
  });

  it("ignores listings made with other exclusions", async () => {
    await scan({ reads: true });
    config.excludes = [...config.excludes, "b"];
    expect(await scan({ reads: true })).toEqual(["a/one", "c/three"]);
    config.excludes = config.excludes.slice(0, -1);
    expect(await scan({ reads: true })).toEqual(["a/b/two", "a/one", "c/three"]);
  });

  it("reads every folder when the file is damaged, and replaces it", async () => {
    const all = await scan({ reads: true });
    const whole = fs.readFileSync(file());
    for (const damaged of [whole.subarray(0, whole.length / 2), Buffer.from("nonsense"), Buffer.alloc(0)]) {
      fs.writeFileSync(file(), damaged);
      expect(await scan({ reads: true })).toEqual(all);
      expect(await scan({ reads: false })).toEqual(all);
    }
  });

  it("reads folders again that changed just before the scan", async () => {
    vi.mocked(Date.now).mockRestore();
    const all = await scan({ reads: true });
    expect(await scan({ reads: true })).toEqual(all);
  });

  it("saves nothing after a cancelled scan or a small one", async () => {
    await scanGroups(config, () => true, undefined, 0);
    await scanGroups(config);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(saved()).toBeUndefined();
  });

  it("first reports the skills that the last scan found and that still exist", async () => {
    await scan({ reads: true });
    fs.rmSync(path.join(root, "a", "one"), { recursive: true });
    add("c/four");
    const reports: [names: string[], known: boolean][] = [];
    const progress = (skills: Skill[], known = false) => { reports.push([skills.map((s) => s.name).sort(), known]); };
    expect(await scan({ reads: true, progress })).toEqual(["a/b/two", "c/four", "c/three"]);
    expect(reports).toEqual([[["three", "two"], true], [["four", "three", "two"], false]]);
  });

  it("leaves trashed skills out", async () => {
    await scan({ reads: true });
    const [groups] = await scanGroups(config);
    new Store(config).trash(groups[0][0].directory);
    config.roots = [tmp];
    const [left] = await scanGroups(config, undefined, undefined, 1);
    expect(left.map(([first]) => first.name)).toEqual(["three", "two"]);
  });
});
