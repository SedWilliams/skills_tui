import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Box, Text, useApp, useInput, usePaste, useWindowSize, type TextProps } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EditorView, KeyBar, LineInput, Panel, VimStatus, keyRows, useVim, vimKeys, type Hint,
} from "./components.js";
import {
  AGENT_NAMES, Config, Store, absolute, byNameThenPath, discover, installationStatus, installedNames, isSymlink, lexists,
  readSkill, resolveLoose, skillFile, targetPaths, type InstallMode, type Skill,
} from "./core.js";
import {
  NO_FILTER, STATUSES, countFacets, filterRows, locationIn, locations, passes, skillFacets, stepFolder, type Facet,
  type Filter, type Folder, type Row,
} from "./filters.js";
import {
  body, follow, markdown, pad, short, truncate, width as textWidth, wrap, wrapPath, type Line,
} from "./text.js";
import { TYPE } from "./type.js";
import type { Command } from "./vim.js";

export const TEMPLATE = `---
name: my-skill
description: Describe what this skill does and when an agent should use it.
---

# My skill

Write instructions here. Supporting files can live beside SKILL.md.
`;

type Size = { columns: number; rows: number };
type Tone = "error" | "ok" | "info";
type Message = { text: string; tone: Tone };
const toneColor = (tone: Tone) => (tone === "error" ? "red" : tone === "ok" ? "green" : "yellow");

type Editing = {
  title: string; text: string; kind: "markdown" | "json" | "text";
  save: (text: string) => void; done: (changed: boolean) => void;
};
type Screen =
  | ({ type: "editor" } & Editing)
  | { type: "apply"; skill: Skill }
  | { type: "confirm"; message: string; items?: string[]; done: (ok: boolean) => void }
  | { type: "trash" }
  | { type: "help" };

interface Nav {
  push: (screen: Screen) => void;
  pop: () => void;
}

const LINE_STYLES: Record<Line["tone"], TextProps> = {
  h1: TYPE.heading, h2: TYPE.heading, h3: TYPE.heading, code: TYPE.code,
  fence: TYPE.secondary, rule: TYPE.secondary, quote: TYPE.secondary, plain: TYPE.body,
};

function StyledLine({ line }: { line: Line }) {
  return <Text {...LINE_STYLES[line.tone]} wrap="truncate">{line.text || " "}</Text>;
}

// ---------- Main screen ----------

