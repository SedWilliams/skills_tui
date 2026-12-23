import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findCommand, run } from "./commands.js";
import { AGENT_NAMES, Config, Store, isSymlink, readSkill } from "./core.js";

let tmp: string;
let config: Config;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tui-skills-cli-")));
  config = new Config(path.join(tmp, "config"), [path.join(tmp, "sources")], path.join(tmp, "library"),
    Object.fromEntries(AGENT_NAMES.map((agent) => [agent, path.join(tmp, agent)])));
  config.save();
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Run a command line, split on spaces, against the test configuration. `answers` reply to its questions in order. */
async function cli(line: string, answers: string[] = []) {
  let out = "";
  let err = "";
  const questions: string[] = [];
  const command = findCommand([...line.split(" "), "--config-dir", config.home])!;
  const code = await run(command.name, command.args, { out: (text) => { out += text; }, err: (text) => { err += text; },
    ask: async (question) => { questions.push(question); return answers.shift(); } });
  return { code, out, err, questions, json: () => JSON.parse(out) };
}

function makeSkill(directory: string, name: string, description = "A test skill"): string {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# Steps\n`);
  return directory;
}

describe("commands", () => {
  it("finds the command after or between options", () => {
    expect(findCommand(["--root", "list", "install", "x"])).toEqual({ name: "install", args: ["--root", "list", "x"] });
    expect(findCommand(["--project", "list"])).toBeUndefined();
  });

  it("lists skills with the agents that have them, filtered by search and agent", async () => {
    const gap = makeSkill(path.join(config.library, "gap-finder"), "gap-finder", "Find gaps\ntags: [Learning]");
    const seo = makeSkill(path.join(tmp, "sources", "pack", "seo-audit"), "seo-audit", "Audit SEO");
    const broken = path.join(tmp, "sources", "pack", "broken");
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, "SKILL.md"), "no frontmatter");
    new Store(config).install(readSkill(gap), config.targets.Pi, "link");

    expect((await cli("list --json")).json()).toEqual([
      { name: "broken", description: "Invalid skill", path: broken, copies: [], installed: [], tags: [],
        error: "SKILL.md needs YAML frontmatter starting with ---" },
      { name: "gap-finder", description: "Find gaps", path: gap, copies: [], installed: ["pi"], tags: ["learning"],
        error: null },
      { name: "seo-audit", description: "Audit SEO", path: seo, copies: [], installed: [], tags: [], error: null },
    ]);
    expect((await cli("list --agent pi --json")).json().map((s: { name: string }) => s.name)).toEqual(["gap-finder"]);
    expect((await cli("list --search AUDIT")).out).toBe(`seo-audit  -  ${seo}\n`);
    const result = await cli("list gap");
    expect(result.code).toBe(2);
    expect(result.err).toContain("tui-skills list --search gap");
  });

  it("matches a copy path before checking contents and keeps shared agent labels", async () => {
    const source = makeSkill(path.join(config.library, "needle"), "needle");
    makeSkill(path.join(config.library, "other"), "other");
    config.targets.Pi = config.targets.Codex;
    config.save();
    const dest = new Store(config).install(readSkill(source), config.targets.Codex, "copy");
    fs.writeFileSync(path.join(dest, "extra"), "Different");
    const result = await cli("list --search Codex/needle --agent pi --json");
    expect(result.json()).toEqual([expect.objectContaining({
      path: source, installed: ["codex", "pi"], copies: [{ path: dest, identical: false }],
    })]);
  });

  it("installs by name for several agents, previews with --dry-run, and is safe to repeat", async () => {
    const gap = makeSkill(path.join(tmp, "sources", "gap-finder"), "gap-finder");
    fs.writeFileSync(path.join(gap, "notes.md"), "Notes");
    const [pi, codex] = [path.join(config.targets.Pi, "gap-finder"), path.join(config.targets.Codex, "gap-finder")];

    let result = await cli("install gap-finder --agent pi,codex --dry-run --json");
    expect(result.code).toBe(0);
    expect(result.json()).toEqual({ skill: "gap-finder", source: gap, mode: "copy", results: [
      { agent: "pi", path: pi, status: "would-install" },
      { agent: "codex", path: codex, status: "would-install" },
    ] });
    expect(fs.existsSync(config.targets.Pi)).toBe(false);

    result = await cli("install gap-finder --agent pi,codex");
    expect(result.code).toBe(0);
    expect(result.out).toBe(`gap-finder (copy of ${gap})\n  pi     installed  ${pi}\n  codex  installed  ${codex}\n`);
    expect(fs.readFileSync(path.join(codex, "notes.md"), "utf-8")).toBe("Notes");

    // Three folders now share the name. The copies match their source, so the name still works.
    result = await cli("install gap-finder --agent codex,pi,claude --json");
    expect(result.code).toBe(0);
    expect(result.json().source).toBe(gap);
    expect(result.json().results.map((r: { agent: string; status: string }) => `${r.agent} ${r.status}`))
      .toEqual(["codex already-installed", "pi already-installed", "claude-code installed"]);

    // The list shows the skill once, at its source, with the agents' copies under it.
    const claude = path.join(config.targets["Claude Code"], "gap-finder");
    expect((await cli("list --json")).json()).toEqual([expect.objectContaining({
      path: gap, installed: ["codex", "claude-code", "pi"],
      copies: [claude, codex, pi].map((p) => ({ path: p, identical: true })) })]);
    fs.writeFileSync(path.join(pi, "notes.md"), "Mine");
    expect((await cli("list")).out).toBe(`gap-finder  codex,claude-code,pi  ${gap} (+3 copies, 1 differs)\n`);
  });

  it("asks for a folder when different skills share a name, and never replaces a different copy", async () => {
    const mine = makeSkill(path.join(tmp, "sources", "mine", "deslop"), "deslop", "Mine");
    const theirs = makeSkill(path.join(tmp, "sources", "theirs", "deslop"), "deslop", "Theirs");
    let result = await cli("install deslop --agent pi");
    expect(result.code).toBe(1);
    expect(result.err).toContain("2 skills are named deslop. Choose one by its folder:");
    const choices = result.err.split("\n").filter((line) => line.startsWith("  tui-skills install"));
    expect(choices).toEqual([
      `  tui-skills install ${mine} --agent pi --config-dir ${config.home}`,
      `  tui-skills install ${theirs} --agent pi --config-dir ${config.home}`,
    ]);
    expect(fs.existsSync(config.targets.Pi)).toBe(false);

    // The suggested command works as printed, and running it again changes nothing.
    const again = choices[0].trim().replace("tui-skills ", "");
    expect((await cli(again)).code).toBe(0);
    result = await cli(again);
    expect(result.code).toBe(0);
    expect(result.out).toContain("pi  already installed");

    result = await cli(`install ${theirs} --agent pi`);
    expect(result.code).toBe(1);
    expect(result.out).toContain("pi: A different deslop is already there. To replace it, run "
      + `tui-skills uninstall deslop --agent pi --config-dir ${config.home}, then run this command again.`);
    expect(readSkill(path.join(config.targets.Pi, "deslop")).description).toBe("Mine");
  });

  it("suggests close names and answers bad options with an example", async () => {
    makeSkill(path.join(tmp, "sources", "gap-finder"), "gap-finder");
    let result = await cli("install gap_finder --agent pi");
    expect(result.code).toBe(1);
    expect(result.err).toContain("No skill named gap_finder. Did you mean:\n"
      + `  tui-skills install gap-finder --agent pi --config-dir ${config.home}`);

    result = await cli("install gap-finder");
    expect(result.code).toBe(2);
    expect(result.err).toContain("Choose agents with --agent: codex, claude-code, antigravity, pi, or all.\n"
      + "  tui-skills install gap-finder --agent pi,codex");
    expect((await cli("install gap-finder --agent cursor")).err).toContain('Unknown agent "cursor"');
    expect((await cli("install gap-finder --agent pi --mode move")).code).toBe(2);
    expect((await cli("install gap-finder --agent pi --force")).err).toContain("Run tui-skills install --help");
    expect((await cli("uninstall ../gap-finder --agent pi")).code).toBe(2);
    expect((await cli("publish gap-finder")).code).toBe(2);
    expect(fs.existsSync(config.targets.Pi)).toBe(false);

    const help = (await cli("install --help")).out;
    expect(help).toContain("Examples:\n  tui-skills install gap-finder --agent pi,codex\n");
    expect((await cli("help install")).out).toBe(help);
    expect((await cli("help")).out).toContain("Commands:\n  add");
  });

  it("links into a project folder that Codex and Antigravity share, and checks copies on a dry run", async () => {
    const gap = makeSkill(path.join(tmp, "sources", "gap-finder"), "gap-finder");
    const project = path.join(tmp, "project");
    fs.mkdirSync(project);
    const dest = path.join(project, ".agents", "skills", "gap-finder");
    let result = await cli(`install gap-finder --agent codex,antigravity --project ${project} --mode link --json`);
    expect(result.code).toBe(0);
    expect(result.json().results).toEqual([
      { agent: "codex", path: dest, status: "installed" },
      { agent: "antigravity", path: dest, status: "installed" },
    ]);
    expect(isSymlink(dest)).toBe(true);

    result = await cli(`uninstall gap-finder --agent codex --project ${project} --dry-run`);
    expect(result.out).toContain(`warning: antigravity also uses ${dest}, so it loses gap-finder too.`);
    expect(isSymlink(dest)).toBe(true);

    // A dry run fails where the real copy would.
    fs.symlinkSync(gap, path.join(gap, "self"));
    result = await cli("install gap-finder --agent claude --dry-run");
    expect(result.code).toBe(1);
    expect(result.out).toContain("claude-code: This skill contains symlinks. Use link mode instead.");
  });

  it("moves uninstalled skills to the trash, warns about links that break, and is safe to repeat", async () => {
    const gap = makeSkill(path.join(tmp, "sources", "gap-finder"), "gap-finder");
    const store = new Store(config);
    const claude = store.install(readSkill(gap), config.targets["Claude Code"], "copy");
    store.install(readSkill(claude), config.targets.Pi, "link");

    let result = await cli("uninstall gap-finder --agent claude --dry-run");
    expect(result.code).toBe(0);
    expect(result.out).toBe(`gap-finder\n  claude-code  would remove  ${claude}\n`
      + `warning: pi also uses ${claude}, so it loses gap-finder too.\n`);
    expect(fs.existsSync(claude)).toBe(true);

    result = await cli("uninstall gap-finder --agent claude --json");
    expect(result.code).toBe(0);
    const { results, warnings } = result.json();
    expect(results).toEqual([
      { agent: "claude-code", path: claude, status: "removed", trash: path.dirname(store.trashEntries()[0]) },
    ]);
    expect(warnings).toEqual([`pi also uses ${claude}, so it loses gap-finder too.`]);
    expect(fs.existsSync(path.join(results[0].trash, "skill", "SKILL.md"))).toBe(true);

    result = await cli("uninstall gap-finder --agent claude,pi");
    expect(result.out).toMatch(/claude-code +not installed/);
    expect(result.out).toMatch(/pi +removed/);
    expect(result.out).toContain("To restore, open Trash in the app with t.");
    result = await cli("uninstall gap-finder --agent claude,pi");
    expect(result.code).toBe(0);
    expect(result.out).not.toContain("removed");
    expect(fs.existsSync(path.join(gap, "SKILL.md"))).toBe(true);
  });

  it("adds a folder's skill to the library, asking every time whether to symlink or copy", async () => {
    const gap = makeSkill(path.join(tmp, "sources", "gap-finder"), "gap-finder");
    const dest = path.join(config.library, "gap-finder");

    let result = await cli(`add ${gap}`, ["maybe", "s"]);
    expect(result.code).toBe(0);
    expect(result.questions).toEqual(["Add gap-finder to the library as a symlink or a copy? [s/c] ",
      "Type s for a symlink or c for a copy: "]);
    expect(result.out).toBe(`Symlinked into ${config.library}\n  gap-finder  added  ${dest}\n`);
    expect(isSymlink(dest)).toBe(true);

    // Already there: nothing to ask, nothing changes.
    result = await cli(`add ${gap}`);
    expect(result.code).toBe(0);
    expect(result.questions).toEqual([]);
    expect(result.out).toContain("gap-finder  already added");

    // A folder of skills adds each one, with one question for all of them.
    const pack = path.join(tmp, "sources", "pack");
    makeSkill(path.join(pack, "seo-audit"), "seo-audit");
    makeSkill(path.join(pack, "deslop"), "deslop");
    result = await cli(`add ${pack} --json`, ["copy"]);
    expect(result.code).toBe(0);
    expect(result.questions).toEqual(["Add 2 skills (deslop, seo-audit) to the library as a symlink or a copy? [s/c] "]);
    expect(result.json()).toEqual({ library: config.library, mode: "copy", results: [
      { skill: "deslop", source: path.join(pack, "deslop"), path: path.join(config.library, "deslop"), status: "added" },
      { skill: "seo-audit", source: path.join(pack, "seo-audit"), path: path.join(config.library, "seo-audit"),
        status: "added" },
    ] });
    expect(isSymlink(path.join(config.library, "deslop"))).toBe(false);
    expect((await cli("list --json")).json().map((s: { path: string }) => s.path))
      .toEqual([path.join(config.library, "deslop"), dest, path.join(config.library, "seo-audit")]);
  });

  it("adds nothing without an answer, and never replaces a different skill in the library", async () => {
    const gap = makeSkill(path.join(tmp, "sources", "gap-finder"), "gap-finder");
    let result = await cli(`add ${gap}`);
    expect(result.code).toBe(1);
    expect(result.err).toContain("No answer, so nothing was added.");
    expect(fs.existsSync(config.library)).toBe(false);

    makeSkill(path.join(config.library, "gap-finder"), "gap-finder", "Mine");
    result = await cli(`add ${gap}`);
    expect(result.code).toBe(1);
    expect(result.questions).toEqual([]);
    expect(result.out).toContain("gap-finder: A different gap-finder is already in the library");
    expect(readSkill(path.join(config.library, "gap-finder")).description).toBe("Mine");

    result = await cli(`add ${path.join(tmp, "sources", "gap-finder", "missing")}`);
    expect(result.code).toBe(1);
    expect((await cli(`add ${tmp}/empty-not-there`)).err).toContain("Cannot read");
  });
});
