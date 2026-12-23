import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_NAMES, Config, Skill, Store, discover, installedNames, isSymlink, metadata, readSkill, skillFile, targetPaths,
} from "./core.js";

export const TEXT = "---\nname: example\ndescription: A test skill\n---\n\n# Instructions\n";

let tmp: string;
let config: Config;
let skill: Skill;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tui-skills-test-")));
  config = new Config(path.join(tmp, "config"), [path.join(tmp, "sources")], path.join(tmp, "library"),
    Object.fromEntries(AGENT_NAMES.map((agent) => [agent, path.join(tmp, agent)])));
  const dir = new Store(config).create(TEXT);
  fs.mkdirSync(path.join(dir, "references"));
  fs.writeFileSync(path.join(dir, "references", "guide.md"), "Reference");
  skill = readSkill(dir);
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("core", () => {
  it("reads tags from frontmatter type, category, and tags, ignoring non-string values", () => {
    expect(skill.tags).toEqual([]);
    fs.writeFileSync(skillFile(skill), TEXT.replace("description: A test skill", `description: A test skill
type: Marketing
category: Content Strategy
tags: [marketing, 42, null]
metadata:
  type: AI unslop
  tags: [Writing, false]`));
    const typed = readSkill(skill.directory);
    expect(typed.error).toBe("");
    expect(typed.tags).toEqual(["ai-unslop", "content-strategy", "marketing", "writing"]);
    fs.writeFileSync(skillFile(skill), "broken");
    expect(readSkill(skill.directory).tags).toEqual([]);
  });

  it("lists the names installed in any target folder", () => {
    new Store(config).install(skill, config.targets.Pi, "link");
    fs.mkdirSync(path.join(config.targets.Codex, "not-a-skill"), { recursive: true });
    expect([...installedNames(targetPaths(config))]).toEqual(["example"]);
  });

  it("discovers hidden and invalid skills, honours exclusions, and skips cycles", async () => {
    const root = config.roots[0];
    const hidden = path.join(root, ".hidden", "bad");
    fs.mkdirSync(hidden, { recursive: true });
    fs.writeFileSync(path.join(hidden, "SKILL.md"), "broken");
    const skipped = path.join(root, "node_modules", "skip");
    fs.mkdirSync(skipped, { recursive: true });
    fs.writeFileSync(path.join(skipped, "SKILL.md"), TEXT);
    fs.symlinkSync(root, path.join(root, "loop"));
    const [found, errors] = await discover(config);
    expect(errors).toEqual([]);
    expect(new Set(found.map((s) => s.name))).toEqual(new Set(["example", "bad"]));
    expect(found.find((s) => s.name === "bad")!.error).toBeTruthy();
    config.roots.push(skipped);
    const example = (await discover(config))[0].find((s) => s.name === "example")!;
    expect(example.copies.map((c) => [c.directory, c.identical])).toEqual([[skipped, false]]);
  });

  it("lists a linked folder at its real path and reports progress", async () => {
    const root = config.roots[0];
    const real = path.join(root, "aa-real");
    fs.mkdirSync(path.join(real, "linked"), { recursive: true });
    fs.writeFileSync(path.join(real, "linked", "SKILL.md"), TEXT.replace("example", "linked"));
    fs.symlinkSync(real, path.join(root, "zz-link"));
    const seen: number[] = [];
    const [found] = await discover(config, () => false, (skills) => seen.push(skills.length));
    expect(found.map((s) => s.directory)).toEqual([skill.directory, path.join(real, "linked")]);
    expect(seen.at(-1)).toBe(2);
  });

  it("finds shallow skills before walking a deep unrelated branch", async () => {
    const root = config.roots[0];
    const shallow = path.join(root, "shallow");
    const deep = path.join(root, ...Array(15).fill("nested"), "deep");
    for (const [dir, name] of [[shallow, "shallow"], [deep, "deep"]]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "SKILL.md"), TEXT.replace("example", name));
    }
    const order: string[] = [];
    await discover(config, () => false, (skills) => {
      for (const s of skills) if (!order.includes(s.name)) order.push(s.name);
    });
    expect(order.indexOf("shallow")).toBeLessThan(order.indexOf("deep"));
    expect(order).toContain("deep");
  });

  it("follows links to unvisited folders and resolves links containing a middle parent component", async () => {
    const root = config.roots[0];
    const external = path.join(tmp, "external", "holder");
    fs.mkdirSync(path.join(external, "skill"), { recursive: true });
    fs.writeFileSync(path.join(external, "skill", "SKILL.md"), TEXT.replace("example", "external"));
    fs.mkdirSync(path.join(external, "other"), { recursive: true });
    fs.writeFileSync(path.join(external, "other", "SKILL.md"), TEXT.replace("example", "other-external"));
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(path.join(root, "other"));
    fs.symlinkSync(path.join(external, "skill"), path.join(root, "redirect"));
    fs.symlinkSync("redirect/../other", path.join(root, "indirect"));
    const [found] = await discover(config);
    expect(found.find((s) => s.name === "external")).toBeDefined();
    expect(found.find((s) => s.name === "other-external")).toBeDefined();
  });

  it("avoids stat calls for links to folders already visited in the real tree", async () => {
    const root = config.roots[0];
    fs.mkdirSync(path.join(root, "real"), { recursive: true });
    const link = path.join(root, "link");
    fs.symlinkSync("real", link);
    const stat = vi.spyOn(fs.promises, "stat");
    try {
      await discover(config);
      expect(stat.mock.calls.some(([file]) => file === link)).toBe(false);
    } finally {
      stat.mockRestore();
    }
  });

  it("lists each name once, with the other folders as copies that may differ", async () => {
    const store = new Store(config);
    const pi = store.install(skill, config.targets.Pi, "copy");
    const codex = store.install(skill, config.targets.Codex, "copy");
    const elsewhere = path.join(config.roots[0], "project", ".claude", "skills", "example");
    fs.cpSync(skill.directory, elsewhere, { recursive: true });
    const copies = async () => (await discover(config))[0]
      .map((s) => [s.directory, s.copies.map((c) => [c.directory, c.identical])]);
    expect(await copies()).toEqual([[skill.directory, [[codex, true], [pi, true], [elsewhere, true]]]]);

    fs.appendFileSync(path.join(pi, "SKILL.md"), "Edited\n");
    fs.writeFileSync(path.join(codex, "references", "guide.md"), "Changed");
    expect(await copies()).toEqual([[skill.directory, [[codex, false], [pi, false], [elsewhere, true]]]]);

    // A valid copy stands in for a broken source.
    fs.writeFileSync(skillFile(skill), "broken");
    expect((await copies())[0][0]).toBe(codex);
  });

  it("detects extra files and unreadable links in duplicate skills", async () => {
    const copy = new Store(config).install(skill, config.targets.Pi, "copy");
    const identical = async () => (await discover(config))[0][0].copies[0].identical;
    expect(await identical()).toBe(true);
    fs.writeFileSync(path.join(copy, "references", "extra.md"), "Extra");
    expect(await identical()).toBe(false);
    fs.rmSync(path.join(copy, "references", "extra.md"));
    fs.symlinkSync("missing", path.join(copy, "references", "broken"));
    fs.symlinkSync("missing", path.join(skill.directory, "references", "broken"));
    expect(await identical()).toBe(false);
  });

  it("compares batches independently and checks the raw bytes of SKILL.md", async () => {
    const dirs = Array.from({ length: 6 }, (_, i) => path.join(config.roots[0], `copy-${i}`, "example"));
    for (const dir of dirs) fs.cpSync(skill.directory, dir, { recursive: true });
    // Both byte sequences become the replacement character in a UTF-8 string.
    for (const dir of [skill.directory, ...dirs]) fs.appendFileSync(path.join(dir, "SKILL.md"), Buffer.from([0xff]));
    fs.writeFileSync(path.join(dirs[0], "SKILL.md"), Buffer.concat([Buffer.from(TEXT), Buffer.from([0xfe])]));
    fs.writeFileSync(path.join(dirs[2], "references", "guide.md"), "Different");
    fs.symlinkSync("missing", path.join(dirs[4], "broken"));
    const [skills] = await discover(config);
    expect(skills[0].directory).toBe(skill.directory);
    expect(skills[0].copies.map((copy) => copy.identical)).toEqual([false, true, false, true, false, true]);
  });

  it("keeps name and path exclusions distinct, including under a linked root", async () => {
    const root = config.roots[0];
    const real = path.join(tmp, "real");
    config.excludes.push("skip", "x/private");
    for (const [folder, name] of [["x/private", "hidden"], ["y/private", "visible"], ["y/skip", "skipped"]]) {
      fs.mkdirSync(path.join(real, folder), { recursive: true });
      fs.writeFileSync(path.join(real, folder, "SKILL.md"), TEXT.replace("example", name));
    }
    fs.symlinkSync(real, root);
    expect((await discover(config))[0].map((s) => s.name)).toEqual(["example", "visible"]);
  });

  it("copies supporting files and never overwrites", () => {
    const store = new Store(config);
    const dest = store.install(skill, config.targets.Codex, "copy");
    expect(fs.readFileSync(path.join(dest, "references", "guide.md"), "utf-8")).toBe("Reference");
    expect(isSymlink(dest)).toBe(false);
    expect(() => store.install(skill, path.dirname(dest), "copy")).toThrow(/Already exists/);
    expect(() => store.install(skill, path.join(skill.directory, "nested"), "copy")).toThrow(/inside itself/);
  });

  it("removes and restores a link without touching its source", () => {
    const store = new Store(config);
    const dest = store.install(skill, config.targets.Pi, "link");
    const record = store.trash(dest);
    expect(fs.existsSync(skillFile(skill))).toBe(true);
    expect(fs.existsSync(dest)).toBe(false);
    store.restore(path.join(record, "entry.json"));
    expect(isSymlink(dest)).toBe(true);
    expect(fs.realpathSync(dest)).toBe(skill.directory);
  });

  it("refuses restore collisions and never scans its own trash", async () => {
    const store = new Store(config);
    const record = store.trash(skill.directory);
    config.roots.push(config.home);
    expect((await discover(config))[0]).toEqual([]);
    fs.mkdirSync(skill.directory);
    expect(() => store.restore(path.join(record, "entry.json"))).toThrow(/already exists/);
    fs.rmdirSync(skill.directory);
    store.restore(path.join(record, "entry.json"));
    expect(fs.readFileSync(skillFile(skill), "utf-8")).toBe(TEXT);
  });

  it("backs up on save and detects external edits", () => {
    const store = new Store(config);
    store.save(skill, TEXT + "More instructions\n");
    const backups = fs.readdirSync(path.join(config.home, "backups")).filter((f) => f.endsWith(".md"));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(config.home, "backups", backups[0]), "utf-8")).toBe(TEXT);
    expect(() => store.save(skill, TEXT)).toThrow(/changed outside/);
  });

  it("refuses to copy skills with embedded symlinks", () => {
    fs.symlinkSync(skill.directory, path.join(skill.directory, "link"));
    expect(() => new Store(config).install(skill, config.targets.Codex, "copy")).toThrow(/symlinks/);
    expect(fs.existsSync(path.join(config.targets.Codex, skill.name))).toBe(false);
  });

  it.each(["text", "---\n[]\n---", TEXT.replace("example", "../escape"),
    TEXT.replace("A test skill", "true"), "---\nname: [\n---"])("rejects invalid frontmatter %#", (text) => {
    expect(() => metadata(text)).toThrow();
  });

  it("round-trips config and computes project targets", () => {
    config.save();
    expect(Config.load(config.home).text()).toBe(config.text());
    const paths = targetPaths(config, tmp);
    expect(paths.Codex).toBe(path.join(tmp, ".agents/skills"));
    expect(paths.Antigravity).toBe(paths.Codex);
    expect(paths.Pi).toBe(paths.Codex);
    // Pi also reads ~/.pi/agent/skills, so a second copy there would conflict.
    const defaults = Config.load(path.join(tmp, "fresh")).targets;
    expect(defaults.Pi).toBe(path.join(os.homedir(), ".agents/skills"));
    expect(defaults.Pi).toBe(defaults.Codex);
    expect(() => Config.fromText(config.home, "{}")).toThrow();
    expect(() => targetPaths(config, path.join(tmp, "missing"))).toThrow(/does not exist/);
  });

  it("parses multiline YAML and refuses duplicate names", () => {
    const text = TEXT.replace("example", "multi").replace("A test skill", "|\n  First line\n  Second line");
    expect(metadata(text).description).toContain("Second line");
    new Store(config).create(text);
    expect(() => new Store(config).create(text)).toThrow(/Already exists/);
  });

  it("does not overwrite a broken destination link", () => {
    const target = config.targets.Codex;
    fs.mkdirSync(target);
    fs.symlinkSync(path.join(target, "missing"), path.join(target, skill.name));
    expect(() => new Store(config).install(skill, target, "copy")).toThrow(/Already exists/);
    expect(isSymlink(path.join(target, skill.name))).toBe(true);
  });

  it("refuses to trash an ancestor of its own storage", () => {
    const ancestor = path.dirname(config.home);
    fs.writeFileSync(path.join(ancestor, "SKILL.md"), TEXT);
    expect(() => new Store(config).trash(ancestor)).toThrow(/ancestor/);
    expect(fs.existsSync(ancestor)).toBe(true);
  });

  it("keeps recovered data when a cross-device move fails partway", () => {
    const store = new Store(config);
    store.move = (_source, destination) => {
      fs.mkdirSync(destination);
      fs.writeFileSync(path.join(destination, "SKILL.md"), TEXT);
      throw new Error("Simulated failure removing source");
    };
    expect(() => store.trash(skill.directory)).toThrow(/Simulated/);
    const records = store.trashEntries();
    expect(records).toHaveLength(1);
    expect(fs.readFileSync(path.join(path.dirname(records[0]), "skill", "SKILL.md"), "utf-8")).toBe(TEXT);
  });
});