export function App({ config: initialConfig, project: initialProject = "", size }: {
  config: Config; project?: string; size?: Size;
}) {
  const windowSize = useWindowSize();
  const { columns, rows } = size ?? windowSize;
  const { exit } = useApp();
  const [config, setConfig] = useState(initialConfig);
  const [project, setProject] = useState(initialProject);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [scan, setScan] = useState({ scanning: true, errors: [] as string[] });
  const { scanning, errors: scanErrors } = scan;
  const [query, setQuery] = useState("");
  const [searchKey, setSearchKey] = useState(0);
  const [focus, setFocus] = useState<"list" | "search" | "filter" | "project">("list");
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  // The filter panel's open folders and highlighted row. The list previews that row until it is selected.
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const [highlight, setHighlight] = useState<{ facet: Facet; value: string }>({ facet: "folder", value: "" });
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  // Folders marked for removal. Paths, not skills, so a mark stays on the copy it was made on.
  const [marked, setMarked] = useState(() => new Set<string>());
  // Keyed by directory so a new selection starts at the top without an extra render.
  const [preview, setPreview] = useState({ directory: "", top: 0 });
  const [notice, setNotice] = useState<Message | null>(null);
  const [stack, setStack] = useState<{ id: number; screen: Screen }[]>([]);
  const nextId = useRef(0);
  const scanId = useRef(0);
  const listTop = useRef(0);

  const hasSkills = useRef(false);
  hasSkills.current = skills.length > 0;

  const rescan = useCallback((cfg: Config) => {
    const id = ++scanId.current;
    if (id > 1) setScan((prev) => ({ ...prev, scanning: true }));
    setNotice(null);
    // With an empty list, show skills as they are found so search works during the first scan.
    // A rescan keeps the current list until it finishes, so rows don't vanish and come back.
    let timer: NodeJS.Timeout | undefined;
    let partial: Skill[] = [];
    const progress = hasSkills.current ? undefined : (found: Skill[], known = false) => {
      partial = found;
      timer ??= setTimeout(() => {
        timer = undefined;
        if (scanId.current === id) setSkills([...partial].sort(byNameThenPath));
      }, known ? 0 : 100); // New skills come in batches, because each update sorts and draws the list again.
    };
    void discover(cfg, () => scanId.current !== id, progress).then(([found, errors]) => {
      clearTimeout(timer);
      if (scanId.current !== id) return;
      setSkills(found);
      setScan({ scanning: false, errors });
    });
  }, []);
  useEffect(() => {
    rescan(initialConfig);
    return () => { scanId.current++; };
  }, [rescan, initialConfig]);

  const nav: Nav = useMemo(() => ({
    push: (screen) => setStack((s) => [...s, { id: nextId.current++, screen }]),
    pop: () => setStack((s) => s.slice(0, -1)),
  }), []);

  // Refresh at the first partial result, on rescan, and when the final list arrives.
  // Progress ticks and opening a dialog do not change the installed names.
  const populated = skills.length > 0;
  const installed = useMemo(() => {
    if (!populated) return new Set<string>();
    try {
      return installedNames(targetPaths(config, project));
    } catch {
      return new Set<string>();
    }
  }, [config, project, populated, scan]); // eslint-disable-line react-hooks/exhaustive-deps
  const facets = useMemo(() => skillFacets(skills, installed), [skills, installed]);
  const search = query.toLowerCase();
  const counts = useMemo(() => countFacets(facets.facts, filter, search), [facets, filter, search]);
  const panelRows = useMemo(() => filterRows(facets, counts, filter, expanded), [facets, counts, filter, expanded]);
  const highlighted = panelRows.findIndex((r) => r.facet === highlight.facet && r.value === highlight.value);
  const rowIndex = highlighted !== -1 ? highlighted
    : Math.max(1, panelRows.findIndex((r) => r.facet === "folder" && r.value === filter.folder));
  const row = panelRows[rowIndex];
  const shown: Filter = focus === "filter" && row.facet ? { ...filter, [row.facet]: row.value } : filter;
  const filtered = useMemo(() => skills.filter((_, i) => passes(facets.facts[i], shown, search)),
    [skills, facets, search, shown.folder, shown.status, shown.tag]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtering = Object.values(filter).some(Boolean);
  const found = filtered.findIndex((s) => s.directory === selectedDir);
  const cursor = found === -1 ? 0 : found;
  const selected: Skill | undefined = filtered[cursor];
  // Marks in list order, leaving out folders the last scan didn't find.
  const marks = useMemo(() => skills.flatMap((s) => locations(s).filter((d) => marked.has(d))), [skills, marked]);
  const isMarked = (skill: Skill, set = marked) => locations(skill).some((d) => set.has(d));

  const previewTop = preview.directory === selected?.directory ? preview.top : 0;

  // Layout
  const modal = stack.length > 0;
  const groups: Hint[][] = focus === "search"
    ? [[["Enter", "keep search"], ["Esc", "clear"], ["↑↓", "select"], ["Tab", "filter"]]]
    : focus === "filter"
      ? [[["↑↓", "move"], ["←→", "fold"], ["*", "open all"], ["Space", "select"], ["Enter", "select and close"],
          ["Esc", "close"]]]
    : focus === "project"
      ? [[["Enter", "done"], ["Tab", "back to list"], ["Ctrl+U", "clear"]]]
      : [[["a", "apply", !!selected], ["e", "edit", !!selected], ["n", "new"], ["Space", "mark", !!selected],
          ["A", "mark all", !!selected], ["x", marks.length ? `remove ${marks.length}` : "remove", !!selected || !!marks.length],
          ...(marks.length ? [["Esc", "unmark"] as Hint] : [])],
         [["f", "filter"], ["t", "trash"], ["s", "sources"], ["c", "settings"], ["r", "rescan"], ["?", "help"], ["q", "quit"]]];
  const barRows = keyRows(groups, columns);
  const workspaceH = Math.max(6, rows - 1 - 3 - 1 - barRows - 1);
  const listW = Math.max(24, Math.floor(columns * 0.42));
  const previewW = columns - listW - 1;
  const projectW = Math.floor(columns * 0.4);
  const searchW = columns - projectW - 1;
  const listRows = workspaceH - 2;
  const listInner = listW - 4;
  const previewInner = previewW - 4;

  const status = useMemo(() => {
    if (!selected) return "";
    try {
      return installationStatus(selected, targetPaths(config, project));
    } catch (exc) {
      return (exc as Error).message;
    }
    // stack.length makes it check again after dialogs that install or remove.
  }, [selected, config, project, stack.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const meta = useMemo(() => {
    if (!selected) return [];
    const out: { text: string; color?: string; prose?: boolean }[] = [];
    const rowsOf = (label: string, value: string, color?: string, isPath = false) => {
      const [first, ...rest] = isPath ? wrapPath(value, previewInner - 10) : wrap(value, previewInner - 10);
      out.push({ text: pad(label, 10) + first, color });
      rest.forEach((r) => out.push({ text: " ".repeat(10) + r, color }));
    };
    rowsOf("Path", short(selected.directory), undefined, true);
    selected.copies.forEach((copy, i) =>
      rowsOf(i ? "" : "Copies", short(copy.directory) + (copy.identical ? "" : " (differs)"), undefined, true));
    if (selected.tags.length) rowsOf("Tags", selected.tags.join(", "));
    rowsOf("Installed", status);
    if (isSymlink(selected.directory)) rowsOf("Links to", short(resolveLoose(selected.directory)), undefined, true);
    if (selected.error) rowsOf("Problem", selected.error, "red");
    if (selected.description && !selected.error) {
      out.push({ text: "" });
      wrap(selected.description.split(/\s+/).join(" "), previewInner).forEach((t) => out.push({ text: t, prose: true }));
    }
    const cap = Math.max(1, Math.floor((workspaceH - 2) / 2));
    if (out.length > cap) {
      out.length = cap;
      const last = out[cap - 1].text;
      out[cap - 1] = { ...out[cap - 1],
        text: textWidth(last) + 2 <= previewInner ? `${last} …` : truncate(last, previewInner) };
    }
    return out;
  }, [selected, status, previewInner, workspaceH]);

  const bodyLines = useMemo(() => {
    if (!selected) {
      const intro = scanning ? "Scanning for SKILL.md files…"
        : "## Start your library\n\nPress n to create a skill, or s to add scan folders.\n\n"
          + "The app finds directories containing SKILL.md, including hidden agent folders.";
      return markdown(intro, previewInner);
    }
    return markdown(body(selected.text) || "No instructions yet.", previewInner);
  }, [selected, scanning, previewInner]);
  const bodyH = Math.max(1, workspaceH - 2 - (meta.length ? meta.length + 1 : 0));
  const maxTop = Math.max(0, bodyLines.length - bodyH);
  const top = Math.min(previewTop, maxTop);
  const scrollPreview = (delta: number) => setPreview({ directory: selected?.directory ?? "",
    top: Math.max(0, Math.min(maxTop, top + delta)) });

  // Actions
  const afterChange = (changed: boolean) => { if (changed) rescan(config); };
  const move = (delta: number) => setSelectedDir((prev) => {
    const at = Math.max(0, filtered.findIndex((s) => s.directory === prev));
    return filtered[Math.max(0, Math.min(filtered.length - 1, at + delta))]?.directory ?? null;
  });
  const moveTo = (index: number) => setSelectedDir(filtered[index]?.directory ?? null);
  const clearSearch = () => { setQuery(""); setSearchKey((k) => k + 1); };

  const select = (r: Row) => {
    if (r.facet) setFilter({ ...filter, [r.facet]: r.value });
  };
  const selectable = panelRows.flatMap((r, i) => (r.facet ? [i] : []));
  const moveRow = (delta: number) => {
    const target = rowIndex + delta;
    const i = delta > 0 ? selectable.find((j) => j >= target) ?? selectable.at(-1)!
      : selectable.findLast((j) => j <= target) ?? selectable[0];
    setHighlight({ facet: panelRows[i].facet!, value: panelRows[i].value });
  };
  const setOpen = (folder: string, open: boolean) => setExpanded((prev) => {
    const next = new Set(prev);
    if (open) next.add(folder);
    else next.delete(folder);
    return next;
  });
  const openAll = (folders: Folder[]) => setExpanded((prev) => {
    const next = new Set(prev);
    const visit = (folder: Folder) => {
      if (!folder.children.length) return;
      next.add(folder.path);
      folder.children.forEach(visit);
    };
    folders.forEach(visit);
    return next;
  });
  // Highlight a folder and open the folders above it, so the filter panel shows where the list is.
  const reveal = (folder: string) => {
    setHighlight({ facet: "folder", value: folder });
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let f = facets.folders.get(folder)?.parent; f; f = f.parent) next.add(f.path);
      return next;
    });
  };
  // Start on the current selection in the section used last, so opening the panel never changes the list.
  const openFilter = () => {
    if (highlight.facet === "folder") reveal(filter.folder);
    else setHighlight({ facet: highlight.facet, value: filter[highlight.facet] });
    setFocus("filter");
  };
  const stepTo = (delta: number) => {
    const folder = stepFolder(facets, counts, filter.folder, delta);
    if (folder === filter.folder) return;
    setFilter({ ...filter, folder });
    reveal(folder);
  };

  const actions = {
    apply: () => selected && nav.push({ type: "apply", skill: selected }),
    edit: () => {
      if (!selected) return;
      let skill = readSkill(selected.directory);
      nav.push({ type: "editor", kind: "markdown", title: `Edit ${short(skillFile(skill))} · original backed up on save`,
        text: skill.text, save: (text) => {
          new Store(config).save(skill, text);
          // :w keeps the editor open, so the next save checks the file against this one.
          skill = { ...skill, text };
        }, done: afterChange });
    },
    new: () => {
      // The first save creates the skill. Saving again with :w updates it.
      let created: Skill | undefined;
      nav.push({ type: "editor", kind: "markdown", title: `New skill in ${short(absolute(config.library))}`,
        text: TEMPLATE, save: (text) => {
          const store = new Store(config);
          if (!created) return void (created = readSkill(store.create(text)));
          store.save(created, text);
          created = { ...created, text };
        }, done: afterChange });
    },
    // Removes the marked folders, or the selected skill when nothing is marked.
    remove: () => {
      const dirs = marks.length ? marks : selected ? [locationIn(selected, filter.folder)] : [];
      if (!dirs.length) return;
      const removing = new Set(dirs);
      // Copies left out of the removal stay, and the next scan lists the skill at one of them.
      const kept = (skill: Skill) => locations(skill).filter((d) => !removing.has(d)).length;
      const keeping = skills.filter((s) => isMarked(s, removing) && kept(s) > 0);
      const [dir] = dirs;
      const message = dirs.length === 1
        ? `Move this ${isSymlink(dir) ? "link only" : "entire folder and all its files"} to the app trash?\n\n`
          + `${short(dir)}\n\nOther agents linking to this folder may stop finding it. Restore it from Trash.`
          + (keeping.length ? `\n\nCopies in ${kept(keeping[0])} other folders stay.` : "")
        : `Move these ${dirs.length} skills to the app trash? Folders move with all their files. `
          + "Links move without the folders they point to.\n\n"
          + "Other agents linking to these folders may stop finding them. Restore them from Trash."
          + (keeping.length ? `\n\nCopies of ${keeping.length} of these skills stay in other folders.` : "");
      nav.push({ type: "confirm", message,
        items: dirs.length === 1 ? undefined : dirs.map((d) => short(d) + (isSymlink(d) ? "  (link)" : "")),
        done: (ok) => {
          if (!ok) return;
          const store = new Store(config);
          const failed: string[] = [];
          let error = "";
          for (const d of dirs) {
            try {
              store.trash(d);
            } catch (exc) {
              failed.push(d);
              error ||= (exc as Error).message;
            }
          }
          // Folders that failed stay marked, so x tries them again.
          if (marks.length) setMarked(new Set(failed));
          if (failed.length < dirs.length) rescan(config);
          if (dirs.length === 1) {
            setNotice(failed.length ? { text: error, tone: "error" } : { text: `Moved ${short(dir)} to Trash`, tone: "ok" });
          } else if (failed.length) {
            setNotice({ text: `Moved ${dirs.length - failed.length} of ${dirs.length} skills to Trash. ${error}: `
              + short(failed[0]) + (failed.length > 1 ? ` and ${failed.length - 1} more` : ""), tone: "error" });
          } else {
            setNotice({ text: `Moved ${dirs.length} skills to Trash`, tone: "ok" });
          }
        } });
    },
    mark: () => {
      if (!selected) return;
      setMarked((prev) => {
        const next = new Set(prev);
        if (isMarked(selected, prev)) locations(selected).forEach((d) => next.delete(d));
        else next.add(locationIn(selected, filter.folder));
        return next;
      });
      move(1);
    },
    // Mark every listed skill, or unmark them when they are all marked already.
    markAll: () => setMarked((prev) => {
      const next = new Set(prev);
      const all = filtered.every((s) => isMarked(s, prev));
      for (const skill of filtered) {
        if (all) locations(skill).forEach((d) => next.delete(d));
        else if (!isMarked(skill, prev)) next.add(locationIn(skill, filter.folder));
      }
      return next;
    }),
    trash: () => nav.push({ type: "trash" }),
    sources: () => {
      let saved = config;
      nav.push({ type: "editor", kind: "text", title: "Scan folders · one directory per line · ~ is supported",
        text: config.roots.join("\n"),
        save: (text) => {
          const roots = [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(absolute))];
          for (const root of roots) {
            if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`Directory not found: ${root}`);
          }
          saved = new Config(config.home, roots, config.library, config.targets, config.excludes);
          saved.save();
          setConfig(saved);
        },
        done: (changed) => { if (changed) rescan(saved); } });
    },
    settings: () => {
      let saved = config;
      nav.push({ type: "editor", kind: "json", title: "Settings · scan roots, library, agent targets, exclusions",
        text: config.text(),
        save: (text) => {
          saved = Config.fromText(config.home, text);
          saved.save();
          setConfig(saved);
        },
        done: (changed) => { if (changed) rescan(saved); } });
    },
    rescan: () => rescan(config),
    help: () => nav.push({ type: "help" }),
  };

  useInput((input, key) => {
    if (focus === "filter") {
      const page = Math.max(1, workspaceH - 3);
      if (key.tab) setFocus("project");
      else if (key.escape || input === "f") setFocus("list");
      else if (key.return) { select(row); setFocus("list"); }
      else if (input === " ") select(row);
      else if (key.upArrow || input === "k") moveRow(-1);
      else if (key.downArrow || input === "j") moveRow(1);
      else if (key.pageUp) moveRow(-page);
      else if (key.pageDown) moveRow(page);
      else if (key.home || input === "g") moveRow(-panelRows.length);
      else if (key.end || input === "G") moveRow(panelRows.length);
      else if ((key.rightArrow || input === "l") && row.folder?.children.length) {
        if (row.open) moveRow(1);
        else setOpen(row.value, true);
      } else if (key.leftArrow || input === "h") {
        if (row.open) setOpen(row.value, false);
        else if (row.folder?.parent) setHighlight({ facet: "folder", value: row.folder.parent.path });
      } else if (input === "*") openAll(row.folder ? [row.folder] : row.facet === "folder" ? facets.roots : []);
      return;
    }
    if (focus !== "list") {
      if (key.tab && focus === "search") openFilter();
      else if (key.tab) setFocus("list");
      else if (focus === "search" && key.escape) { clearSearch(); setFocus("list"); }
      else if (key.return || key.escape) setFocus("list");
      else if (focus === "search" && (key.upArrow || key.downArrow)) move(key.upArrow ? -1 : 1);
      return;
    }
    // Ink reports Ctrl+A as input "a" with key.ctrl, so without this every Ctrl+letter would run the letter's action.
    if (key.ctrl) return;
    if (key.upArrow || input === "k") move(-1);
    else if (key.downArrow || input === "j") move(1);
    else if (key.home || input === "g") moveTo(0);
    else if (key.end || input === "G") moveTo(filtered.length - 1);
    else if (key.pageDown) scrollPreview(Math.max(1, bodyH - 1));
    else if (key.pageUp) scrollPreview(-Math.max(1, bodyH - 1));
    else if (input === "/" || key.tab) setFocus("search");
    else if (input === "p") setFocus("project");
    else if (input === "f") openFilter();
    else if (input === "[" || input === "]") stepTo(input === "]" ? 1 : -1);
    else if (key.escape && marks.length) setMarked(new Set());
    else if (key.escape && (query || filtering)) { clearSearch(); setFilter(NO_FILTER); }
    else if (input === " ") actions.mark();
    else if (input === "A") actions.markAll();
    else if (key.return || input === "a") actions.apply();
    else if (input === "e") actions.edit();
    else if (input === "n") actions.new();
    else if (input === "x" || key.delete) actions.remove();
    else if (input === "t") actions.trash();
    else if (input === "s") actions.sources();
    else if (input === "c") actions.settings();
    else if (input === "r") actions.rescan();
    else if (input === "?") actions.help();
    else if (input === "q") exit();
  }, { isActive: !modal });

  // Ctrl+C quits from every screen but the editor, where it leaves Insert mode as in Vim.
  useInput((input, key) => {
    if (key.ctrl && input === "c") exit();
  }, { isActive: stack.at(-1)?.screen.type !== "editor" });

  listTop.current = follow(listTop.current, cursor, listRows, filtered.length);
  const longestName = useMemo(
    () => filtered.reduce((w, s) => Math.max(w, s.name.length + (s.error ? 2 : 0)), 4), [filtered]);
  // While anything is marked, each row starts with a column for the mark.
  const markW = marks.length ? 2 : 0;
  const rowInner = listInner - markW;
  const nameW = Math.min(Math.floor(rowInner * 0.45), longestName);
  // Measuring and truncating text is slow, so each row's columns are kept until the widths change.
  const rowCache = useMemo(() => new WeakMap<Skill, { name: string; description: string; selected: Map<string, string> }>(), [nameW, rowInner, listInner]);
  const rowText = (skill: Skill) => {
    let row = rowCache.get(skill);
    if (!row) {
      row = { name: pad((skill.error ? "! " : "") + skill.name, nameW),
        description: truncate(skill.description.split(/\s+/).join(" "), Math.max(0, rowInner - nameW - 2)), selected: new Map() };
      rowCache.set(skill, row);
    }
    return row;
  };
  const count = filtered.length === skills.length ? `${skills.length}` : `${filtered.length} of ${skills.length}`;
  // A long folder path keeps its end, which names the collection.
  const chosen = [STATUSES.find(([value]) => value === shown.status)?.[1], shown.tag && `tag ${shown.tag}`]
    .filter(Boolean).join(" · ");
  const filterHint = focus === "filter" ? "" : "  · f to filter · [ ] prev/next folder";
  const folderW = columns - 1 - textWidth(` Filter: ${chosen ? ` · ${chosen}` : ""}${filterHint}`);
  const scope = [shown.folder && truncate(short(shown.folder), Math.max(12, folderW), "start"), chosen]
    .filter(Boolean).join(" · ");
  const warnings = scanErrors.length;
  const statusLine: Message = notice ?? (scanning
    ? { text: `Scanning folders in the background… ${skills.length} found so far`, tone: "info" }
    : { text: `${skills.length} skills found`
        + (warnings ? ` · ${warnings} scan warning${warnings === 1 ? "" : "s"}, press ? for details` : ""), tone: "info" });

  const renderScreen = (screen: Screen, active: boolean) => {
    const common = { active, columns, rows, nav };
    switch (screen.type) {
      case "editor": return <EditorScreen {...common} {...screen} />;
      case "apply": return <ApplyScreen {...common} skill={screen.skill} config={config} initialProject={project} done={afterChange} />;
      case "confirm": return <ConfirmScreen {...common} message={screen.message} items={screen.items} done={screen.done} />;
      case "trash": return <TrashScreen {...common} config={config} done={afterChange} />;
      case "help": return <HelpScreen {...common} config={config} scanErrors={scanErrors} />;
    }
  };

  return (
    <Box flexDirection="column" width={columns} height={rows}>
      <Box display={modal ? "none" : "flex"} flexDirection="column" height={rows}>
        <Text wrap="truncate">
          <Text {...TYPE.title}> Skills cabinet</Text>
          <Text {...TYPE.secondary}>  Find and install local agent skills</Text>
        </Text>
        <Box flexDirection="row" gap={1} height={3}>
          <Panel title="Search  /" width={searchW} height={3} focused={focus === "search"}>
            <LineInput key={searchKey} focused={focus === "search" && !modal} width={searchW - 5}
              placeholder="Name, description, or path" onChange={setQuery} />
          </Panel>
          <Panel title="Project  p" width={projectW} height={3} focused={focus === "project"}>
            <LineInput initial={initialProject} focused={focus === "project" && !modal} width={projectW - 5}
              placeholder="Blank for user-wide targets" onChange={setProject} />
          </Panel>
        </Box>
        <Text wrap="truncate">
          <Text {...TYPE.secondary}> Filter: </Text>
          <Text {...(scope ? TYPE.accent : TYPE.secondary)}>{scope || "all skills"}</Text>
          <Text {...TYPE.secondary}>{filterHint}</Text>
        </Text>
        <Box flexDirection="row" gap={1} height={workspaceH}>
          <Panel title={`Skills · ${count}${marks.length ? ` · ${marks.length} marked` : ""}`} width={listW}
            height={workspaceH} focused={focus === "list"}>
            {filtered.length === 0 ? (
              <Text {...TYPE.secondary}>{scanning ? "Scanning…" : skills.length ? "No matching skills" : "No skills found"}</Text>
            ) : filtered.slice(listTop.current, listTop.current + listRows).map((skill, i) => {
              const index = listTop.current + i;
              const isCursor = index === cursor;
              const { name, description, selected } = rowText(skill);
              const mark = markW ? (isMarked(skill) ? "● " : "  ") : "";
              if (isCursor) {
                let selectedText = selected.get(mark);
                if (selectedText === undefined) {
                  selectedText = pad(`${mark}${name}  ${description}`, listInner);
                  selected.set(mark, selectedText);
                }
                return (
                  <Text key={skill.directory} wrap="truncate" inverse={focus === "list"} {...(focus === "list" ? TYPE.body : TYPE.accent)}>
                    {selectedText}
                  </Text>
                );
              }
              return (
                <Text key={skill.directory} wrap="truncate">
                  <Text {...TYPE.accent}>{mark}</Text>
                  <Text color={skill.error ? "red" : undefined}>{name}</Text>
                  <Text {...TYPE.secondary}>  {description}</Text>
                </Text>
              );
            })}
          </Panel>
          {focus === "filter" ? (
            <FilterPanel rows={panelRows} cursor={rowIndex} filter={filter} width={previewW} height={workspaceH} />
          ) : (
            <Panel title={selected?.name ?? "Preview"} width={previewW} height={workspaceH}
              right={maxTop > 0 ? `${Math.round((top / maxTop) * 100)}%` : ""}>
              {meta.map((m, i) => (
                <Text key={`m${i}`} wrap="truncate" color={m.color}>
                  {/* Ink gives an empty Text no height, so the blank line before the description needs a space. */}
                  {!m.text ? " " : m.color || m.prose ? m.text
                    : <><Text {...TYPE.secondary}>{m.text.slice(0, 10)}</Text>{m.text.slice(10)}</>}
                </Text>
              ))}
              {meta.length ? <Text {...TYPE.secondary}>{"─".repeat(Math.max(0, previewInner))}</Text> : null}
              {bodyLines.slice(top, top + bodyH).map((line, i) => <StyledLine key={`b${top + i}`} line={line} />)}
            </Panel>
          )}
        </Box>
        <KeyBar groups={groups} width={columns} />
        <Text wrap="truncate" {...(statusLine.tone === "info" ? TYPE.secondary : { color: toneColor(statusLine.tone) })}> {statusLine.text}</Text>
      </Box>
      {stack.map(({ id, screen }, i) => (
        <Box key={id} display={i === stack.length - 1 ? "flex" : "none"} flexDirection="column" height={rows}>
          {renderScreen(screen, i === stack.length - 1)}
        </Box>
      ))}
    </Box>
  );
}

/** Folders, statuses, and tags with their skill counts. ● marks each selection. */
function FilterPanel({ rows, cursor, filter, width, height }: {
  rows: Row[]; cursor: number; filter: Filter; width: number; height: number;
}) {
  const top = useRef(0);
  const inner = width - 4;
  const visible = height - 2;
  top.current = follow(top.current, cursor, visible, rows.length);
  // Show a section's heading along with its first row.
  if (top.current === cursor && cursor > 0 && !rows[cursor - 1].facet) top.current--;
  const countW = Math.max(...rows.map((r) => String(r.count).length));
  return (
    <Panel title="Filter  f" width={width} height={height} focused>
      {rows.slice(top.current, top.current + visible).map((row, i) => {
        const index = top.current + i;
        if (!row.facet) return <Text key={index} {...TYPE.heading} wrap="truncate">{row.label}</Text>;
        const on = filter[row.facet] === row.value;
        const twisty = !row.folder ? "" : !row.folder.children.length ? "  " : row.open ? "▾ " : "▸ ";
        const indent = " " + "  ".repeat(row.depth);
        const count = String(row.count).padStart(countW);
        const labelW = Math.max(0, inner - 1 - textWidth(indent + twisty) - 1 - countW);
        const label = pad(truncate(row.label, labelW, "middle"), labelW);
        if (index === cursor) {
          return <Text key={index} inverse wrap="truncate">{on ? "●" : " "}{indent}{twisty}{label} {count}</Text>;
        }
        return (
          <Text key={index} wrap="truncate" dimColor={!row.count && !on}>
            <Text {...TYPE.accent}>{on ? "●" : " "}</Text>{indent}<Text {...TYPE.secondary}>{twisty}</Text>
            <Text {...(on ? TYPE.accent : TYPE.body)}>{label}</Text><Text {...TYPE.secondary}> {count}</Text>
          </Text>
        );
      })}
    </Panel>
  );
}

// ---------- Dialog screens ----------

interface ScreenProps {
  active: boolean;
  columns: number;
  rows: number;
  nav: Nav;
}

const EDITOR_KEYS: Record<"normal" | "insert" | "visual" | "command", Hint[][]> = {
  normal: [[["i", "insert"], ["v", "select"], ["u", "undo"]],
    [[":w", "save"], [":x", "save and close"], [":q!", "discard"], ["Ctrl+G", "open in $EDITOR"]]],
  insert: [[["Esc", "normal mode"], ["Ctrl+S", "save and close"], ["Ctrl+G", "open in $EDITOR"]]],
  visual: [[["d", "delete"], ["y", "yank"], ["c", "change"], [">", "indent"], ["Esc", "cancel"]]],
  command: [[["Enter", "run"], ["Esc", "cancel"], ["↑↓", "history"]]],
};

/** A Vim editor. :w saves and stays open, :x and Ctrl+S save and close, :q closes, and :q! drops changes. */
function EditorScreen({ active, columns, rows, nav, title, text, kind, save, done }: ScreenProps & Editing) {
  const [vim, render] = useVim(text);
  const [error, setError] = useState("");
  // The text as last saved, which tells :q whether there are changes, and whether anything was saved at all.
  const saved = useRef(text);
  const wrote = useRef(false);
  const { suspendTerminal } = useApp();
  const groups = EDITOR_KEYS[vim.cmdline ? "command" : vim.visual() ? "visual"
    : vim.mode === "insert" || vim.mode === "replace" ? "insert" : "normal"];
  // The key bar keeps one height in every mode, so the text doesn't jump when the mode changes.
  const barRows = Math.max(...Object.values(EDITOR_KEYS).map((g) => keyRows(g, columns)));
  const errorLines = error ? wrap(error, columns - 4) : [];
  const viewH = Math.max(3, rows - barRows - 3 - (errorLines.length ? errorLines.length + 1 : 0));

  const openExternal = async () => {
    const editor = process.env.VISUAL || process.env.EDITOR || "vi";
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tui-skills-"));
    const file = path.join(dir, kind === "json" ? "config.json" : kind === "markdown" ? "SKILL.md" : "sources.txt");
    try {
      fs.writeFileSync(file, vim.text());
      let status: number | null = 0;
      await suspendTerminal(() => {
        status = spawnSync(`${editor} '${file.replaceAll("'", "'\\''")}'`, { stdio: "inherit", shell: true }).status;
      });
      if (status !== 0) throw new Error(`${editor} exited with status ${status}`);
      const updated = fs.readFileSync(file, "utf-8");
      if (updated !== vim.text()) vim.load(updated);
      setError("");
    } catch (exc) {
      setError((exc as Error).message);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      render();
    }
  };

  /** Save, close, or both, for :w, :q, :x, ZZ, and Ctrl+S. Returns whether the editor closed. */
  const run = ({ write, quit, force }: Command): boolean => {
    const current = vim.text();
    const dirty = current !== saved.current;
    if (write === true || (write === "changed" && dirty)) {
      try {
        save(current);
      } catch (exc) {
        setError((exc as Error).message);
        return false;
      }
      saved.current = current;
      wrote.current = true;
      setError("");
      vim.message = `${vim.lines.length}L, ${Buffer.byteLength(current)}B written`;
    } else if (quit && dirty && !force) {
      vim.message = "E37: No write since last change (add ! to override)";
      vim.error = true;
      return false;
    }
    if (!quit) return false;
    nav.pop();
    done(wrote.current);
    return true;
  };

  useInput((input, key) => {
    if (key.ctrl && input === "g") return void openExternal();
    vim.height = viewH;
    if (key.ctrl && input === "s") {
      if (run({ write: true, quit: true, force: false })) return;
    } else {
      for (const name of vimKeys(input, key)) {
        const command = vim.press(name);
        if (command && run(command)) return;
      }
    }
    render();
  }, { isActive: active });
  usePaste((pasted) => {
    vim.height = viewH;
    vim.press({ paste: pasted });
    render();
  }, { isActive: active });

  return (
    <>
      <Panel title={title} width={columns} height={rows - barRows} focused
        right={vim.text() !== saved.current ? "modified" : ""}>
        <EditorView vim={vim} width={columns - 4} height={viewH} focused={active} />
        <VimStatus vim={vim} width={columns - 4} height={viewH} />
        {errorLines.length ? <Text> </Text> : null}
        {errorLines.map((line, i) => <Text key={i} color="yellow">{line}</Text>)}
      </Panel>
      <Box flexDirection="column" height={barRows} flexShrink={0}>
        <KeyBar groups={groups} width={columns} />
      </Box>
    </>
  );
}

function ApplyScreen({ active, columns, rows, nav, skill, config, initialProject, done }: ScreenProps & {
  skill: Skill; config: Config; initialProject: string; done: (changed: boolean) => void;
}) {
  const [project, setProject] = useState(initialProject);
  const [mode, setMode] = useState<InstallMode>("copy");
  const [checked, setChecked] = useState(() => AGENT_NAMES.map(() => false));
  const [focus, setFocus] = useState(2); // 0 project, 1 mode, then one row per agent
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [, refresh] = useState(0);
  const changed = useRef(false);
  const store = useMemo(() => new Store(config), [config]);

  let paths: Record<string, string> | null = null;
  let pathError = "";
  try {
    paths = targetPaths(config, project);
  } catch (exc) {
    pathError = (exc as Error).message;
  }

  const apply = () => {
    if (!paths) return setMessages([{ text: pathError, tone: "error" }]);
    const agents = AGENT_NAMES.filter((_, i) => checked[i]);
    if (!agents.length) return setMessages([{ text: "Select at least one agent.", tone: "error" }]);
    const targets = paths;
    setBusy(true);
    setMessages([{ text: "Applying…", tone: "info" }]);
    setTimeout(() => {
      const out: Message[] = [];
      const installed = new Set<string>();
      for (const agent of agents) {
        const root = resolveLoose(targets[agent]);
        if (installed.has(root)) {
          out.push({ text: `${agent}: already installed in the shared folder`, tone: "info" });
          continue;
        }
        try {
          const dest = store.install(skill, targets[agent], mode);
          out.push({ text: `${agent}: applied to ${short(dest)}`, tone: "ok" });
          installed.add(root);
          changed.current = true;
        } catch (exc) {
          out.push({ text: `${agent}: ${(exc as Error).message}`, tone: "error" });
        }
      }
      setMessages(out);
      setBusy(false);
    }, 0);
  };

  const removeSelected = () => {
    if (!paths) return setMessages([{ text: pathError, tone: "error" }]);
    const targets = paths;
    const selected = [...new Set(AGENT_NAMES.filter((_, i) => checked[i])
      .map((agent) => path.join(targets[agent], skill.name)))].sort();
    if (!selected.length) return setMessages([{ text: "Select at least one agent.", tone: "error" }]);
    nav.push({ type: "confirm",
      message: "Move these installed folders or links to Trash?\n\n" + selected.map(short).join("\n"),
      done: (ok) => {
        if (!ok) return;
        const out: Message[] = [];
        for (const p of selected) {
          try {
            store.trash(p);
            out.push({ text: `Removed ${short(p)}`, tone: "ok" });
            changed.current = true;
          } catch (exc) {
            out.push({ text: (exc as Error).message, tone: "error" });
          }
        }
        setMessages(out);
        refresh((n) => n + 1);
      } });
  };

  const rowCount = 2 + AGENT_NAMES.length;
  useInput((input, key) => {
    if (busy) return;
    if (key.escape) {
      nav.pop();
      done(changed.current);
      return;
    }
    if (key.downArrow || (key.tab && !key.shift)) setFocus((f) => (f + 1) % rowCount);
    else if (key.upArrow || (key.tab && key.shift)) setFocus((f) => (f + rowCount - 1) % rowCount);
    else if (focus === 0) { if (key.return) setFocus(2); }
    else if (focus === 1 && (input === " " || key.leftArrow || key.rightArrow)) setMode((m) => (m === "copy" ? "link" : "copy"));
    else if (focus >= 2 && input === " ") setChecked((c) => c.map((v, i) => (i === focus - 2 ? !v : v)));
    else if (input === "A") setChecked((c) => c.map(() => !c.every(Boolean)));
    else if (key.return || input === "a") apply();
    else if (input === "x") removeSelected();
  }, { isActive: active });

  const groups: Hint[][] = [[["↑↓", "move"], ["Space", "toggle"], ["A", "all"], ["Enter", "apply selected"],
    ["x", "remove selected"], ["Esc", "close"]]];
  const barRows = keyRows(groups, columns);
  const inner = columns - 4;
  const pointer = (row: number) => <Text {...TYPE.accent}>{focus === row ? "› " : "  "}</Text>;
  const label = (text: string) => <Text>{pad(text, 9)}</Text>;
  const agentW = Math.max(...AGENT_NAMES.map((a) => a.length)) + 2;
  return (
    <>
      <Panel title={`Apply ${skill.name}`} width={columns} height={rows - barRows} focused>
        {wrap("Existing folders are never overwritten. Review unfamiliar skills before applying them.", inner)
          .map((line, i) => <Text key={i} {...TYPE.secondary}>{line}</Text>)}
        <Text> </Text>
        <Box flexDirection="row">
          {pointer(0)}{label("Project")}
          <LineInput initial={initialProject} focused={active && focus === 0} width={inner - 11}
            placeholder="Blank for user-wide installation" onChange={(v) => { setProject(v); setMessages([]); }} />
        </Box>
        <Text> </Text>
        <Text wrap="truncate">
          {pointer(1)}{label("Mode")}
          <Text {...(mode === "copy" ? TYPE.accent : TYPE.secondary)}>{mode === "copy" ? "●" : "○"} </Text>
          <Text>Copy</Text><Text {...TYPE.secondary}>  includes every file, keeps edits separate</Text>
        </Text>
        <Text wrap="truncate">
          {"           "}<Text {...(mode === "link" ? TYPE.accent : TYPE.secondary)}>{mode === "link" ? "●" : "○"} </Text>
          <Text>Link</Text><Text {...TYPE.secondary}>  shares future edits, keep the source in place</Text>
        </Text>
        <Text> </Text>
        <Text>{"  "}<Text {...TYPE.heading}>Agents</Text></Text>
        {AGENT_NAMES.map((agent, i) => {
          const dest = paths ? path.join(paths[agent], skill.name) : "";
          const state = dest && lexists(dest) ? (isSymlink(dest) ? "linked" : "installed") : "";
          return (
            <Text key={agent} wrap="truncate">
              {pointer(i + 2)}
              <Text {...(checked[i] ? TYPE.accent : TYPE.secondary)}>{checked[i] ? "[x]" : "[ ]"}</Text>{" "}
              <Text>{pad(agent, agentW)}</Text>
              <Text color="green">{pad(state, 11)}</Text>
              <Text {...TYPE.secondary}>{dest ? short(dest) : "—"}</Text>
            </Text>
          );
        })}
        <Text> </Text>
        {pathError ? <Text color="red">{pathError}</Text>
          : messages.map((m, i) => <Text key={i} color={toneColor(m.tone)}>{m.text}</Text>)}
      </Panel>
      <KeyBar groups={groups} width={columns} />
    </>
  );
}

/** `items` are listed one per line below the message, as many as fit, followed by a count of the rest. */
function ConfirmScreen({ active, columns, rows, nav, message, items = [], done }: ScreenProps & {
  message: string; items?: string[]; done: (ok: boolean) => void;
}) {
  useInput((input, key) => {
    if (input === "y" || input === "Y") { nav.pop(); done(true); }
    else if (input === "n" || input === "N" || key.escape) { nav.pop(); done(false); }
  }, { isActive: active });
  const width = Math.min(columns, 90);
  const lines = message.split("\n").flatMap((line) => wrap(line, width - 4)).map((l) => l || " ");
  const room = Math.max(1, rows - lines.length - 6);
  const listed = items.length > room ? items.slice(0, room - 1) : items;
  const more = items.length - listed.length;
  const listH = items.length ? 1 + listed.length + (more ? 1 : 0) : 0;
  return (
    <Box width={columns} height={rows} alignItems="center" justifyContent="center">
      <Panel title="Confirm" width={width} height={lines.length + listH + 5} focused>
        {lines.map((line, i) => <Text key={i}>{line}</Text>)}
        {items.length ? <Text> </Text> : null}
        {listed.map((item, i) => <Text key={`i${i}`} wrap="truncate">{truncate(item, width - 4, "start")}</Text>)}
        {more ? <Text {...TYPE.secondary}>and {more} more</Text> : null}
        <Text> </Text>
        <Text>y<Text {...TYPE.secondary}> confirm   </Text>
          n<Text {...TYPE.secondary}> cancel</Text></Text>
      </Panel>
    </Box>
  );
}

function TrashScreen({ active, columns, rows, nav, config, done }: ScreenProps & {
  config: Config; done: (changed: boolean) => void;
}) {
  const store = useMemo(() => new Store(config), [config]);
  const [records, setRecords] = useState(() => store.trashEntries());
  const [cursor, setCursor] = useState(0);
  const [message, setMessage] = useState<Message | null>(null);
  const changed = useRef(false);
  const top = useRef(0);

  const groups: Hint[][] = [[["↑↓", "select"], ["Enter", "restore"], ["Esc", "close"]]];
  const barRows = keyRows(groups, columns);
  const listH = Math.max(1, rows - barRows - 2 - 4);
  top.current = follow(top.current, cursor, listH, records.length);
  const items = records.slice(top.current, top.current + listH).map((record) => {
    let original = "Unreadable trash record";
    try {
      original = short(JSON.parse(fs.readFileSync(record, "utf-8")).original);
    } catch { /* shown as unreadable */ }
    const id = path.basename(path.dirname(record));
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(id);
    return { removed: m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : id, original };
  });

  useInput((input, key) => {
    if (key.escape || input === "q") { nav.pop(); done(changed.current); }
    else if (key.upArrow || input === "k") setCursor((c) => Math.max(0, c - 1));
    else if (key.downArrow || input === "j") setCursor((c) => Math.min(records.length - 1, c + 1));
    else if ((key.return || input === "r") && records.length) {
      try {
        const restored = store.restore(records[cursor]);
        changed.current = true;
        const next = store.trashEntries();
        setRecords(next);
        setCursor((c) => Math.max(0, Math.min(c, next.length - 1)));
        setMessage({ text: `Restored ${short(restored)}`, tone: "ok" });
      } catch (exc) {
        setMessage({ text: (exc as Error).message, tone: "error" });
      }
    }
  }, { isActive: active });

  const inner = columns - 4;
  return (
    <>
      <Panel title="Trash" width={columns} height={rows - barRows} focused
        right={`${records.length} item${records.length === 1 ? "" : "s"}`}>
        <Text {...TYPE.secondary} wrap="truncate">Restore removed skill folders or links to their original path.</Text>
        <Text> </Text>
        <Box flexDirection="column" height={listH}>
          {items.length === 0 ? <Text {...TYPE.secondary}>Trash is empty.</Text>
            : items.map((item, i) => {
              const index = top.current + i;
              const line = `${pad(item.removed, 19)}  ${truncate(item.original, inner - 21, "start")}`;
              return index === cursor
                ? <Text key={index} inverse wrap="truncate">{pad(line, inner)}</Text>
                : <Text key={index} wrap="truncate"><Text {...TYPE.secondary}>{line.slice(0, 21)}</Text>{line.slice(21)}</Text>;
            })}
        </Box>
        <Text> </Text>
        {message ? <Text color={toneColor(message.tone)} wrap="truncate">{message.text}</Text> : <Text> </Text>}
      </Panel>
      <KeyBar groups={groups} width={columns} />
    </>
  );
}

function helpText(config: Config, scanErrors: string[]): string {
  return `# Skills cabinet

## Keys

- ↑↓ or j/k select a skill. g and G jump to the first and last. PgUp and PgDn scroll the preview.
- / searches names, descriptions, and paths. Enter keeps the search. Esc clears it.
- f opens the filter panel in place of the preview. It lists folders as a tree, install status, and frontmatter tags, each with skill counts. The list previews the highlighted row. Space selects it, Enter selects it and closes the panel, → and ← open and close folders, * opens every folder below the highlighted one, and Esc closes without selecting. Tab from search also opens it.
- [ and ] step to the previous or next folder at the same level and skip empty ones. Select one collection's folder, read it, then press ] for the next.
- Search and filters combine, and each count in the panel reflects the other filters. Esc in the list clears them all. Tags come from frontmatter type, category, or tags.
- p sets a project directory for project-local targets. Blank means user-wide targets.
- Enter or a opens Apply, which copies or links the whole skill folder into the agents you select.
- e edits SKILL.md and saves a backup first. n creates a skill in your library.
- x moves the selected folder to this app's trash. For symlinks, only the link moves.
- Space marks the selected skill and moves down. A marks every listed skill, or unmarks them if all are marked. With skills marked, x moves every marked folder to trash after one confirmation, including marked skills the search or filter now hides. Esc clears the marks.
- Under a folder filter, x and marks act on the skill's folder inside the filtered folder. A skill can be listed there for a copy alone, and its other folders stay.
- t opens Trash, which restores removed items if their original path is free.
- s edits scan folders, one path per line. Removing a scan folder does not delete files.
- c edits settings as JSON. roots adds scan locations. excludes skips directory names or suffixes.
- r rescans. q quits.

## Editor

The editor uses Vim keys and opens in Normal mode. Press i to type and Esc or Ctrl+C to stop. Counts, motions, operators, text objects, Visual mode, registers, macros, marks, search, :s, :g, undo, and . behave as they do in Neovim. ds, cs, ys, and gc work as in vim-surround and vim-commentary.

- :w saves and keeps the editor open. :x, ZZ, and Ctrl+S save and close.
- :q closes the editor, but not while it has unsaved changes. :q! closes it and drops them.
- Ctrl+G opens the text in $VISUAL or $EDITOR and loads the result when you exit. u undoes that.
- Registers, the last search, and the last change carry over between editors. A line yanked in one skill puts into the next.
- Line numbers count from the cursor line, so counts such as 5j are easy to read off.
- Indents are two spaces. gq formats paragraphs to 79 columns, and gc comments lines out with <!-- -->.
- There are no folds, windows, shell filters, or clipboard registers. Paste with your terminal.

## Notes

- Codex and Pi share ~/.agents/skills, and Antigravity joins them in a project's .agents/skills. A shared folder needs one install.
- In Apply, x uninstalls only the selected agent targets, including links.
- Scans skip node_modules, Library, caches, virtual environments, and Git internals by default. To scan inside a skipped folder, add the skill directory itself with s.
- The preview checks for a skill with the same name in each target folder. It doesn't compare contents or check what an agent has loaded.
- Editing a linked skill changes the source for every agent using it. Apply copies again to update them.
- The app won't overwrite an existing installation. Remove it first, then apply the new version.
- Invalid skills remain visible so you can repair their frontmatter in the editor.
- This app never executes skills. Review their instructions and supporting files before use.
- Restart or reload the coding agent after applying changes. Pi supports /reload.

## Locations

- Configuration: ${short(path.join(config.home, "config.json"))}
- Backups: ${short(path.join(config.home, "backups"))}

## Scan warnings

${scanErrors.length ? scanErrors.map((e) => `- ${e}`).join("\n") : "None"}
`;
}

function HelpScreen({ active, columns, rows, nav, config, scanErrors }: ScreenProps & {
  config: Config; scanErrors: string[];
}) {
  const [top, setTop] = useState(0);
  const groups: Hint[][] = [[["↑↓", "scroll"], ["PgUp/PgDn", "page"], ["Esc", "close"]]];
  const barRows = keyRows(groups, columns);
  const lines = useMemo(() => markdown(helpText(config, scanErrors), columns - 4), [config, scanErrors, columns]);
  const height = rows - barRows - 2;
  const maxTop = Math.max(0, lines.length - height);
  useInput((input, key) => {
    if (key.escape || input === "q" || input === "?") nav.pop();
    else if (key.upArrow || input === "k") setTop((t) => Math.max(0, t - 1));
    else if (key.downArrow || input === "j") setTop((t) => Math.min(maxTop, t + 1));
    else if (key.pageUp) setTop((t) => Math.max(0, t - height + 1));
    else if (key.pageDown) setTop((t) => Math.min(maxTop, t + height - 1));
  }, { isActive: active });
  return (
    <>
      <Panel title="Help" width={columns} height={rows - barRows} focused
        right={maxTop ? `${Math.round((top / maxTop) * 100)}%` : ""}>
        {lines.slice(top, top + height).map((line, i) => <StyledLine key={top + i} line={line} />)}
      </Panel>
      <KeyBar groups={groups} width={columns} />
    </>
  );
}
