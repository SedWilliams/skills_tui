// Vim keybindings for the editor. The engine has no Ink or React, so tests drive it with Vim's key
// notation: press("d"), press("<Esc>"). Where Vim and Neovim differ, it follows Neovim's defaults:
// Y yanks to the end of the line, and gg, G, and dd keep the cursor's column.

export type Mode = "normal" | "insert" | "replace" | "visual" | "vline" | "vblock";
export interface Pos { row: number; col: number }
type Kind = "char" | "line" | "block";
interface Register { text: string; kind: Kind; keys?: Input[] }
/** A key or a paste. Keys are single characters or names in angle brackets, such as <Esc> and <C-r>. */
export type Input = string | { paste: string };
/** A request for the screen. :w writes, :q quits, and :x writes only when the text changed. */
export interface Command { write: boolean | "changed"; quit: boolean; force: boolean }

/** A change for . to repeat. `lines` marks a count of lines from Visual mode, which . cuts to the lines left. */
interface Change { count: number; keys: Input[]; lines?: boolean }
/** Registers, history, and the last search, change, and f or t outlive one editor, like a Vim session. */
export interface Session {
  registers: Map<string, Register>;
  search?: { pattern: string; backward: boolean };
  substitute?: { pattern: string; replacement: string };
  find?: { key: string; char: string };
  change?: Change;
  inserted: string;
  history: { ":": string[]; "/": string[] };
}
export const newSession = (): Session => ({ registers: new Map(), inserted: "", history: { ":": [], "/": [] } });

/** Text to go back to, and where the cursor was when the change first edited the text. */
interface Undo { lines: string[]; pos?: Pos }
/** Where a motion goes. `fail` marks a motion that moved as far as it could and then failed, as w and e can. */
interface Target {
  pos: Pos; kind: "excl" | "incl" | "line"; jump?: boolean; keepWant?: boolean; want?: number; fail?: boolean;
}
type Motion = (count: number) => Target | null;
/**
 * Text to operate on. Charwise ranges end before `b`, and `incl` records that the motion included its last
 * character. Linewise ranges cover rows a.row to b.row. Block ranges cover columns a.col up to b.col.
 */
interface Range { a: Pos; b: Pos; kind: Kind; incl?: boolean; start?: Pos }
/** A search match from `a` up to `b`. `wrapped` when the search went past an end of the text to find it. */
interface Match { a: Pos; b: Pos; wrapped: boolean }
interface Cmdline {
  prompt: string; text: string; done: (text: string) => void;
  /** The view's top line when the command line opened, to go back to if it is cancelled. */
  top: number;
  /** History: the text typed before going through it with the arrow keys, and the entry shown. */
  recall?: string; index?: number;
  /** Waiting for a register name after Ctrl-R. */
  register?: boolean;
}
interface Insert {
  start: Pos; count: number; text: string;
  /** The line's indent came from autoindent and nothing was typed after it. */
  auto: boolean;
  /** Lines as they were before Replace mode, so backspace can restore them. */
  replaced?: string[];
  /** A Visual block insert, copied to the block's other lines on Esc. Infinity is the end of each line. After I and
   * A the cursor goes back to the block's left column, `home`. */
  block?: { rows: [number, number]; col: number; home?: number; append?: boolean };
  /** Waiting for a register name after Ctrl-R. */
  register?: boolean;
  /** The indent of a line opened with o or O, which a count repeats. */
  open?: string;
}

const SHIFT = 2; // shiftwidth and softtabstop, with spaces for tabs: the usual Markdown and JSON indent
const SCROLLOFF = 8;
const TEXT_WIDTH = 79; // what gq formats to, as Vim does when textwidth is 0
// Markdown's markers, as Vim's comments and formatlistpat options for Markdown have them. A list item's marker
// starts its first line only. A quote's marker starts every line. LEADER is either, which J drops.
const ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const QUOTE = /^[ \t]*>(?:[ \t]*>)*[ \t]*/;
const LEADER = /^[ \t]*(?:[-*+][ \t]+|>(?:[ \t]*>)*[ \t]*)/;
const UNDO_LEVELS = 1000;
const MORE = Symbol("more keys");
const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const SPECIAL = /^<(?:Esc|CR|BS|Del|Tab|Up|Down|Left|Right|Home|End|PageUp|PageDown|C-Home|C-End|C-.)>$/;
const NAMED: Record<string, string> = { "<lt>": "<", "<Space>": " ", "<Bar>": "|", "<Bslash>": "\\" };

/** Split Vim key notation into keys: "ciw<Esc>" is c, i, w, <Esc>. Other text in angle brackets stays literal. */
export function keys(notation: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < notation.length;) {
    const name = /^<[^<>\s]+>/.exec(notation.slice(i))?.[0];
    if (name && (SPECIAL.test(name) || NAMED[name])) {
      out.push(NAMED[name] ?? name);
      i += name.length;
    } else {
      const ch = String.fromCodePoint(notation.codePointAt(i)!);
      out.push(ch);
      i += ch.length;
    }
  }
  return out;
}

/** Two counts multiplied, as in 2d3w. A missing count is 0. */
const times = (m: number, n: number) => (m && n ? m * n : m || n);

/** Whether a key is a named key such as <Esc>, rather than a character to type. */
const special = (key: string) => key.length > 2 && key.startsWith("<") && key.endsWith(">");

const isBlank = (ch: string | undefined) => ch === " " || ch === "\t";
/** Vim's character classes: 0 for blanks and line ends, 1 for punctuation, 2 for word characters. */
const cls = (ch: string | undefined, big: boolean) =>
  !ch || isBlank(ch) ? 0 : big || !/[\p{L}\p{N}\p{M}_]/u.test(ch) ? 1 : 2;
/** Columns count UTF-16 units, so characters outside the BMP take two. */
const after = (line: string, col: number) => col + ((line.codePointAt(col) ?? 0) > 0xffff ? 2 : 1);
const before = (line: string, col: number) => {
  const unit = line.charCodeAt(col - 1);
  return col - (col > 1 && unit >= 0xdc00 && unit <= 0xdfff ? 2 : 1);
};
const charAt = (line: string, col: number) => (col < line.length ? line.slice(col, after(line, col)) : undefined);
const lastCol = (line: string) => (line.length ? before(line, line.length) : 0);
const indentOf = (line: string) => /^[ \t]*/.exec(line)![0].length;
const same = (p: Pos, q: Pos) => p.row === q.row && p.col === q.col;
const less = (p: Pos, q: Pos) => p.row < q.row || (p.row === q.row && p.col < q.col);
const order = (p: Pos, q: Pos): [Pos, Pos] => (less(q, p) ? [q, p] : [p, q]);
/**
 * Switch case with ~, lower it with u, raise it with U, or rotate letters 13 places with ?, one character at a
 * time. Characters whose case changes their length, as ß does, stay as they are.
 */
const recase = (text: string, how: string) => [...text].map((ch) => {
  if (how === "?") {
    const base = ch >= "a" && ch <= "z" ? 97 : ch >= "A" && ch <= "Z" ? 65 : 0;
    return base ? String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base) : ch;
  }
  const to = how === "u" || (how === "~" && ch === ch.toUpperCase()) ? ch.toLowerCase() : ch.toUpperCase();
  return [...to].length === 1 ? to : ch;
}).join("");

/**
 * The first line to show so `row` stays in view with context lines around it, as Vim's update_topline() does:
 * scroll as little as possible, unless the row is far away, then put it in the middle.
 */
export function fit(top: number, row: number, height: number, total: number, scrolloff = SCROLLOFF): number {
  const so = Math.min(scrolloff, Math.floor((height - 1) / 2));
  const middle = () => Math.max(0, Math.min(row - Math.floor((height - 1) / 2), total - height));
  if (top > 0 && row < top + so) {
    return top + so - row >= Math.max(2, Math.floor(height / 2) - 1) ? middle() : Math.max(0, row - so);
  }
  const need = Math.min(row + so, total - 1); // the last line that has to be in view
  if (need > top + height - 1) return row - (top + height - so) + 1 > height + 1 ? middle() : need - height + 1;
  return top;
}

export class Vim {
  lines: string[];
  row = 0;
  col = 0;
  mode: Mode = "normal";
  /** The other end of a Visual selection. */
  anchor: Pos = { row: 0, col: 0 };
  /** The first line in view. The screen sets the view's height before each key. */
  top = 0;
  height = 20;
  cmdline?: Cmdline;
  /** Shown in the status line until the next key. */
  message = "";
  error = false;
  /** Whether matches of the last search are highlighted, as with Neovim's hlsearch. */
  hlsearch = false;
  /** Keys of an unfinished command, shown like Vim's showcmd. */
  pending: string[] = [];
  recording?: { register: string; keys: Input[] };

  private want = 0; // the column j and k aim for, Infinity after $
  private marks = new Map<string, Pos>();
  private past: Undo[] = [];
  private future: Undo[] = [];
  private before?: Undo; // the text before the change in progress
  private insert?: Insert;
  private replay?: Change; // keys of the change in progress, for .
  private failed = false;
  private register?: string;
  private command?: Command;
  private visualKeys?: { mode: Mode; anchor: Pos; cursor: Pos; want: number };
  private depth = 0; // nested macros and repeats
  private jumps: Pos[] = [];
  private jumpAt = 0;
  private scrollBy = 0; // lines for Ctrl-D and Ctrl-U, set by a count as Vim's scroll option is
  private recorded?: string; // the last register recorded into, for Q
  private executed?: string; // the last register run, for @@
  /** The match to show while typing a search, as with incsearch. */
  preview?: { a: Pos; b: Pos };

  constructor(text: string, public session = newSession()) {
    this.lines = text.split(/\r?\n/);
  }

  text(): string {
    return this.lines.join("\n");
  }

  /** Handle one key or paste. Returns a command for the screen, such as a write for :w. */
  press(input: Input): Command | undefined {
    if (!this.depth) {
      this.command = undefined;
      this.message = "";
      this.error = false;
      this.failed = false;
      this.recording?.keys.push(input);
      this.top = fit(this.top, this.row, this.height, this.lines.length);
    }
    if (typeof input !== "string") this.paste(input.paste);
    else if (this.cmdline) this.cmdlineKey(input);
    else if (this.mode === "insert" || this.mode === "replace") this.insertKey(input);
    else this.normalKey(input);
    const row = this.preview ? this.preview.a.row : this.row;
    this.top = fit(this.top, row, this.height, this.lines.length);
    return this.command;
  }

  /** Press keys written in Vim notation, such as "ciwnew<Esc>". Returns the last command for the screen. */
  type(notation: string): Command | undefined {
    let command: Command | undefined;
    for (const key of keys(notation)) command = this.press(key) ?? command;
    return command;
  }

  /** Leave any mode and drop an unfinished command. */
  private escape() {
    if (this.cmdline) this.closeCmdline(false);
    if (this.insert) this.leaveInsert(false);
    if (this.visual()) this.exitVisual();
    this.pending = [];
  }

  /** Replace the whole text, as one change that u undoes. */
  load(text: string) {
    this.escape();
    this.begin();
    this.lines = text.split(/\r?\n/);
    this.moveTo({ row: Math.min(this.row, this.lines.length - 1), col: this.col });
    this.commit();
  }

  visual() {
    return this.mode === "visual" || this.mode === "vline" || this.mode === "vblock";
  }

  /** The columns of `row` inside the Visual selection, end exclusive, or null. */
  selection(row: number): [number, number] | null {
    if (!this.visual()) return null;
    const [a, b] = order(this.anchor, this.cursor());
    if (row < a.row || row > b.row) return null;
    const line = this.lines[row];
    if (this.mode === "vline") return [0, line.length + 1];
    if (this.mode === "vblock") {
      const [l, r] = this.blockCols();
      return [Math.min(l, line.length), r === Infinity ? line.length + 1 : Math.min(r, line.length)];
    }
    return [row === a.row ? a.col : 0, row === b.row ? Math.min(after(line, b.col), line.length + 1) : line.length + 1];
  }

  /** Columns of search matches in `row`, end exclusive, while matches are highlighted or a search is typed. */
  matches(row: number): [number, number][] {
    const typed = this.cmdline && this.cmdline.prompt !== ":" ? this.cmdline.text : undefined;
    const pattern = typed || (this.hlsearch ? this.session.search?.pattern : undefined);
    const re = pattern ? this.regex(pattern, "g") : undefined;
    if (!re) return [];
    return [...this.lines[row].matchAll(re)].filter((m) => m[0]).map((m) => [m.index, m.index + m[0].length]);
  }

  cursor(): Pos {
    return { row: this.row, col: this.col };
  }

  /** Put the cursor at `p`, as if it moved there. */
  setCursor(p: Pos) {
    this.moveTo(p);
  }

  // ---------- Editing primitives ----------

  /** Replace the text from `a` up to `b` with `text`, returning the position after the new text. */
  private splice(a: Pos, b: Pos, text: string): Pos {
    if (this.before && !this.before.pos) this.before.pos = this.cursor();
    const parts = text.split("\n");
    const end = parts.length - 1;
    const tail = this.lines[b.row].slice(b.col);
    parts[0] = this.lines[a.row].slice(0, a.col) + parts[0];
    parts[end] += tail;
    this.lines = [...this.lines.slice(0, a.row), ...parts, ...this.lines.slice(b.row + 1)];
    // Marks below the change move with their lines. Marks on removed lines move up to the change.
    const delta = end - (b.row - a.row);
    for (const [name, m] of this.marks) {
      if (m.row > b.row) this.marks.set(name, { row: m.row + delta, col: m.col });
      else if (m.row > a.row + end) this.marks.set(name, { row: a.row + end, col: m.col });
    }
    return { row: a.row + end, col: parts[end].length - tail.length };
  }

  private between(a: Pos, b: Pos): string {
    if (a.row === b.row) return this.lines[a.row].slice(a.col, b.col);
    return [this.lines[a.row].slice(a.col), ...this.lines.slice(a.row + 1, b.row), this.lines[b.row].slice(0, b.col)]
      .join("\n");
  }

  private end(row: number): Pos {
    return { row, col: this.lines[row].length };
  }

  /** Delete whole lines. As in Vim, marks on them go too, except the marks Vim keeps for changes and jumps. */
  private deleteLines(first: number, last: number) {
    for (const [name, m] of this.marks) {
      if (m.row >= first && m.row <= last && !"'.^<>[]".includes(name)) this.marks.delete(name);
    }
    if (last < this.lines.length - 1) this.splice({ row: first, col: 0 }, { row: last + 1, col: 0 }, "");
    else if (first > 0) this.splice(this.end(first - 1), this.end(last), "");
    else this.splice({ row: 0, col: 0 }, this.end(last), "");
  }

  /** Insert whole lines before `row`, which can be one past the last line. */
  private insertLines(row: number, lines: string[]) {
    if (row < this.lines.length) this.splice({ row, col: 0 }, { row, col: 0 }, lines.join("\n") + "\n");
    else this.splice(this.end(row - 1), this.end(row - 1), "\n" + lines.join("\n"));
  }

  private setLine(row: number, text: string) {
    if (text !== this.lines[row]) this.splice({ row, col: 0 }, this.end(row), text);
  }

  // ---------- Cursor ----------

  /** The last column the cursor can be on. Insert and Visual mode can sit past the last character. */
  private maxCol(row = this.row) {
    const line = this.lines[row];
    return this.mode === "insert" || this.mode === "replace" || this.visual() ? line.length : lastCol(line);
  }

  private moveTo(p: Pos, keepWant = false) {
    this.row = Math.max(0, Math.min(this.lines.length - 1, p.row));
    this.col = Math.max(0, Math.min(this.maxCol(), p.col));
    if (!keepWant) this.want = this.col;
  }

  /** The column `want` reaches on `row`. */
  private colFor(row: number, want = this.want) {
    return Math.min(want, this.maxCol(row));
  }

  private firstNonBlank(row: number): Pos {
    return { row, col: Math.min(indentOf(this.lines[row]), this.maxCol(row)) };
  }

  /** A command failed, as when Vim beeps. Failing stops a macro. Returns null for motions to return. */
  private fail(message = ""): null {
    this.failed = true;
    if (message) {
      this.message = message;
      this.error = true;
    }
    return null;
  }

  private say(message: string) {
    this.message = message;
    this.error = false;
  }

  // ---------- Undo ----------

  private begin() {
    this.before ??= { lines: this.lines };
  }

  /** Close the change in progress. A macro or repeat is one change, so only the outermost call commits. */
  private commit() {
    if (this.depth) return;
    if (this.before && this.before.lines !== this.lines) {
      this.past.push({ lines: this.before.lines, pos: this.before.pos ?? this.cursor() });
      if (this.past.length > UNDO_LEVELS) this.past.shift();
      this.future = [];
      this.marks.set(".", this.cursor());
    }
    this.before = undefined;
  }

  private undo(count: number, redo = false) {
    this.before = undefined; // undoing is not a change to undo later
    const [from, to] = redo ? [this.future, this.past] : [this.past, this.future];
    for (let n = 0; n < count; n++) {
      const entry = from.pop();
      if (!entry) return this.fail(redo ? "Already at newest change" : "Already at oldest change");
      to.push({ lines: this.lines, pos: entry.pos });
      // As in Vim's u_undoredo(): the cursor goes back to where the change started when that is in the changed
      // lines or just above them, as after o, and otherwise to the first changed line.
      const [now, then] = [this.lines, entry.lines];
      const shorter = Math.min(now.length, then.length);
      let first = 0;
      while (first < shorter && now[first] === then[first]) first++;
      let kept = 0; // unchanged lines at the end
      while (kept < shorter - first && now[now.length - 1 - kept] === then[then.length - 1 - kept]) kept++;
      this.lines = then;
      const pos = entry.pos!;
      // A change can leave the text as it was, as gu on lowercase text does.
      if (first === shorter && now.length === then.length) {
        this.moveTo(pos);
        continue;
      }
      let row = pos.row >= first - 1 && pos.row <= then.length - kept ? pos.row : first;
      if (pos.row + 1 === row && row > 0) row--;
      row = Math.min(row, this.lines.length - 1);
      if (row === pos.row) this.moveTo(pos);
      else this.moveTo({ row, col: this.colFor(row) }, true);
    }
  }

  // ---------- Registers and marks ----------

  /** Store yanked or deleted text the way Vim does: 0 for yanks, 1 to 9 for deleted lines, - for smaller deletes. */
  private store(text: string, kind: Kind, op: "y" | "d") {
    const name = this.register;
    if (name === "_") return;
    const registers = this.session.registers;
    let reg: Register = { text, kind };
    const named = name !== undefined && name !== '"';
    if (named) {
      const old = /[A-Z]/.test(name) ? registers.get(name.toLowerCase()) : undefined;
      if (old) {
        const lines = old.kind === "line" || kind === "line";
        reg = { text: old.text + (lines ? "\n" : "") + text, kind: lines ? "line" : old.kind };
      }
      registers.set(name.toLowerCase(), reg);
    }
    if (op === "y") {
      if (!named) registers.set("0", reg);
    } else if (kind === "line" || text.includes("\n")) {
      for (let n = 9; n > 1; n--) {
        const prev = registers.get(String(n - 1));
        if (prev) registers.set(String(n), prev);
      }
      registers.set("1", reg);
    } else if (!named) registers.set("-", reg);
    registers.set('"', reg);
  }

  private read(name = '"'): Register | undefined {
    if (name === ".") return { text: this.session.inserted, kind: "char" };
    if (name === "/") return this.session.search && { text: this.session.search.pattern, kind: "char" };
    if (name === ":") return { text: this.session.history[":"].at(-1) ?? "", kind: "char" };
    return this.session.registers.get(name.toLowerCase());
  }

  /** Marks a-z and A-Z, and Vim's own: ' or ` before the last jump, [ and ] around the last yank, < and > around
   * the last Visual selection, . at the last change, and ^ where Insert mode ended. */
  private mark(name: string): Pos | undefined {
    return /^[a-zA-Z[\]<>.^'`]$/.test(name) ? this.marks.get(name === "`" ? "'" : name) : undefined;
  }

  /** Remember where a jump started, for `` and '' and Ctrl-O. */
  private jumped(from: Pos) {
    this.marks.set("'", from);
    this.addJump(from);
    this.jumpAt = this.jumps.length;
  }

  // ---------- Normal and Visual mode ----------

  private normalKey(key: string) {
    if (key === "<Esc>" || key === "<C-c>") {
      const busy = this.pending.length > 0;
      this.pending = [];
      if (this.visual()) this.exitVisual();
      else if (!busy && key === "<C-c>" && !this.depth) this.say("Type :q and press Enter to close the editor");
      return;
    }
    this.pending.push(key);
    let parsed: Parsed | null;
    try {
      parsed = this.parse(this.pending);
    } catch (exc) {
      if (exc === MORE) return;
      throw exc;
    }
    this.pending = [];
    if (!parsed) return this.fail();
    if (parsed.change) this.replay = { count: parsed.count, keys: parsed.keys };
    this.begin();
    this.register = parsed.register;
    try {
      parsed.run();
    } finally {
      this.register = undefined;
    }
    this.finish();
  }

  /** After a command, record a finished change for . and close its undo step. An insert finishes on Esc. */
  private finish() {
    if (this.mode === "insert" || this.mode === "replace" || this.cmdline) return;
    if (this.replay && !this.failed) this.session.change = this.replay;
    this.replay = undefined;
    this.commit();
  }

  /** Replay keys, as a macro or . does. A failing command stops the rest, as in Vim. */
  private run(inputs: Input[]) {
    if (this.depth >= 100) return this.fail("E169: Command too recursive");
    this.depth++;
    try {
      for (const input of inputs) {
        this.press(input);
        if (this.failed) break;
      }
    } finally {
      this.depth--;
    }
  }

  /** Parse ["x] [count] command, where an operator takes its own [count] and a motion or text object. */
  private parse(pending: string[]): Parsed | null {
    let i = 0;
    const kept: string[] = []; // the keys without counts, which . replays with its own count
    const take = (): string => {
      if (i === pending.length) throw MORE;
      kept.push(pending[i]);
      return pending[i++];
    };
    const counted = (): [number, string] => {
      let n = 0;
      let k = take();
      while (/^[1-9]$/.test(k) || (n > 0 && k === "0")) {
        kept.pop();
        n = Math.min(n * 10 + Number(k), 99_999);
        k = take();
      }
      return [n, k];
    };
    let [count, key] = counted();
    let register: string | undefined;
    if (key === '"') {
      register = take();
      if (!/^[a-zA-Z0-9"\-_.:/]$/.test(register)) return null;
      const [n, next] = counted();
      count = times(count, n);
      key = next;
    }
    if (/^[gzZ[\]]$/.test(key) || key === "<C-w>") key += take();
    const parsed = (run: () => void, flags: { change?: boolean; count?: number } = {}): Parsed =>
      ({ run, count, keys: kept, register, ...flags });
    const n = count || 1;

    if (this.visual()) return this.parseVisual(key, take, count, parsed);

    // Operators take a motion. ! and zf take one too, so their keys don't run as commands, but aren't supported.
    if (/^(?:[dcy<>=!]|g[~uU?qwc@]|zf)$/.test(key)) {
      const [n2, second] = counted();
      const total = times(count, n2);
      const k2 = second === "g" ? second + take() : second;
      const change = key !== "y";
      if (k2 === key || (key.length === 2 && k2 === key[1])) {
        return parsed(() => this.lineOp(key, total || 1), { change, count: total });
      }
      if (k2 === "s" && "dcy".includes(key)) return this.parseSurround(key, take, counted, total, parsed);
      if (k2 === "i" || k2 === "a") {
        const object = k2 + take();
        return parsed(() => {
          const range = this.object(object, total || 1);
          if (!range) return this.fail();
          this.operate(key, range);
        }, { change, count: total });
      }
      if (k2 === "/" || k2 === "?") {
        return parsed(() => this.openSearch(k2, (target) => this.applyMotion(key, target), total || 1),
          { change, count: total });
      }
      const motion = this.motion(k2, take, key);
      if (!motion) return null;
      return parsed(() => {
        const target = motion(total);
        if (!target) return this.fail();
        this.applyMotion(key, target);
      }, { change, count: total });
    }

    switch (key) {
      case "i": case "a": case "I": case "A": case "o": case "O": case "gi": case "gI":
        return parsed(() => this.startInsert(key, n), { change: true });
      case "v": case "V": case "<C-v>":
        return parsed(() => this.startVisual(VISUAL[key]));
      case "gv":
        return parsed(() => this.reselect());
      case "x": case "<Del>":
        return parsed(() => this.aliasOp("d", "l", n), { change: true });
      case "X":
        return parsed(() => this.aliasOp("d", "h", n), { change: true });
      case "s":
        return parsed(() => this.aliasOp("c", "l", n), { change: true });
      case "S":
        return parsed(() => this.lineOp("c", n), { change: true });
      case "D":
        return parsed(() => this.aliasOp("d", "$", n), { change: true });
      case "C":
        return parsed(() => this.aliasOp("c", "$", n), { change: true });
      case "Y":
        return parsed(() => this.aliasOp("y", "$", n));
      case "r": {
        const ch = take();
        return parsed(() => this.replaceChars(ch, n), { change: true });
      }
      case "R":
        return parsed(() => this.startInsert("R", n), { change: true });
      case "~":
        return parsed(() => this.tilde(n), { change: true });
      case "J": case "gJ":
        return parsed(() => this.join(this.row, Math.max(2, n), key === "J"), { change: true });
      case "p": case "P": case "gp": case "gP":
        return parsed(() => this.put(key, n), { change: true });
      case "u": case "<C-r>":
        return parsed(() => this.undo(n, key === "<C-r>"));
      case ".":
        return parsed(() => this.repeat(count));
      case "q": {
        if (this.recording) return parsed(() => this.stopRecording());
        const name = take();
        if (!/^[a-zA-Z0-9"]$/.test(name)) return null;
        return parsed(() => { this.recording = { register: name, keys: [] }; });
      }
      case "@": {
        const name = take();
        return parsed(() => this.macro(name, n));
      }
      case "Q":
        return parsed(() => this.macro(this.recorded ?? "", n));
      case "m": {
        const name = take();
        if (!/^[a-zA-Z'`[\]<>]$/.test(name)) return null;
        return parsed(() => this.marks.set(name === "`" ? "'" : name, this.cursor()));
      }
      case "<C-a>": case "<C-x>":
        return parsed(() => this.increment(key === "<C-a>" ? n : -n), { change: true });
      case "<C-e>": case "<C-y>":
        return parsed(() => this.scrollLines(key === "<C-e>" ? n : -n));
      case "<C-d>": case "<C-u>":
        return parsed(() => this.scrollHalf(key === "<C-d>" ? 1 : -1, count));
      case "<C-f>": case "<C-b>": case "<PageDown>": case "<PageUp>":
        return parsed(() => this.scrollPage(key === "<C-f>" || key === "<PageDown>" ? n : -n));
      case "zt": case "z<CR>": case "zz": case "z.": case "zb": case "z-":
        return parsed(() => this.scrollCursor(key, count));
      case "ZZ":
        return parsed(() => { this.command = { write: "changed", quit: true, force: false }; });
      case "ZQ":
        return parsed(() => { this.command = { write: false, quit: true, force: true }; });
      case ":":
        return parsed(() => this.openCmdline(":", count ? (count === 1 ? "." : `.,.+${count - 1}`) : ""));
      case "/": case "?":
        return parsed(() => this.openSearch(key, (target) => this.moveMotion(target), n));
      case "&":
        return parsed(() => this.ex("s"));
      case "<C-l>":
        return parsed(() => { this.hlsearch = false; });
      case "<C-o>":
        return parsed(() => this.jump(-n));
      case "<Tab>": case "<C-i>":
        return parsed(() => this.jump(n));
    }
    const motion = this.motion(key, take, "");
    if (!motion) return null;
    return parsed(() => {
      const target = motion(count);
      if (!target) return this.fail();
      this.moveMotion(target);
    });
  }

  // ---------- Motions ----------

  /** The motion for `key`. It may take more keys, such as the character after f. `op` is the pending operator. */
  private motion(key: string, take: () => string, op: string): Motion | undefined {
    const { row, col } = this;
    const line = this.lines[row];
    const last = this.lines.length - 1;
    const here = (c: number, kind: Target["kind"] = "excl"): Target => ({ pos: { row, col: c }, kind });
    const toLine = (r: number, jump = false): Target =>
      ({ pos: { row: r, col: this.colFor(r) }, kind: "line", keepWant: true, jump });
    switch (key) {
      case "h": case "<Left>":
        return (n) => (col === 0 ? (op ? here(0) : null) : here(this.step(line, col, -(n || 1), 0)));
      case "<BS>": case "<C-h>":
        return (n) => {
          const p = this.cursor();
          for (let k = n || 1; k > 0; k--) {
            if (p.col > 0) p.col = before(this.lines[p.row], p.col);
            else if (p.row > 0) p.col = this.maxCol(--p.row);
            else if (k === (n || 1)) return null;
          }
          return { pos: p, kind: "excl" };
        };
      case "l": case "<Right>":
        return (n) => {
          const max = op ? line.length : this.maxCol();
          if (col >= max) return op ? here(col) : null;
          return here(this.step(line, col, n || 1, max));
        };
      case " ":
        return (n) => {
          const p = this.cursor();
          for (let k = n || 1; k > 0; k--) {
            if (p.col < this.maxCol(p.row)) p.col = after(this.lines[p.row], p.col);
            else if (p.row < last) {
              p.row++;
              p.col = 0;
            } else if (k === (n || 1)) return null;
          }
          return { pos: p, kind: "excl" };
        };
      case "j": case "<Down>": case "<C-j>": case "<C-n>": case "\n": case "gj": case "g<Down>":
        return (n) => (row === last ? null : toLine(Math.min(last, row + (n || 1))));
      case "k": case "<Up>": case "<C-p>": case "gk": case "g<Up>":
        return (n) => (row === 0 ? null : toLine(Math.max(0, row - (n || 1))));
      case "+": case "<CR>": case "<C-m>":
        return (n) => (row === last ? null : { pos: this.firstNonBlank(Math.min(last, row + (n || 1))), kind: "line" });
      case "-":
        return (n) => (row === 0 ? null : { pos: this.firstNonBlank(Math.max(0, row - (n || 1))), kind: "line" });
      case "_":
        return (n) => ((n || 1) > 1 && row === last ? null
          : { pos: this.firstNonBlank(Math.min(last, row + (n || 1) - 1)), kind: "line" });
      case "0": case "<Home>": case "g0": case "g<Home>":
        return () => here(0);
      case "^": case "g^":
        return () => here(indentOf(line));
      case "$": case "<End>": case "g$": case "g<End>":
        return (n) => {
          const r = row + (n || 1) - 1;
          if (r > last) return null;
          return { pos: { row: r, col: this.visual() ? this.lines[r].length : lastCol(this.lines[r]) }, kind: "incl",
            want: Infinity };
        };
      case "g_":
        return (n) => {
          const r = row + (n || 1) - 1;
          if (r > last) return null;
          const trimmed = this.lines[r].replace(/[ \t]+$/, "");
          return { pos: { row: r, col: lastCol(trimmed) }, kind: "incl" };
        };
      case "|":
        return (n) => here(Math.min((n || 1) - 1, this.maxCol()));
      case "w": case "W":
        return (n) => {
          const big = key === "W";
          const p = this.cursor();
          // cw on a word changes to its end, like ce, and stays put on a word's last character.
          if (op === "c" && line.length && !isBlank(charAt(line, col))) {
            this.endWord(p, n || 1, big, true);
            return { pos: p, kind: "incl" };
          }
          const fail = !this.forwardWord(p, n || 1, big, !!op) && !op;
          // Don't leave the cursor on the end of a line, unless it never moved.
          if (less(this.cursor(), p) && p.col > 0 && p.col >= this.lines[p.row].length && !this.visual()) {
            p.col = before(this.lines[p.row], p.col);
            return { pos: p, kind: "incl", fail };
          }
          return { pos: p, kind: "excl", fail };
        };
      case "b": case "B":
        return (n) => {
          const p = this.cursor();
          return this.backWord(p, n || 1, key === "B") ? { pos: p, kind: "excl" } : null;
        };
      case "e": case "E":
        return (n) => {
          const p = this.cursor();
          const fail = !this.endWord(p, n || 1, key === "E", false) && !op;
          const end = this.lines[p.row].length;
          if (p.col > 0 && p.col >= end && !this.visual()) p.col = before(this.lines[p.row], p.col);
          return { pos: p, kind: "incl", fail };
        };
      case "ge": case "gE":
        return (n) => {
          const p = this.cursor();
          return this.backEnd(p, n || 1, key === "gE") ? { pos: p, kind: "incl" } : null;
        };
      case "gg": case "<C-Home>":
        return (n) => toLine(Math.min(last, (n || 1) - 1), true);
      case "G": case "<C-End>":
        return (n) => toLine(n ? Math.min(last, n - 1) : last, true);
      case "H": case "M": case "L":
        return (n) => toLine(this.screenLine(key, n || 1, !op), true);
      case "{": case "}":
        return (n) => this.paragraph(key === "}" ? 1 : -1, n || 1);
      case "%":
        return (n) => {
          if (n) return n > 100 ? null : toLine(Math.floor((n * this.lines.length + 99) / 100) - 1, true);
          const p = this.matchPair(this.cursor());
          return p && { pos: p, kind: "incl", jump: true };
        };
      case "f": case "F": case "t": case "T": {
        const ch = this.literal(take());
        return (n) => {
          if (ch === undefined) return null;
          this.session.find = { key, char: ch };
          return this.find(key, ch, n || 1, false);
        };
      }
      case ";": case ",":
        return (n) => {
          const prev = this.session.find;
          if (!prev) return null;
          const reverse: Record<string, string> = { f: "F", F: "f", t: "T", T: "t" };
          return this.find(key === ";" ? prev.key : reverse[prev.key], prev.char, n || 1, true);
        };
      case "n": case "N":
        return (n) => this.searchNext(key === "N", n || 1);
      case "*": case "#": case "g*": case "g#":
        return (n) => this.searchWord(key, n || 1);
      case "`": case "'": {
        const name = take();
        return () => {
          const m = this.mark(name);
          if (!m) return this.fail("E20: Mark not set");
          const r = Math.min(m.row, last);
          return key === "'" ? { pos: this.firstNonBlank(r), kind: "line", jump: true }
            : { pos: { row: r, col: Math.min(m.col, this.lines[r].length) }, kind: "excl", jump: true };
        };
      }
    }
    return undefined;
  }

  /** The character a key stands for after f, t, or r, if any. */
  private literal(key: string): string | undefined {
    if (key === "<Tab>") return "\t";
    return special(key) ? undefined : key;
  }

  /** Move `n` characters from `col`, forward up to `limit` or back down to it. */
  private step(line: string, col: number, n: number, limit: number) {
    for (; n > 0 && col < limit; n--) col = after(line, col);
    for (; n < 0 && col > limit; n++) col = before(line, col);
    return col;
  }

  private moveMotion(t: Target) {
    const from = this.cursor();
    this.moveTo(t.pos, t.keepWant);
    if (t.want !== undefined) this.want = t.want;
    if (t.jump) this.jumped(from);
    if (t.fail) this.fail();
  }

  // Word motions follow Vim's fwd_word(), bck_word(), end_word(), and bckend_word(), which step through
  // positions where the column after a line's last character stands for its end.

  /** Step forward: 0 within a line, 2 onto the end of the line, 1 onto the next line, -1 at the end of the text. */
  private inc(p: Pos): number {
    const line = this.lines[p.row];
    if (p.col < line.length) {
      p.col = after(line, p.col);
      return p.col < line.length ? 0 : 2;
    }
    if (p.row < this.lines.length - 1) {
      p.row++;
      p.col = 0;
      return 1;
    }
    return -1;
  }

  /** Step back: 0 within a line, 1 onto the end of the previous line, -1 at the start of the text. */
  private dec(p: Pos): number {
    if (p.col > 0) {
      p.col = before(this.lines[p.row], Math.min(p.col, this.lines[p.row].length));
      return 0;
    }
    if (p.row > 0) {
      p.row--;
      p.col = this.lines[p.row].length;
      return 1;
    }
    return -1;
  }

  private clsAt(p: Pos, big: boolean) {
    return cls(charAt(this.lines[p.row], p.col), big);
  }

  private emptyAt(p: Pos) {
    return p.col === 0 && this.lines[p.row] === "";
  }

  /** Skip characters of class `c`. True when the text ran out. */
  private skip(p: Pos, c: number, big: boolean, dir: number) {
    while (this.clsAt(p, big) === c) if ((dir > 0 ? this.inc(p) : this.dec(p)) === -1) return true;
    return false;
  }

  /** w and W. With `eol`, as under an operator, the last word stops at the end of its line. */
  private forwardWord(p: Pos, count: number, big: boolean, eol: boolean) {
    while (--count >= 0) {
      const start = this.clsAt(p, big);
      const lastLine = p.row === this.lines.length - 1;
      let i = this.inc(p);
      if (i === -1 || (i >= 1 && lastLine)) return false;
      if (i >= 1 && eol && count === 0) return true;
      if (start !== 0) {
        while (this.clsAt(p, big) === start) {
          i = this.inc(p);
          if (i === -1 || (i >= 1 && eol && count === 0)) return true;
        }
      }
      while (this.clsAt(p, big) === 0) {
        if (this.emptyAt(p)) break;
        i = this.inc(p);
        if (i === -1 || (i >= 1 && eol && count === 0)) return true;
      }
    }
    return true;
  }

  /** b and B, which stop at empty lines. */
  private backWord(p: Pos, count: number, big: boolean) {
    while (--count >= 0) {
      if (this.dec(p) === -1) return false;
      let empty = false;
      while (this.clsAt(p, big) === 0) {
        if (this.emptyAt(p)) {
          empty = true;
          break;
        }
        if (this.dec(p) === -1) return true;
      }
      if (empty) continue;
      if (this.skip(p, this.clsAt(p, big), big, -1)) return true;
      this.inc(p);
    }
    return true;
  }

  /** e and E. With `stop`, for cw, a cursor already on the end of a word stays there. With `empty`, for text
   * objects, stop at empty lines. */
  private endWord(p: Pos, count: number, big: boolean, stop: boolean, empty = false) {
    while (--count >= 0) {
      const start = this.clsAt(p, big);
      if (this.inc(p) === -1) return false;
      let finished = false;
      if (this.clsAt(p, big) === start && start !== 0) {
        if (this.skip(p, start, big, 1)) return false;
      } else if (!stop || start === 0) {
        while (this.clsAt(p, big) === 0) {
          if (empty && this.emptyAt(p)) {
            finished = true;
            break;
          }
          if (this.inc(p) === -1) return false;
        }
        if (!finished && this.skip(p, this.clsAt(p, big), big, 1)) return false;
      }
      if (!finished) this.dec(p);
      stop = false;
    }
    return true;
  }

  /** Step forward, skipping the end of a line that has characters. */
  private incl(p: Pos): number {
    const r = this.inc(p);
    return r >= 1 && p.col ? this.inc(p) : r;
  }

  /** Step back, skipping the end of a line that has characters. */
  private decl(p: Pos): number {
    const r = this.dec(p);
    return r === 1 && p.col ? this.dec(p) : r;
  }

  /** ge and gE. */
  private backEnd(p: Pos, count: number, big: boolean) {
    while (--count >= 0) {
      const start = this.clsAt(p, big);
      if (this.dec(p) === -1) return false;
      if (start !== 0 && this.skip(p, start, big, -1)) return true;
      while (this.clsAt(p, big) === 0) {
        if (this.emptyAt(p)) break;
        if (this.dec(p) === -1) return true;
      }
    }
    return true;
  }

  /** f, F, t, and T. Repeating t or T with ; or , skips a match right next to the cursor. */
  private find(key: string, ch: string, count: number, repeat: boolean): Target | null {
    const line = this.lines[this.row];
    const forward = key === "f" || key === "t";
    const till = key === "t" || key === "T";
    let c = this.col;
    let stop = !(repeat && till && count === 1);
    for (; count > 0; count--) {
      for (;;) {
        if (forward) {
          c = after(line, c);
          if (c >= line.length) return null;
        } else {
          if (c === 0) return null;
          c = before(line, c);
        }
        if (stop && charAt(line, c) === ch) break;
        stop = true;
      }
    }
    if (till) c = forward ? before(line, c) : after(line, c);
    return { pos: { row: this.row, col: c }, kind: forward ? "incl" : "excl" };
  }

  /** { and }, which stop at empty lines, as Vim's findpar() does. */
  private paragraph(dir: number, count: number): Target | null {
    let row = this.row;
    while (count--) {
      let skipped = false;
      for (let first = true; ; first = false) {
        if (this.lines[row] !== "") skipped = true;
        if (!first && skipped && this.lines[row] === "") break;
        row += dir;
        if (row < 0 || row >= this.lines.length) {
          if (count) return null;
          row -= dir;
          break;
        }
      }
    }
    // Past the last paragraph, } goes to the end of the text and includes the last character.
    if (dir > 0 && row === this.lines.length - 1 && this.lines[row]) {
      return { pos: { row, col: lastCol(this.lines[row]) }, kind: "incl", jump: true };
    }
    return { pos: { row, col: 0 }, kind: "excl", jump: true };
  }

  /** %: the bracket that matches the first bracket at or after `p` on its line. */
  private matchPair(p: Pos): Pos | null {
    const line = this.lines[p.row];
    let c = p.col;
    while (c < line.length && !"()[]{}".includes(line[c])) c++;
    if (c >= line.length) return null;
    const open = line[c];
    const forward = "([{".includes(open);
    const close = forward ? PAIRS[open] : Object.keys(PAIRS).find((k) => PAIRS[k] === open)!;
    const q = { row: p.row, col: c };
    for (let depth = 0; ;) {
      const ch = this.lines[q.row][q.col];
      if (ch === open) depth++;
      else if (ch === close && --depth === 0) return q;
      if ((forward ? this.inc(q) : this.dec(q)) === -1) return null;
    }
  }

  /** H, M, and L. Outside an operator, H and L keep context lines from the edge, as scrolloff does. */
  private screenLine(key: string, n: number, adjust: boolean): number {
    const total = this.lines.length;
    const top = fit(this.top, this.row, this.height, total);
    const visible = Math.min(this.height, total - top);
    const so = this.so();
    const bottom = top + visible - 1;
    if (key === "M") return top + Math.floor((visible + 1) / 2) - 1;
    if (key === "H") {
      const r = Math.min(bottom, top + n - 1);
      return adjust && top > 0 ? Math.max(r, Math.min(top + so, bottom)) : r;
    }
    const r = Math.max(top, bottom - (n - 1));
    return adjust && bottom < total - 1 ? Math.min(r, Math.max(bottom - so, top)) : r;
  }

  // ---------- Text objects ----------

  /** The text object `name`, such as iw, a", or i(. */
  private object(name: string, count: number): Range | null {
    const include = name[0] === "a";
    switch (name[1]) {
      case "w": case "W":
        return this.wordObject(include, name[1] === "W", count, this.cursor());
      case "p":
        return this.paragraphObject(include, count);
      case '"': case "'": case "`":
        return this.quoteObject(name[1], include, count);
      case "(": case ")": case "b":
        return this.blockObject("(", include, count);
      case "[": case "]":
        return this.blockObject("[", include, count);
      case "{": case "}": case "B":
        return this.blockObject("{", include, count);
      case "<": case ">":
        return this.blockObject("<", include, count);
    }
    return null;
  }

  /** iw, aw, iW, and aW, as Vim's current_word() selects them. With `extend`, add words after `p`. */
  private wordObject(include: boolean, big: boolean, count: number, p: Pos, extend = false): Range | null {
    const backInLine = (q: Pos) => {
      const c = this.clsAt(q, big);
      while (q.col > 0) {
        const prev = before(this.lines[q.row], q.col);
        if (cls(charAt(this.lines[q.row], prev), big) !== c) break;
        q.col = prev;
      }
    };
    let start = { ...p };
    let inclusive = true;
    let white = false;
    if (!extend) {
      backInLine(p);
      start = { ...p };
      if ((this.clsAt(p, big) === 0) === include) {
        if (!this.endWord(p, 1, big, true, true)) return null;
      } else {
        this.forwardWord(p, 1, big, true);
        if (p.col === 0) this.decl(p);
        else p.col = before(this.lines[p.row], p.col);
        white = include;
      }
      count--;
    }
    for (; count > 0; count--) {
      inclusive = true;
      if (this.incl(p) === -1) return null;
      if (include !== (this.clsAt(p, big) === 0)) {
        if (!this.forwardWord(p, 1, big, true) && count > 1) return null;
        if (p.col === 0) inclusive = false;
        else p.col = before(this.lines[p.row], p.col);
      } else if (!this.endWord(p, 1, big, true, true)) return null;
    }
    // aw with no white space after the word takes the white space before it instead, unless that is the indent.
    if (white && (this.clsAt(p, big) !== 0 || (p.col === 0 && !inclusive)) && start.col > 0) {
      const q = { row: start.row, col: before(this.lines[start.row], start.col) };
      backInLine(q);
      if (this.clsAt(q, big) === 0 && q.col > 0) start = q;
    }
    const line = this.lines[p.row];
    return { a: start, b: inclusive ? { row: p.row, col: Math.min(after(line, p.col), line.length) } : p, kind: "char",
      incl: inclusive };
  }

  /** ip and ap, as Vim's current_par() selects them. Lines with only blanks separate paragraphs here. */
  private paragraphObject(include: boolean, count: number): Range | null {
    const last = this.lines.length - 1;
    const white = (r: number) => /^[ \t]*$/.test(this.lines[r]);
    let start = this.row;
    const whiteInFront = white(start);
    while (start > 0 && (whiteInFront ? white(start - 1) : !white(start - 1))) start--;
    let end = start;
    while (end <= last && white(end)) end++;
    end--;
    let i = include || !whiteInFront ? count : count - 1;
    while (i--) {
      if (end === last) return null;
      const doWhite = !include && white(end + 1);
      if (include || !doWhite) {
        end++;
        while (end < last && !white(end + 1)) end++;
      }
      if (i === 0 && whiteInFront && include) break;
      if (include || doWhite) while (end < last && white(end + 1)) end++;
    }
    // With no blank lines after the paragraph, ap takes the blank lines before it.
    if (!whiteInFront && !white(end) && include) while (start > 0 && white(start - 1)) start--;
    return { a: { row: start, col: 0 }, b: { row: end, col: 0 }, kind: "line" };
  }

  /** Extend a Visual selection of several lines by paragraphs, as Vim does for Vipip. */
  private extendParagraph(include: boolean, count: number) {
    const white = (r: number) => /^[ \t]*$/.test(this.lines[r]);
    const dir = this.row < this.anchor.row ? -1 : 1;
    const edge = dir < 0 ? 0 : this.lines.length - 1;
    let row = this.row;
    for (let i = count; --i >= 0;) {
      if (row === edge) return this.fail();
      let prevWhite: boolean | undefined;
      for (let t = 0; t < 2; t++) {
        row += dir;
        const rowWhite = white(row);
        if (prevWhite === rowWhite) {
          row -= dir;
          break;
        }
        while (row !== edge && rowWhite === white(row + dir)) row += dir;
        if (!include || row === edge) break;
        prevWhite = rowWhite;
      }
      this.moveTo({ row, col: 0 });
    }
  }

  /** i" and a" on the cursor's line, as Vim's current_quote() finds them. A backslash escapes a quote. */
  private quoteObject(quote: string, include: boolean, count: number): Range | null {
    const line = this.lines[this.row];
    const next = (from: number, escape: boolean) => {
      for (let c = from; c < line.length; c++) {
        if (escape && line[c] === "\\") c++;
        else if (line[c] === quote) return c;
      }
      return -1;
    };
    const prev = (from: number) => {
      let c = from;
      while (c > 0) {
        c--;
        let n = 0;
        while (c - n > 0 && line[c - n - 1] === "\\") n++;
        if (n & 1) c -= n;
        else if (line[c] === quote) break;
      }
      return c;
    };
    const col = this.col;
    let start: number;
    let end: number;
    if (line[col] === quote) {
      // On a quote, count quotes from the start of the line to tell an opening quote from a closing one.
      for (start = 0; ; start = end + 1) {
        start = next(start, false);
        if (start < 0 || start > col) return null;
        end = next(start + 1, true);
        if (end < 0) return null;
        if (col <= end) break;
      }
    } else {
      start = prev(col);
      if (line[start] !== quote) {
        start = next(start, false);
        if (start < 0) return null;
      }
      end = next(start + 1, true);
      if (end < 0) return null;
    }
    if (include) {
      if (isBlank(line[end + 1])) while (isBlank(line[end + 1])) end++;
      else while (start > 0 && isBlank(line[start - 1])) start--;
    }
    const inner = !include && count < 2;
    return { a: { row: this.row, col: inner ? start + 1 : start }, b: { row: this.row, col: inner ? end : end + 1 },
      kind: "char" };
  }

  /** i( a( i{ and the rest, as Vim's current_block() finds them. A count selects an enclosing block. */
  private blockObject(open: string, include: boolean, count: number): Range | null {
    const close = PAIRS[open];
    const inIndent = (q: Pos) => indentOf(this.lines[q.row]) >= q.col + 1;
    let p = this.cursor();
    if (open === "{") while (inIndent(p) && this.inc(p) === 0);
    if (this.lines[p.row][p.col] === open) p.col++;
    let start: Pos | null = null;
    // Outside any block, use the next block after the cursor.
    const dir = this.unmatched(p, open, close, -1) ? -1 : 1;
    for (let n = 0; n < count; n++) {
      const found = this.unmatched(p, dir < 0 ? open : close, dir < 0 ? close : open, dir);
      if (!found) break;
      start = p = found;
    }
    const finish = start && this.unmatched(start, open, close, 1);
    if (!start || !finish) return null;
    const a = { ...start };
    const b = { ...finish };
    if (include) return { a, b: { row: b.row, col: b.col + 1 }, kind: "char", incl: true };
    // Leave out the brackets, and the indent before a closing bracket on its own line.
    this.incl(a);
    let sol = b.col === 0;
    this.decl(b);
    while (inIndent(b)) {
      sol = true;
      if (this.decl(b) !== 0) break;
    }
    if (sol) {
      this.incl(b);
      return { a, b, kind: "char" };
    }
    if (less(b, a)) return { a, b: a, kind: "char" };
    const line = this.lines[b.row];
    return { a, b: { row: b.row, col: Math.min(after(line, b.col), line.length) }, kind: "char", incl: true };
  }

  /** Search from `from` for an unpaired bracket: back for an `open` that no bracket in between closes, or forward
   * for such a `close`. With the arguments swapped, the same search finds the next block after `from`. */
  private unmatched(from: Pos, open: string, close: string, dir: number): Pos | null {
    const q = { ...from };
    const [nest, want] = dir > 0 ? [open, close] : [close, open];
    for (let depth = 0; ;) {
      if ((dir > 0 ? this.inc(q) : this.dec(q)) === -1) return null;
      const ch = this.lines[q.row][q.col];
      if (ch === nest) depth++;
      else if (ch === want && depth-- === 0) return q;
    }
  }

  // ---------- Operators ----------

  private applyMotion(op: string, t: Target) {
    this.operate(op, this.targetRange(t));
  }

  /** x, X, s, D, C, and Y: an operator with a fixed motion. */
  private aliasOp(op: string, key: string, count: number) {
    const target = this.motion(key, () => key, op)!(count);
    if (!target) return this.fail();
    this.applyMotion(op, target);
  }

  /** dd, cc, yy, >>, and the rest: an operator on `count` lines. */
  private lineOp(op: string, count: number) {
    if (count > 1 && this.row === this.lines.length - 1) return this.fail();
    const last = Math.min(this.row + count - 1, this.lines.length - 1);
    this.operate(op, { a: { row: this.row, col: 0 }, b: { row: last, col: 0 }, kind: "line", start: this.cursor() });
  }

  /** Apply an operator. Ranges from motions and text objects get Vim's adjustments first, Visual ones don't. */
  private operate(op: string, r: Range, visual = false) {
    if (!visual && r.kind === "char") r = this.adjust(r, op);
    // Undo puts the cursor back at the start of the text, where Vim moves it before an operator changes anything.
    if (this.before && !this.before.pos) this.before.pos = r.start ?? r.a;
    switch (op) {
      case "y": return this.yank(r);
      case "d": return this.remove(r);
      case "c": return this.change(r);
      case ">": case "<": return this.shift(r, op === ">" ? 1 : -1);
      case "gq": case "gw": return this.format(r.a.row, r.b.row, op === "gw");
      case "gc": return this.comment(r.a.row, r.b.row, r.start ?? r.a);
      case "=": return this.reindent(r.a.row, r.b.row);
      case "!": return this.fail("Filtering lines through a command isn't supported");
      case "zf": return this.fail("Folds aren't supported");
      case "g@": return this.fail("E774: 'operatorfunc' is empty");
      default: return this.recaseRange(r, op.at(-1)!);
    }
  }

  /** An exclusive range that ends in column 0 of a later line stops at the end of the line before, or covers whole
   * lines when it starts in the indent. That way d} keeps the blank line after a paragraph. */
  private adjust(r: Range, op: string): Range {
    let { a, b } = r;
    const lines = (): Range =>
      ({ a: { row: a.row, col: 0 }, b: { row: b.row, col: 0 }, kind: "line", start: r.start ?? a });
    if (!r.incl && b.col === 0 && b.row > a.row) {
      b = this.end(b.row - 1);
      if (indentOf(this.lines[a.row]) >= a.col) return lines();
    }
    // d over several lines from the indent to before only blanks deletes the lines.
    if (op === "d" && b.row > a.row && indentOf(this.lines[a.row]) >= a.col
      && /^[ \t]*$/.test(this.lines[b.row].slice(b.col))) return lines();
    return { a, b, kind: "char", start: r.start };
  }

  /** The rows of a line or block range with the columns each covers. Block columns are clipped to the line. */
  private rowSpans(r: Range): [number, number, number][] {
    const out: [number, number, number][] = [];
    for (let row = r.a.row; row <= r.b.row; row++) {
      const len = this.lines[row].length;
      out.push(r.kind === "line" ? [row, 0, len] : [row, Math.min(r.a.col, len), Math.min(r.b.col, len)]);
    }
    return out;
  }

  private rangeText(r: Range): string {
    if (r.kind === "char") return this.between(r.a, r.b);
    return this.rowSpans(r).map(([row, l, e]) => this.lines[row].slice(l, e)).join("\n");
  }

  /** Replace the text of a range with `edit(text)`, line by line for line and block ranges. */
  private editRange(r: Range, edit: (text: string) => string) {
    if (r.kind === "char") return void this.splice(r.a, r.b, edit(this.between(r.a, r.b)));
    for (const [row, l, e] of this.rowSpans(r)) {
      const line = this.lines[row];
      this.setLine(row, line.slice(0, l) + edit(line.slice(l, e)) + line.slice(e));
    }
  }

  private report(lines: number, what: string) {
    if (lines > 2) this.say(`${lines} ${what}`);
  }

  private yank(r: Range) {
    this.store(this.rangeText(r), r.kind, "y");
    this.marks.set("[", r.a);
    this.marks.set("]", r.b);
    // The cursor goes to the start of the text, where the motion put it. So yk keeps the column and yip doesn't.
    this.moveTo(r.start ?? r.a, r.kind === "line");
    const rows = r.b.row - r.a.row + 1;
    if (rows > 2) this.say(r.kind === "block" ? `block of ${rows} lines yanked` : `${rows} lines yanked`);
  }

  private remove(r: Range) {
    if (r.kind === "char" && same(r.a, r.b)) return this.moveTo(r.a);
    const rows = r.b.row - r.a.row + 1;
    this.store(this.rangeText(r), r.kind, "d");
    if (r.kind === "line") {
      this.deleteLines(r.a.row, r.b.row);
      const row = Math.min(r.a.row, this.lines.length - 1);
      this.moveTo({ row, col: this.colFor(row) }, true);
      this.report(rows, "fewer lines");
    } else if (r.kind === "block") {
      this.editRange(r, () => "");
      this.moveTo(r.a);
    } else {
      this.splice(r.a, r.b, "");
      this.moveTo(r.a);
      this.report(rows - 1, "fewer lines");
    }
  }

  private change(r: Range) {
    if (r.kind === "line") {
      // Changed lines keep the first line's indent, as autoindent does.
      const indent = /^[ \t]*/.exec(this.lines[r.a.row])![0];
      this.store(this.rangeText(r), "line", "d");
      this.splice({ row: r.a.row, col: 0 }, this.end(r.b.row), indent);
      this.row = r.a.row;
      return this.enterInsert("insert", 1, { col: indent.length, auto: indent.length > 0 });
    }
    if (r.kind === "block") {
      this.remove(r);
      return this.enterInsert("insert", 1, { col: r.a.col, block: { rows: [r.a.row, r.b.row], col: r.a.col } });
    }
    if (!same(r.a, r.b)) {
      this.store(this.rangeText(r), "char", "d");
      this.splice(r.a, r.b, "");
    }
    this.row = r.a.row;
    this.enterInsert("insert", 1, { col: r.a.col });
  }

  /** > and <, which leave empty lines alone. Indents become spaces. */
  private shift(r: Range, dir: number, times = 1) {
    for (let row = r.a.row; row <= r.b.row; row++) {
      const line = this.lines[row];
      if (!line) continue;
      const indent = indentOf(line);
      let width = 0;
      for (const ch of line.slice(0, indent)) width = ch === "\t" ? (Math.floor(width / SHIFT) + 1) * SHIFT : width + 1;
      this.setLine(row, " ".repeat(Math.max(0, width + dir * SHIFT * times)) + line.slice(indent));
    }
    this.moveTo({ row: r.a.row, col: this.colFor(r.a.row) }, true);
    const rows = r.b.row - r.a.row + 1;
    this.report(rows, `lines ${dir > 0 ? ">" : "<"}ed ${times} time${times === 1 ? "" : "s"}`);
  }

  private recaseRange(r: Range, how: string) {
    this.editRange(r, (text) => recase(text, how));
    this.moveTo(r.kind === "line" ? { row: r.a.row, col: this.colFor(r.a.row) } : r.a, r.kind === "line");
    this.report(r.b.row - r.a.row + 1, "lines changed");
  }

  /** gq and gw: join each paragraph's lines and break them again to fit 79 columns, as Vim does when textwidth is
   * 0. A list item starts a paragraph and hangs its other lines under its text, and quote markers repeat on each
   * line. gq leaves the cursor on the last line, gw where it was. */
  private format(first: number, last: number, stay: boolean) {
    const out: string[] = [];
    for (let row = first; row <= last;) {
      const line = this.lines[row];
      if (!line.trim()) {
        out.push(line);
        row++;
        continue;
      }
      const quote = QUOTE.exec(line)?.[0];
      const lead = quote ?? ITEM.exec(line)?.[0] ?? /^[ \t]*/.exec(line)![0];
      const hang = quote ?? /^[ \t]*/.exec(line)![0] + " ".repeat(lead.length - indentOf(line));
      let text = line;
      // A paragraph ends at a blank line, the next list item, or a change of quote marker.
      while (row < last) {
        const next = this.lines[row + 1];
        const nextQuote = QUOTE.exec(next)?.[0];
        if (!next.trim() || (!quote && ITEM.test(next)) || nextQuote !== quote) break;
        const rest = next.slice(nextQuote?.length ?? 0).replace(/^[ \t]+/, "");
        if (rest) text += (isBlank(text.at(-1)) || rest.startsWith(")") ? "" : " ") + rest;
        row++;
      }
      row++;
      // Break before the last word that ends within the width. A longer word gets a line of its own.
      while (text.length > TEXT_WIDTH) {
        let at = text.lastIndexOf(" ", TEXT_WIDTH);
        if (at < lead.length) at = text.indexOf(" ", TEXT_WIDTH);
        if (at < lead.length) break;
        out.push(text.slice(0, at).replace(/[ \t]+$/, ""));
        text = hang + text.slice(at).replace(/^[ \t]+/, "");
      }
      out.push(text);
    }
    this.splice({ row: first, col: 0 }, this.end(last), out.join("\n"));
    if (stay) this.moveTo(this.cursor());
    else this.moveTo(this.firstNonBlank(first + out.length - 1));
  }

  /**
   * gc: comment lines out with Markdown's <!-- -->, or uncomment them when every line with text is a comment, as
   * vim-commentary does. Blank lines stay as they are, and the markers go after the first line's indent.
   * Commenting a comment again numbers the inner markers, <!-1- and -1->, so the outer comment still closes.
   */
  private comment(first: number, last: number, start: Pos) {
    const rows = Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((r) => this.lines[r].trim());
    const COMMENT = /^([ \t]*)<!--[ \t]?(.*?)[ \t]?-->[ \t]*$/;
    const uncomment = rows.length > 0 && rows.every((r) => COMMENT.test(this.lines[r]));
    const indent = /^[ \t]*/.exec(this.lines[first])![0];
    const renumber = (text: string) => text.replace(/<!-(\d*)-|-(\d*)->/g, (marker, open?: string, close?: string) => {
      const n = Number((open ?? close) || 0) + (uncomment ? -1 : 1);
      const digits = n > 0 ? String(n) : "";
      return open !== undefined ? `<!-${digits}-` : `-${digits}->`;
    });
    for (const r of rows) {
      const line = this.lines[r];
      if (uncomment) this.setLine(r, renumber(line.replace(COMMENT, "$1$2")));
      else {
        const at = line.startsWith(indent) ? indent.length : indentOf(line);
        this.setLine(r, `${line.slice(0, at)}<!-- ${renumber(line.slice(at).replace(/[ \t]+$/, ""))} -->`);
      }
    }
    this.moveTo(start);
  }

  /** =: indent lines by how deep in brackets they are, two spaces a level, as JSON is indented. Lines outside
   * brackets keep their indent, so Markdown stays as it is. Brackets in strings don't count. */
  private reindent(first: number, last: number) {
    let depth = 0;
    const scan = (line: string) => {
      for (let i = 0, quoted = false; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
          if (ch === "\\") i++;
          else if (ch === '"') quoted = false;
        } else if (ch === '"') quoted = true;
        else if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) depth = Math.max(0, depth - 1);
      }
    };
    for (let r = 0; r < first; r++) scan(this.lines[r]);
    for (let r = first; r <= last; r++) {
      const body = this.lines[r].replace(/^[ \t]+/, "");
      const level = depth - (/^[)\]}]/.test(body) ? 1 : 0);
      if (body && depth > 0) this.setLine(r, " ".repeat(Math.max(0, level) * SHIFT) + body);
      scan(this.lines[r]);
    }
    this.moveTo(this.firstNonBlank(first));
  }

  /** J and gJ. J drops the joined lines' indent and puts one space between lines. As with Neovim's formatoptions
   * j, joining list items or quote lines drops the joined line's marker. */
  private join(row: number, count: number, spaces: boolean) {
    const last = Math.min(row + count - 1, this.lines.length - 1);
    if (last === row) return this.fail();
    let text = this.lines[row];
    let col = 0;
    let marked = LEADER.test(text);
    for (let r = row + 1; r <= last; r++) {
      let next = this.lines[r];
      const lead = LEADER.exec(next)?.[0];
      // gJ keeps the blanks after the marker, since it doesn't put in a space of its own.
      if (marked && lead) next = next.slice(spaces ? lead.length : lead.replace(/[ \t]+$/, "").length);
      marked = !!lead;
      col = text.length;
      if (spaces) {
        next = next.replace(/^[ \t]+/, "");
        if (next && text && !next.startsWith(")") && !isBlank(text.at(-1))) text += " ";
      }
      text += next;
    }
    this.splice({ row, col: 0 }, this.end(last), text);
    this.moveTo({ row, col });
  }

  private put(key: string, count: number) {
    const name = this.register ?? '"';
    const reg = this.read(name);
    if (!reg) return this.fail(`E353: Nothing in register ${name}`);
    const below = key === "p" || key === "gp";
    const cursorAfter = key[0] === "g";
    if (reg.kind === "line") {
      const lines = Array.from({ length: count }, () => reg.text.split("\n")).flat();
      const row = below ? this.row + 1 : this.row;
      this.insertLines(row, lines);
      if (cursorAfter) this.moveTo({ row: Math.min(row + lines.length, this.lines.length - 1), col: 0 });
      else this.moveTo(this.firstNonBlank(row));
      return this.report(lines.length, "more lines");
    }
    const line = this.lines[this.row];
    const col = below && line.length ? after(line, this.col) : this.col;
    if (reg.kind === "block") return this.putBlock(reg.text.split("\n"), col, count, cursorAfter);
    const text = reg.text.repeat(count);
    const end = this.splice({ row: this.row, col }, { row: this.row, col }, text);
    if (cursorAfter) this.moveTo(end);
    else if (text.includes("\n")) this.moveTo({ row: this.row, col });
    else this.moveTo({ row: end.row, col: before(this.lines[end.row], end.col) });
    this.report(end.row - this.row, "more lines");
  }

  /** Put a block register: each of its lines goes into a line below, at the same column. */
  private putBlock(rows: string[], col: number, count: number, cursorAfter: boolean) {
    const width = Math.max(...rows.map((r) => r.length));
    const top = this.row;
    rows.forEach((text, i) => {
      if (top + i >= this.lines.length) this.insertLines(this.lines.length, [""]);
      const line = this.lines[top + i].padEnd(col);
      const tail = line.slice(col);
      // Each piece is padded to the block's width, except at the end of a line with nothing after it.
      const padded = text.padEnd(width);
      this.setLine(top + i, line.slice(0, col) + padded.repeat(count - 1) + (tail ? padded : text) + tail);
    });
    this.moveTo(cursorAfter ? { row: top + rows.length - 1, col: col + width * count } : { row: top, col });
  }

  /** r: replace `count` characters, which must all exist. r<CR> replaces them with a line break. */
  private replaceChars(key: string, count: number) {
    const line = this.lines[this.row];
    let end = this.col;
    for (let n = 0; n < count; n++) {
      if (end >= line.length) return this.fail();
      end = after(line, end);
    }
    const at = this.cursor();
    if (key === "<CR>") {
      const p = this.splice(at, { row: this.row, col: end }, "\n");
      this.setLine(p.row, this.lines[p.row].replace(/^[ \t]+/, ""));
      return this.moveTo({ row: p.row, col: 0 });
    }
    const ch = this.literal(key);
    if (ch === undefined) return this.fail();
    this.splice(at, { row: this.row, col: end }, ch.repeat(count));
    this.moveTo({ row: this.row, col: this.col + ch.length * (count - 1) });
  }

  /** ~: switch the case of `count` characters and move past them. */
  private tilde(count: number) {
    const line = this.lines[this.row];
    if (!line) return;
    const end = this.step(line, this.col, count, line.length);
    this.splice(this.cursor(), { row: this.row, col: end }, recase(line.slice(this.col, end), "~"));
    this.moveTo({ row: this.row, col: end });
  }

  /** Ctrl-A and Ctrl-X: add to the decimal, hex, or binary number at or after the cursor. */
  private increment(delta: number) {
    const line = this.lines[this.row];
    const re = /0[xX][0-9a-fA-F]+|0[bB][01]+|\d+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) && m.index + m[0].length <= this.col);
    if (!m) return this.fail();
    let start = m.index;
    let text: string;
    const radix = /^0[xX]/.test(m[0]) ? 16 : /^0[bB]/.test(m[0]) ? 2 : 10;
    if (radix === 10) {
      const negative = line[start - 1] === "-";
      if (negative) start--;
      const value = BigInt(m[0]) * (negative ? -1n : 1n) + BigInt(delta);
      const digits = (value < 0n ? -value : value).toString();
      // Leading zeros keep the number's width.
      const width = m[0].length > 1 && m[0][0] === "0" ? m[0].length : 0;
      text = (value < 0n ? "-" : "") + digits.padStart(width, "0");
    } else {
      const digits = m[0].slice(2);
      const bits = BigInt(digits.length * (radix === 16 ? 4 : 1));
      const limit = 1n << (bits > 64n ? bits : 64n);
      let value = (BigInt(`0${m[0][1]}${digits}`) + BigInt(delta)) % limit;
      if (value < 0n) value += limit;
      let out = value.toString(radix).padStart(digits.length, "0");
      if (/[A-F]/.test(digits)) out = out.toUpperCase();
      text = m[0].slice(0, 2) + out;
    }
    const end = m.index + m[0].length;
    this.splice({ row: this.row, col: start }, { row: this.row, col: end }, text);
    this.moveTo({ row: this.row, col: start + text.length - 1 });
  }

  // ---------- Visual mode ----------

  private parseVisual(key: string, take: () => string, count: number, parsed: (run: () => void) => Parsed) {
    const n = count || 1;
    switch (key) {
      case "S": {
        // vim-surround's Visual S, which takes the place of S for changing lines.
        const ch = take();
        return parsed(() => {
          const r = this.visualRange();
          this.exitVisual();
          if (r.kind === "block") return this.fail();
          this.addSurround(r, ch);
        });
      }
      case "o": case "O":
        return parsed(() => {
          if (key === "O" && this.mode === "vblock") [this.anchor.col, this.col] = [this.col, this.anchor.col];
          else [this.anchor, this.row, this.col] = [this.cursor(), this.anchor.row, this.anchor.col];
          this.want = this.col;
        });
      case "v": case "V": case "<C-v>":
        return parsed(() => this.startVisual(VISUAL[key]));
      case "gv":
        return parsed(() => this.reselect());
      case "i": case "a": {
        const object = key + take();
        return parsed(() => this.selectObject(object, n));
      }
      case "r": {
        const ch = take();
        return parsed(() => this.visualReplace(ch));
      }
      case "p": case "P":
        return parsed(() => this.visualPut(key === "P", n));
      case "I": case "A":
        return parsed(() => this.visualInsert(key));
      case ":":
        return parsed(() => {
          this.exitVisual();
          this.openCmdline(":", "'<,'>");
        });
      case "*": case "#":
        return parsed(() => {
          const r = this.visualRange();
          this.exitVisual();
          this.moveTo(r.a);
          this.searchFor(this.rangeText(r).replace(/[\\/.*$^~[]/g, "\\$&").replaceAll("\n", "\\n"), key === "#", n);
        });
    }
    if (/^(?:[dxXDyYcsCSR<>~uUJ=!]|<Del>|g[~uUJ?qwc]|zf)$/.test(key)) return parsed(() => this.visualOp(key, n));
    if (key === "/" || key === "?") return parsed(() => this.openSearch(key, (target) => this.moveMotion(target), n));
    const motion = this.motion(key, take, "");
    if (!motion) return null;
    return parsed(() => {
      const target = motion(count);
      if (!target) return this.fail();
      this.moveMotion(target);
    });
  }

  private startVisual(mode: Mode) {
    if (this.mode === mode) return this.exitVisual();
    if (!this.visual()) this.anchor = this.cursor();
    this.mode = mode;
  }

  private exitVisual() {
    const [a, b] = order(this.anchor, this.cursor());
    this.marks.set("<", this.mode === "vline" ? { row: a.row, col: 0 } : a);
    this.marks.set(">", this.mode === "vline" ? this.end(b.row) : b);
    this.visualKeys = { mode: this.mode, anchor: this.anchor, cursor: this.cursor(), want: this.want };
    this.mode = "normal";
    this.moveTo(this.cursor(), true);
  }

  /** gv: select the previous Visual area again, or swap it with the current one. */
  private reselect() {
    const prev = this.visualKeys;
    if (!prev) return this.fail();
    if (this.visual()) this.exitVisual();
    this.mode = prev.mode;
    this.anchor = { row: Math.min(prev.anchor.row, this.lines.length - 1), col: prev.anchor.col };
    this.moveTo(prev.cursor);
    this.want = prev.want;
  }

  /** The Visual selection as a range. A charwise selection that reaches past a line's end takes its line break. */
  private visualRange(): Range {
    const [a, b] = order(this.anchor, this.cursor());
    if (this.mode === "vline") return { a: { row: a.row, col: 0 }, b: { row: b.row, col: 0 }, kind: "line" };
    if (this.mode === "vblock") {
      const [l, r] = this.blockCols();
      return { a: { row: a.row, col: l }, b: { row: b.row, col: r }, kind: "block" };
    }
    const line = this.lines[b.row];
    const end = b.col < line.length ? { row: b.row, col: after(line, b.col) }
      : b.row < this.lines.length - 1 ? { row: b.row + 1, col: 0 } : this.end(b.row);
    return { a, b: end, kind: "char" };
  }

  private blockCols(): [number, number] {
    const l = Math.min(this.anchor.col, this.col);
    return [l, this.want === Infinity ? Infinity : Math.max(this.anchor.col, this.col) + 1];
  }

  private selectObject(name: string, count: number) {
    const fresh = same(this.anchor, this.cursor());
    if (name[1] === "p" && this.anchor.row !== this.row) return this.extendParagraph(name[0] === "a", count);
    let r: Range | null;
    if ((name[1] === "w" || name[1] === "W") && !fresh && less(this.anchor, this.cursor())) {
      r = this.wordObject(name[0] === "a", name[1] === "W", count, this.cursor(), true);
      if (r) r = { ...r, a: this.anchor };
    } else {
      r = this.object(name, count);
      // Selecting the same block again selects the block around it.
      const [a, b] = order(this.anchor, this.cursor());
      if (r && !fresh && same(r.a, a) && same(this.selectionEnd(r), b)) r = this.object(name, count + 1);
    }
    if (!r) return this.fail();
    if (r.kind === "line") {
      this.mode = "vline";
      this.anchor = { row: r.a.row, col: 0 };
      return this.moveTo({ row: r.b.row, col: 0 });
    }
    if (this.mode !== "vblock") this.mode = "visual";
    if (same(r.a, r.b)) return;
    this.anchor = r.a;
    this.moveTo(this.selectionEnd(r));
  }

  /** The last position a Visual selection of range `r` covers. */
  private selectionEnd(r: Range): Pos {
    if (r.b.col === 0 && r.b.row > r.a.row) return this.end(r.b.row - 1);
    return { row: r.b.row, col: before(this.lines[r.b.row], r.b.col) };
  }

  /** Operators on the Visual selection. Uppercase forms such as D and Y work on whole lines. */
  private visualOp(key: string, count: number) {
    let r = this.visualRange();
    const [first, last] = order(this.anchor, this.cursor());
    const rows = last.row - first.row + 1;
    const lines: Range = { a: { row: first.row, col: 0 }, b: { row: last.row, col: 0 }, kind: "line" };
    if ("XDYCSR".includes(key)) {
      r = this.mode === "vblock" && "DC".includes(key) ? { ...r, b: { ...r.b, col: Infinity } } : lines;
    }
    const op = key === "x" || key === "X" || key === "D" || key === "<Del>" ? "d" : key === "Y" ? "y"
      : "sCSR".includes(key) ? "c" : key === "~" || key === "u" || key === "U" ? "g" + key : key;
    // . repeats the operator on as many lines, or as many characters on one line.
    if (op !== "y") {
      const joins = op === "J" || op === "gJ";
      this.replay = r.kind === "line" ? { count: rows, keys: op.length === 2 ? [...op, op[1]] : [op, op], lines: true }
        : r.kind === "char" && r.a.row === r.b.row && !joins ? { count: r.b.col - r.a.col, keys: [...op, "l"] }
        : undefined;
    }
    this.exitVisual();
    if (op === "J" || op === "gJ") return this.join(first.row, Math.max(2, rows), op === "J");
    if (op === ">" || op === "<") return this.shift(lines, op === ">" ? 1 : -1, count);
    this.operate(op, ["gq", "gw", "gc", "=", "!", "zf"].includes(op) ? lines : r, true);
  }

  private visualReplace(key: string) {
    const r = this.visualRange();
    const ch = key === "<CR>" ? "\n" : this.literal(key);
    this.exitVisual();
    if (ch === undefined) return this.fail();
    this.editRange(r, (text) => text.replace(/[^\n]/gu, ch));
    this.moveTo(r.kind === "line" ? { row: r.a.row, col: 0 } : r.a);
  }

  /** p and P in Visual mode replace the selection. p puts the replaced text in the unnamed register. */
  private visualPut(keep: boolean, count: number) {
    const name = this.register ?? '"';
    const reg = this.read(name);
    if (!reg) return this.fail(`E353: Nothing in register ${name}`);
    const r = this.visualRange();
    const all = r.kind === "line" && r.a.row === 0 && r.b.row === this.lines.length - 1;
    this.exitVisual();
    this.register = keep ? "_" : undefined;
    this.operate("d", r, true);
    this.register = name;
    const text = Array.from({ length: count }, () => reg.text).join(reg.kind === "line" ? "\n" : "");
    if (r.kind === "line") {
      // The new lines take the place of the old ones. With every line replaced, they replace the empty line left.
      if (all) this.splice({ row: 0, col: 0 }, this.end(0), text);
      else this.insertLines(Math.min(r.a.row, this.lines.length), text.split("\n"));
      return this.moveTo(this.firstNonBlank(Math.min(r.a.row, this.lines.length - 1)));
    }
    if (reg.kind === "line") {
      // Lines put into the middle of a line split it.
      this.splice(r.a, r.a, "\n" + text + "\n");
      return this.moveTo(this.firstNonBlank(r.a.row + 1));
    }
    const end = this.splice(r.a, r.a, text);
    this.moveTo(text.includes("\n") ? r.a : { row: end.row, col: before(this.lines[end.row], end.col) });
  }

  /** I and A in Visual mode. In a block they insert on every line of the block when Esc is pressed. */
  private visualInsert(key: string) {
    const mode = this.mode;
    if (mode !== "vblock") {
      // Outside a block, Vim makes these work on lines: the Visual start moves to column 0, the cursor's end
      // keeps its column, I inserts at the earlier end, and A after the later one.
      const anchor = { row: this.anchor.row, col: 0 };
      const cursor = this.cursor();
      const [start, end] = less(anchor, cursor) ? [anchor, cursor] : [cursor, anchor];
      this.exitVisual();
      this.replay = { count: 0, keys: ["i"] };
      if (key === "I") {
        this.row = start.row;
        return this.enterInsert("insert", 1, { col: start.col });
      }
      const line = this.lines[end.row];
      const col = Math.min(end.col, lastCol(line));
      this.row = end.row;
      const startCol = start.row === end.row ? start.col : 0;
      return this.enterInsert("insert", 1, { col: line && col !== startCol ? after(line, col) : col });
    }
    const r = this.visualRange();
    this.exitVisual();
    const append = key === "A";
    const col = append ? r.b.col : r.a.col;
    this.row = r.a.row;
    const line = this.lines[this.row];
    if (append && col !== Infinity && line.length < col) this.setLine(this.row, line.padEnd(col));
    this.enterInsert("insert", 1, { col: col === Infinity ? this.lines[this.row].length : col,
      block: { rows: [r.a.row, r.b.row], col, home: r.a.col, append } });
  }

  // ---------- Insert and Replace mode ----------

  /** i, a, I, A, o, O, gi, gI, and R. */
  private startInsert(key: string, count: number) {
    const line = this.lines[this.row];
    switch (key) {
      case "a":
        return this.enterInsert("insert", count, { col: line.length ? after(line, this.col) : 0 });
      case "I":
        return this.enterInsert("insert", count, { col: indentOf(line) });
      case "gI":
        return this.enterInsert("insert", count, { col: 0 });
      case "A":
        return this.enterInsert("insert", count, { col: line.length });
      case "gi": {
        const m = this.marks.get("^");
        if (m) this.row = Math.min(m.row, this.lines.length - 1);
        return this.enterInsert("insert", count, { col: m ? m.col : this.col });
      }
      case "o": case "O": {
        const indent = /^[ \t]*/.exec(line)![0];
        const row = key === "o" ? this.row + 1 : this.row;
        this.insertLines(row, [indent]);
        this.row = row;
        return this.enterInsert("insert", count, { col: indent.length, auto: indent.length > 0, open: indent });
      }
      case "R":
        return this.enterInsert("replace", count, { col: this.col });
    }
    this.enterInsert("insert", count, { col: this.col });
  }

  private enterInsert(mode: "insert" | "replace", count: number,
    opts: { col: number; auto?: boolean; open?: string; block?: Insert["block"] }) {
    this.mode = mode;
    this.col = Math.min(opts.col, this.lines[this.row].length);
    this.want = this.col;
    this.insert = { start: this.cursor(), count, text: "", auto: !!opts.auto, open: opts.open, block: opts.block,
      replaced: mode === "replace" ? this.lines : undefined };
  }

  private insertKey(key: string) {
    const ins = this.insert!;
    this.replay?.keys.push(key);
    this.begin();
    if (ins.register) {
      ins.register = false;
      const reg = special(key) ? undefined : this.read(key);
      if (reg) this.typeText(reg.kind === "line" ? reg.text + "\n" : reg.text);
      return;
    }
    const { row, col } = this;
    const line = this.lines[row];
    switch (key) {
      case "<Esc>": case "<C-c>":
        return this.leaveInsert(key === "<Esc>");
      case "<CR>": case "<C-j>": case "<C-m>": case "\n":
        return this.newline();
      case "<BS>": case "<C-h>":
        return this.backspace();
      case "<Del>":
        if (col < line.length) this.splice(this.cursor(), { row, col: after(line, col) }, "");
        else if (row < this.lines.length - 1) this.splice(this.cursor(), { row: row + 1, col: 0 }, "");
        return;
      case "<C-w>": case "<C-u>": {
        // Like Neovim, these start a new undo step, and stop once at the start of the insert.
        if (col === 0) return this.backspace();
        this.breakUndo();
        const start = ins.start.row === row && ins.start.col < col ? ins.start.col : 0;
        let to = col;
        if (key === "<C-u>") to = start || (indentOf(line) < col ? indentOf(line) : 0);
        else {
          while (to > 0 && isBlank(line[to - 1])) to--;
          const c = cls(charAt(line, before(line, Math.max(to, 1))), false);
          while (to > 0 && c && cls(charAt(line, before(line, to)), false) === c) to = before(line, to);
          if (start > to) to = start;
        }
        this.splice({ row, col: to }, this.cursor(), "");
        this.col = to;
        return;
      }
      case "<Tab>":
        return this.typeText(" ".repeat(SHIFT - (col % SHIFT)));
      case "<C-t>": case "<C-d>": {
        // Indent or dedent the line to the next indent stop.
        const indent = indentOf(line);
        const stops = key === "<C-t>" ? Math.floor(indent / SHIFT) + 1 : Math.max(0, Math.ceil(indent / SHIFT) - 1);
        const width = stops * SHIFT;
        this.setLine(row, " ".repeat(width) + line.slice(indent));
        this.col = Math.max(width, col + width - indent);
        return;
      }
      case "<C-r>":
        ins.register = true;
        return;
      case "<C-a>":
        return this.typeText(this.session.inserted);
      case "<C-e>": case "<C-y>": {
        const other = this.lines[row + (key === "<C-e>" ? 1 : -1)];
        const ch = other === undefined ? undefined : charAt(other, col);
        return ch === undefined ? this.fail() : this.typeText(ch);
      }
      case "<Left>": case "<Right>": case "<Up>": case "<Down>": case "<Home>": case "<End>": case "<C-Home>":
      case "<C-End>": case "<PageUp>": case "<PageDown>":
        return this.insertMove(key);
    }
    if (!special(key)) this.typeText(key);
  }

  /** Type text at the cursor. Replace mode types over characters until the end of the line. */
  private typeText(text: string) {
    const ins = this.insert!;
    if (!text) return;
    ins.auto = false;
    if (this.mode === "replace") {
      for (const ch of text) {
        const line = this.lines[this.row];
        const end = ch !== "\n" && this.col < line.length ? after(line, this.col) : this.col;
        const p = this.splice(this.cursor(), { row: this.row, col: end }, ch);
        [this.row, this.col] = [p.row, p.col];
      }
    } else {
      const p = this.splice(this.cursor(), this.cursor(), text);
      [this.row, this.col] = [p.row, p.col];
    }
    ins.text += text;
    this.want = this.col;
  }

  /** Enter in Insert mode. The new line gets the indent of the old one, and moved text loses its leading blanks. */
  private newline() {
    const ins = this.insert!;
    const line = this.lines[this.row];
    const indent = /^[ \t]*/.exec(line)![0];
    if (ins.auto && /^[ \t]*$/.test(line)) {
      // A line with only its autoindent loses it when you leave it.
      this.setLine(this.row, "");
      this.col = 0;
    }
    const rest = this.lines[this.row].slice(this.col);
    const moved = rest.replace(/^[ \t]+/, "");
    const p = this.splice(this.cursor(), { row: this.row, col: this.col + rest.length - moved.length }, "\n" + indent);
    [this.row, this.col] = [p.row, p.col];
    this.want = this.col;
    ins.text += "\n";
    ins.auto = indent.length > 0;
  }

  /** Backspace joins lines at column 0, and in the indent goes back to the previous indent stop. */
  private backspace() {
    const ins = this.insert!;
    const { row, col } = this;
    if (col === 0) {
      if (row === 0) return;
      const prev = this.lines[row - 1].length;
      this.splice({ row: row - 1, col: prev }, { row, col: 0 }, "");
      [this.row, this.col] = [row - 1, prev];
    } else if (this.mode === "replace") {
      // Backspace in Replace mode puts back the character that was typed over.
      const original = ins.replaced?.[row];
      const to = before(this.lines[row], col);
      const restore = original !== undefined && row === ins.start.row && to >= ins.start.col && to < original.length
        ? charAt(original, to)! : "";
      if (row === ins.start.row && col <= ins.start.col) this.col = to;
      else {
        this.splice({ row, col: to }, { row, col }, restore);
        this.col = to;
      }
    } else {
      const line = this.lines[row];
      let to = before(line, col);
      if (indentOf(line) >= col && line[col - 1] === " ") to = Math.floor((col - 1) / SHIFT) * SHIFT;
      this.splice({ row, col: to }, { row, col }, "");
      this.col = to;
    }
    ins.text = [...ins.text].slice(0, -1).join("");
    this.want = this.col;
  }

  /** Moving the cursor in Insert mode starts a new undo step, and . then repeats only what is typed after it. */
  private insertMove(key: string) {
    const ins = this.insert!;
    this.breakUndo();
    const last = this.lines.length - 1;
    const line = this.lines[this.row];
    switch (key) {
      case "<Left>": if (this.col > 0) this.col = before(line, this.col); break;
      case "<Right>": if (this.col < line.length) this.col = after(line, this.col); break;
      case "<Up>": case "<Down>": {
        const row = this.row + (key === "<Up>" ? -1 : 1);
        if (row >= 0 && row <= last) [this.row, this.col] = [row, this.colFor(row)];
        break;
      }
      case "<Home>": this.col = 0; break;
      case "<End>": this.col = line.length; break;
      case "<C-Home>": [this.row, this.col] = [0, 0]; break;
      case "<C-End>": [this.row, this.col] = [last, this.lines[last].length]; break;
      default: this.scrollPage(key === "<PageDown>" ? 1 : -1);
    }
    if (key !== "<Up>" && key !== "<Down>") this.want = this.col;
    Object.assign(ins, { start: this.cursor(), count: 1, text: "", auto: false, block: undefined, open: undefined });
    if (this.replay) this.replay = { count: 0, keys: ["i"] };
  }

  /** Close the undo step in progress, for a new one to start at the next change. */
  private breakUndo() {
    if (this.depth) return;
    this.commit();
    this.begin();
  }

  private leaveInsert(esc: boolean) {
    const ins = this.insert!;
    // A count repeats the text: 3ia<Esc> types aaa, and 3oa<Esc> opens three lines.
    if (esc && ins.count > 1 && ins.text) {
      const more = (ins.open !== undefined ? "\n" + ins.open + ins.text : ins.text).repeat(ins.count - 1);
      const p = this.splice(this.cursor(), this.cursor(), more);
      [this.row, this.col] = [p.row, p.col];
    }
    const block = esc && !ins.text.includes("\n") ? ins.block : undefined;
    if (block) {
      // The text typed on the block's first line goes on its other lines too. I skips lines too short to
      // reach the block, A pads them.
      const { rows: [top, bottom], col, home } = block;
      for (let row = top + 1; row <= bottom && ins.text; row++) {
        const line = this.lines[row];
        const at = col === Infinity ? line.length : col;
        if (!block.append && line.length < at) continue;
        this.setLine(row, line.padEnd(at).slice(0, at) + ins.text + line.slice(at));
      }
      if (home !== undefined) [this.row, this.col] = [top, home];
    }
    if (ins.auto && /^[ \t]*$/.test(this.lines[this.row])) {
      this.setLine(this.row, "");
      this.col = 0;
    }
    this.session.inserted = ins.text;
    this.marks.set("^", this.cursor());
    this.insert = undefined;
    this.mode = "normal";
    if (this.col > 0 && block?.home === undefined) this.col = before(this.lines[this.row], this.col);
    this.moveTo(this.cursor());
    this.finish();
  }

  /** Bracketed paste: typed as is in Insert mode, put after the cursor in Normal mode, replacing a selection. */
  private paste(raw: string) {
    const text = raw.replace(/\r\n?/g, "\n").replaceAll("\t", "  ");
    if (this.cmdline) {
      this.cmdline.text += text.replaceAll("\n", " ");
      return this.updatePreview();
    }
    if (this.mode === "insert" || this.mode === "replace") {
      this.replay?.keys.push({ paste: raw });
      this.begin();
      return this.typeText(text);
    }
    this.pending = [];
    this.begin();
    let at = this.cursor();
    if (this.visual()) {
      const r = this.visualRange();
      this.exitVisual();
      this.operate("d", r, true);
      at = r.kind === "line" ? { row: Math.min(r.a.row, this.lines.length - 1), col: 0 } : r.a;
    } else if (this.lines[at.row]) at = { row: at.row, col: after(this.lines[at.row], at.col) };
    const end = this.splice(at, at, text);
    this.moveTo({ row: end.row, col: end.col > 0 ? before(this.lines[end.row], end.col) : 0 });
    this.replay = { count: 0, keys: [{ paste: raw }] };
    this.finish();
  }

  // ---------- Command line ----------

  private openCmdline(prompt: string, text = "", done: (text: string) => void = (t) => this.ex(t, true)) {
    this.cmdline = { prompt, text, done, top: this.top };
  }

  /** / and ?. On Enter, `then` gets the match as a motion target. */
  private openSearch(key: string, then: (t: Target) => void, count = 1) {
    this.openCmdline(key, "", (typed) => {
      const pattern = this.searchPattern(typed, key);
      if (pattern) {
        this.session.search = { pattern, backward: key === "?" };
        this.remember("/", typed);
      } else if (this.session.search) this.session.search.backward = key === "?";
      const target = this.searchNext(false, count);
      if (target) then(target);
      else this.fail(this.message || "");
    });
  }

  /** The pattern of a typed search, without a trailing delimiter or offset. */
  private searchPattern(typed: string, delimiter: string) {
    let i = 0;
    for (; i < typed.length; i++) {
      if (typed[i] === "\\") i++;
      else if (typed[i] === delimiter) break;
    }
    return typed.slice(0, i);
  }

  private remember(kind: ":" | "/", text: string) {
    const list = this.session.history[kind];
    const i = list.indexOf(text);
    if (i !== -1) list.splice(i, 1);
    list.push(text);
    if (list.length > 100) list.shift();
  }

  private cmdlineKey(key: string) {
    const cl = this.cmdline!;
    this.replay?.keys.push(key);
    if (cl.register) {
      // After Ctrl-R: insert a register, or the word under the cursor for Ctrl-W.
      cl.register = false;
      const text = key === "<C-w>" ? this.wordUnderCursor()?.word : special(key) ? undefined : this.read(key)?.text;
      if (text) cl.text += text.replaceAll("\n", "\\r");
      return this.updatePreview();
    }
    switch (key) {
      case "<Esc>": case "<C-c>":
        return this.closeCmdline(false);
      case "<CR>": case "<C-j>": case "<C-m>": case "\n":
        return this.closeCmdline(true);
      case "<BS>": case "<C-h>":
        if (!cl.text) return this.closeCmdline(false);
        cl.text = [...cl.text].slice(0, -1).join("");
        break;
      case "<C-u>":
        cl.text = "";
        break;
      case "<C-w>":
        cl.text = cl.text.replace(/(?:\w+|[^\w\s]+)?\s*$/, "");
        break;
      case "<C-r>":
        cl.register = true;
        return;
      case "<Up>": case "<Down>": {
        const list = this.session.history[cl.prompt === ":" ? ":" : "/"];
        cl.recall ??= cl.text;
        let i = cl.index ?? list.length;
        const dir = key === "<Up>" ? -1 : 1;
        do i += dir; while (i >= 0 && i < list.length && !list[i].startsWith(cl.recall));
        if (i < 0) return;
        cl.index = Math.min(i, list.length);
        cl.text = i < list.length ? list[i] : cl.recall;
        return this.updatePreview();
      }
      default:
        if (special(key)) return;
        cl.text += key;
    }
    cl.recall = cl.index = undefined;
    this.updatePreview();
  }

  private closeCmdline(run: boolean) {
    const cl = this.cmdline!;
    this.cmdline = undefined;
    this.preview = undefined;
    if (run) {
      cl.done(cl.text);
    } else {
      this.top = cl.top;
      this.replay = undefined;
    }
    this.finish();
  }

  /** Show where a search being typed would go, as Neovim's incsearch does. */
  private updatePreview() {
    const cl = this.cmdline;
    this.preview = undefined;
    if (!cl || cl.prompt === ":" || !cl.text) return;
    const pattern = this.searchPattern(cl.text, cl.prompt);
    const found = pattern ? this.findMatch(pattern, cl.prompt === "?", this.cursor()) : null;
    if (found) this.preview = { a: found.a, b: found.b };
  }

  // ---------- Search ----------

  /** Translate a Vim pattern into a JavaScript regular expression. Patterns are magic, as by default, and \v makes
   * them very magic. \< and \> match word edges, \c ignores case. Returns undefined for an invalid pattern. */
  regex(pattern: string, flags = ""): RegExp | undefined {
    let out = "";
    let ignore = false;
    let very = false;
    const opensGroup = () => out === "" || out.endsWith("(") || out.endsWith("|") || out.endsWith("(?:");
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      if (ch === "\\" && i + 1 < pattern.length) {
        const next = pattern[++i];
        if (next === "c" || next === "C") ignore = next === "c";
        else if ("vmMV".includes(next)) very = next === "v";
        else if (next === "<" || next === ">") out += "\\b";
        else if (!very && "(|+=?{)}".includes(next)) out += next === "=" ? "?" : next;
        else if ("sSdDwWtn".includes(next)) out += next === "s" ? "[ \\t]" : next === "S" ? "[^ \\t]" : `\\${next}`;
        else if (next === "a") out += "[A-Za-z]";
        else if (next === "l") out += "[a-z]";
        else if (next === "u") out += "[A-Z]";
        else if (next === "x") out += "[0-9A-Fa-f]";
        else if (next === "e") out += "\\x1b";
        else if (next === "r") out += "\\r";
        else if (/[1-9]/.test(next)) out += `\\${next}`;
        else out += /[A-Za-z0-9]/.test(next) ? next : `\\${next}`;
      } else if (ch === "[") {
        // A collection, as in JavaScript. Without its closing bracket, [ is literal.
        const end = /^\[\^?\]?(?:\\.|[^\]\\])*\]/.exec(pattern.slice(i));
        if (end) {
          out += end[0].replace(/\\(?![\\\]^-])/g, "\\\\");
          i += end[0].length - 1;
        } else out += "\\[";
      } else if (very && (ch === "<" || ch === ">")) out += "\\b";
      else if (very && ch === "=") out += "?";
      else if (!very && "()|+?{}".includes(ch)) out += `\\${ch}`;
      else if (ch === "*" && opensGroup()) out += "\\*";
      else if (ch === "^" && !opensGroup()) out += "\\^";
      else if (ch === "$" && i < pattern.length - 1 && !/^\\[)|]/.test(pattern.slice(i + 1, i + 3))) out += "\\$";
      else if (ch === "~" || ch === "/" || ch === "-") out += ch;
      else out += ch === "\\" ? "\\\\" : ch;
    }
    // \{-} is lazy; \{n,m} is a count.
    out = out.replace(/\{-\}/g, "*?").replace(/\{-(\d*),?(\d*)\}/g, (_, n, m) => `{${n || 0},${m}}?`);
    try {
      return new RegExp(out, [...new Set(flags + (ignore ? "i" : ""))].join(""));
    } catch {
      return undefined;
    }
  }

  /** The `count`th match of `pattern` from `from`, wrapping around the ends of the text as wrapscan does. */
  private findMatch(pattern: string, backward: boolean, from: Pos, count = 1): Match | null {
    const re = this.regex(pattern, "g");
    if (!re) return null;
    let at = from;
    let wrapped = false;
    let found: Match | null = null;
    for (let n = 0; n < count; n++) {
      found = backward ? this.matchBefore(re, at) : this.matchAfter(re, at);
      if (!found) return null;
      wrapped ||= found.wrapped;
      at = found.a;
    }
    return found && { ...found, wrapped };
  }

  /** The first match after `from`, going on from the top past the end of the text. */
  private matchAfter(re: RegExp, from: Pos): Match | null {
    const total = this.lines.length;
    for (let i = 0; i <= total; i++) {
      const row = (from.row + i) % total;
      for (const m of this.lines[row].matchAll(re)) {
        if (i === 0 && m.index <= from.col) continue;
        if (i === total && m.index > from.col) break;
        return { a: { row, col: m.index }, b: { row, col: m.index + m[0].length }, wrapped: from.row + i >= total };
      }
    }
    return null;
  }

  /** The last match before `from`, going on from the bottom past the start of the text. */
  private matchBefore(re: RegExp, from: Pos): Match | null {
    const total = this.lines.length;
    for (let i = 0; i <= total; i++) {
      const row = (from.row - i + total * 2) % total;
      const m = [...this.lines[row].matchAll(re)]
        .filter((m) => (i === 0 ? m.index < from.col : i < total || m.index >= from.col)).at(-1);
      if (m) return { a: { row, col: m.index }, b: { row, col: m.index + m[0].length }, wrapped: from.row - i < 0 };
    }
    return null;
  }

  /** n and N, and a search typed after / or ?. */
  private searchNext(reverse: boolean, count: number): Target | null {
    const search = this.session.search;
    if (!search) return this.fail("E35: No previous regular expression");
    if (!this.regex(search.pattern)) return this.fail(`E486: Invalid pattern: ${search.pattern}`);
    const backward = search.backward !== reverse;
    this.hlsearch = true;
    const found = this.findMatch(search.pattern, backward, this.cursor(), count);
    if (!found) return this.fail(`E486: Pattern not found: ${search.pattern}`);
    if (!found.wrapped) this.say((search.backward ? "?" : "/") + search.pattern);
    else this.say(backward ? "search hit TOP, continuing at BOTTOM" : "search hit BOTTOM, continuing at TOP");
    return { pos: found.a, kind: "excl", jump: true };
  }

  /** The keyword under or after the cursor, as * finds it, or else the run of non-blanks there. */
  private wordUnderCursor(): { word: string; col: number; keyword: boolean } | undefined {
    const line = this.lines[this.row];
    for (const keyword of [true, false]) {
      const re = keyword ? /[\p{L}\p{N}\p{M}_]+/gu : /[^ \t]+/g;
      for (const m of line.matchAll(re)) {
        if (m.index + m[0].length > this.col) return { word: m[0], col: m.index, keyword };
      }
    }
    return undefined;
  }

  /** * and # search for the word under the cursor as a whole word. g* and g# match it inside other words too. */
  private searchWord(key: string, count: number): Target | null {
    const found = this.wordUnderCursor();
    if (!found) return this.fail("E348: No string under cursor");
    const escaped = found.word.replace(/[\\/.*$^~[]/g, "\\$&");
    const whole = key.length === 1 && found.keyword;
    this.col = found.col;
    return this.searchFor(whole ? `\\<${escaped}\\>` : escaped, key.endsWith("#"), count);
  }

  /** Search for `pattern` from the cursor, as the last search. */
  private searchFor(pattern: string, backward: boolean, count: number): Target | null {
    this.session.search = { pattern, backward };
    this.remember("/", pattern);
    return this.searchNext(false, count);
  }

  // ---------- Ex commands ----------

  /** Run an Ex command typed after :. */
  ex(input: string, typed = false) {
    const text = input.replace(/^[\s:]+/, "");
    if (typed && text) this.remember(":", input);
    if (!text) return;
    let parsed;
    try {
      parsed = this.exRange(text);
    } catch (exc) {
      return this.fail((exc as Error).message);
    }
    const { rows, rest } = parsed;
    const m = /^([a-zA-Z]+|[&<>!#=~]+)?(!?)\s*([\s\S]*)$/.exec(rest)!;
    const [, name = "", bang, arg] = m;
    const last = this.lines.length - 1;
    const lines: [number, number] = rows ?? [this.row, this.row];
    if (lines[0] > lines[1]) lines.reverse();
    if (lines[0] < 0 || lines[1] > last) return this.fail("E16: Invalid range");
    const command = (write: Command["write"], quit: boolean) => {
      this.command = { write, quit, force: !!bang };
    };
    const is = (full: string, min: number) => name.length >= min && full.startsWith(name);
    // Going to a line, and :m and :t, keep the cursor's column, as Neovim's nostartofline does.
    const toLine = (row: number) => this.moveTo({ row, col: this.colFor(row) }, true);
    if (!name) {
      if (!rows) return;
      this.jumped(this.cursor());
      return toLine(rows[1]);
    }
    if (is("write", 1)) return command(true, false);
    if (is("quit", 1) || is("qall", 2) || is("quitall", 5)) return command(false, true);
    if (is("wq", 2) || is("wqall", 3)) return command(true, true);
    if (is("xit", 1) || is("exit", 3) || is("xall", 2)) return command("changed", true);
    if (is("substitute", 1) || /^&+$/.test(name) || name === "~") {
      const repeat = name.startsWith("&") ? name.slice(1) + arg : name === "~" ? "r" + arg : undefined;
      return this.substitute(lines, repeat === undefined ? arg : "", repeat);
    }
    if (is("nohlsearch", 3)) {
      this.hlsearch = false;
      return;
    }
    if (is("normal", 4)) return this.normalCommand(rows ? lines : undefined, arg);
    if (is("global", 1) || is("vglobal", 1)) return this.global(rows ?? [0, last], arg, !!bang || name[0] === "v");
    if (is("delete", 1) || is("yank", 1)) {
      // :d [x] [count] deletes into register x. A count takes that many lines from the range's last line.
      const [, register, n] = /^([a-zA-Z"\-_])?\s*(\d*)/.exec(arg)!;
      const [first, end] = n ? [lines[1], Math.min(last, lines[1] + Number(n) - 1)] : lines;
      const range: Range = { a: { row: first, col: 0 }, b: { row: end, col: 0 }, kind: "line" };
      this.register = register;
      if (name[0] === "d") this.operate("d", range);
      else this.store(this.rangeText(range), "line", "y");
      this.register = undefined;
      return;
    }
    if (is("move", 1) || is("copy", 2) || name === "t") {
      const target = this.exRange(arg).rows;
      if (!target) return this.fail("E14: Invalid address");
      const to = target[1];
      const text = this.lines.slice(lines[0], lines[1] + 1);
      if (name[0] === "m") {
        if (to >= lines[0] && to < lines[1]) return this.fail("E134: Cannot move a range of lines into itself");
        this.deleteLines(lines[0], lines[1]);
        const at = to >= lines[1] ? to - text.length + 1 : to + 1;
        this.insertLines(at, text);
        return toLine(at + text.length - 1);
      }
      this.insertLines(to + 1, text);
      return toLine(to + text.length);
    }
    if (is("join", 1)) {
      this.join(lines[0], Math.max(2, lines[1] - lines[0] + 1), !bang);
      return this.moveTo(this.firstNonBlank(lines[0]));
    }
    if (/^[<>]+$/.test(name)) {
      this.shift({ a: { row: lines[0], col: 0 }, b: { row: lines[1], col: 0 }, kind: "line" }, name[0] === ">" ? 1 : -1,
        name.length);
      return this.moveTo(this.firstNonBlank(lines[1]));
    }
    if (is("undo", 1)) return this.undo(1);
    if (is("redo", 3)) return this.undo(1, true);
    this.fail(`E492: Not an editor command: ${text}`);
  }

  /** Parse the range at the start of an Ex command, such as %, 3,5, .,$, or '<,'>. */
  private exRange(text: string): { rows?: [number, number]; rest: string } {
    if (text.startsWith("%")) return { rows: [0, this.lines.length - 1], rest: text.slice(1).trimStart() };
    const rows: number[] = [];
    let rest = text;
    for (;;) {
      const addr = this.exAddress(rest);
      if (!addr) break;
      rows.push(addr.row);
      rest = addr.rest.trimStart();
      if (rest[0] !== "," && rest[0] !== ";") break;
      if (rest[0] === ";") this.moveTo({ row: Math.max(0, Math.min(addr.row, this.lines.length - 1)), col: 0 });
      rest = rest.slice(1).trimStart();
      if (!this.exAddress(rest)) rows.push(this.row);
    }
    if (!rows.length) return { rest };
    return { rows: [rows.at(-2) ?? rows[0], rows.at(-1)!], rest };
  }

  private exAddress(text: string): { row: number; rest: string } | null {
    let row: number;
    let rest = text;
    let m: RegExpExecArray | null;
    if ((m = /^\d+/.exec(rest))) row = Number(m[0]) - 1;
    else if ((m = /^\./.exec(rest))) row = this.row;
    else if ((m = /^\$/.exec(rest))) row = this.lines.length - 1;
    else if ((m = /^'(.)/.exec(rest))) {
      const mark = this.mark(m[1]);
      if (!mark) throw new Error("E20: Mark not set");
      row = mark.row;
    } else if ((m = /^([/?])((?:\\.|(?!\1).)*)\1?/.exec(rest))) {
      const pattern = m[2] || this.session.search?.pattern || "";
      const back = m[1] === "?";
      const found = this.findMatch(pattern, back, back ? { row: this.row, col: 0 } : this.end(this.row));
      if (!found) throw new Error(`E486: Pattern not found: ${pattern}`);
      row = found.a.row;
    } else if (/^[+-]/.test(rest)) {
      row = this.row;
      m = /^/.exec(rest)!;
    } else return null;
    rest = rest.slice(m[0].length);
    while ((m = /^\s*([+-])(\d*)/.exec(rest))) {
      row += (m[1] === "+" ? 1 : -1) * (m[2] ? Number(m[2]) : 1);
      rest = rest.slice(m[0].length);
    }
    return { row, rest };
  }

  /** :s/pattern/replacement/flags. In the replacement, & is the match, \1 to \9 are groups, and \r breaks the
   * line. & and :s with only flags repeat the last substitution. */
  private substitute(rows: [number, number], arg: string, repeat?: string) {
    let pattern: string;
    let replacement: string;
    let flags: string;
    const delim = arg[0];
    if (repeat === undefined && delim && !/[\w\s\\"|]/.test(delim)) {
      const parts: string[] = [];
      let i = 1;
      let part = "";
      for (; i < arg.length && parts.length < 2; i++) {
        if (arg[i] === "\\" && i + 1 < arg.length) part += arg[i] + arg[++i];
        else if (arg[i] === delim) {
          parts.push(part);
          part = "";
        } else part += arg[i];
      }
      if (parts.length < 2) {
        parts.push(part);
        i = arg.length;
      }
      [pattern, replacement = ""] = parts;
      flags = arg.slice(i);
      pattern ||= this.session.search?.pattern ?? "";
      if (!pattern) return this.fail("E35: No previous regular expression");
      this.session.substitute = { pattern, replacement };
      this.session.search = { pattern, backward: false };
      this.hlsearch = true;
    } else {
      const prev = this.session.substitute;
      if (!prev) return this.fail("E35: No previous regular expression");
      ({ pattern, replacement } = prev);
      if (repeat?.startsWith("r")) pattern = this.session.search?.pattern ?? pattern;
      flags = (repeat ?? arg).replace(/^[&r]/, "");
    }
    const matcher = this.regex(pattern, (flags.includes("g") ? "g" : "") + (flags.includes("i") ? "i" : ""));
    if (!matcher) return this.fail(`E486: Invalid pattern: ${pattern}`);
    let changed = 0;
    let count = 0;
    let lastRow = -1;
    let end = rows[1];
    for (let row = rows[0]; row <= end; row++) {
      const line = this.lines[row];
      matcher.lastIndex = 0;
      if (!matcher.test(line)) continue;
      matcher.lastIndex = 0;
      const out = line.replace(matcher, (...args: unknown[]) => {
        count++;
        // The match and its groups come before the match's offset, the only number.
        const groups = args.slice(0, args.findIndex((a) => typeof a === "number")) as string[];
        return this.expandReplacement(replacement, groups);
      });
      const added = out.split("\n").length - 1;
      this.splice({ row, col: 0 }, this.end(row), out);
      changed++;
      row += added;
      end += added;
      lastRow = row;
    }
    if (!count) return flags.includes("e") ? undefined : this.fail(`E486: Pattern not found: ${pattern}`);
    this.moveTo(this.firstNonBlank(lastRow));
    const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    if (changed > 2 || count > 2) this.say(`${plural(count, "substitution")} on ${plural(changed, "line")}`);
  }

  /** Expand a :s replacement for one match. `groups[0]` is the whole match. */
  private expandReplacement(replacement: string, groups: (string | undefined)[]): string {
    let out = "";
    let oneCase: "u" | "l" | undefined;
    let allCase: "U" | "L" | undefined;
    const add = (text: string) => {
      for (const ch of text) {
        let c = allCase === "U" ? ch.toUpperCase() : allCase === "L" ? ch.toLowerCase() : ch;
        if (oneCase) {
          c = oneCase === "u" ? c.toUpperCase() : c.toLowerCase();
          oneCase = undefined;
        }
        out += c;
      }
    };
    for (let i = 0; i < replacement.length; i++) {
      const ch = replacement[i];
      if (ch === "&") add(groups[0] ?? "");
      else if (ch === "\\" && i + 1 < replacement.length) {
        const next = replacement[++i];
        if (/[0-9]/.test(next)) add(groups[Number(next)] ?? "");
        else if (next === "r" || next === "n") out += "\n";
        else if (next === "t") out += "\t";
        else if (next === "u" || next === "l") oneCase = next;
        else if (next === "U" || next === "L") allCase = next;
        else if (next === "e" || next === "E") allCase = undefined;
        else add(next);
      } else add(ch);
    }
    return out;
  }

  /** :normal keys, run on each line of the range from its first column, or once at the cursor. */
  private normalCommand(rows: [number, number] | undefined, arg: string) {
    const inputs = keys(arg);
    const run = () => {
      this.run(inputs);
      if (this.mode !== "normal") this.press("<Esc>");
      this.cmdline = undefined;
      this.pending = [];
      this.failed = false;
    };
    if (!rows) return run();
    const marks = this.markRows(rows[0], rows[1]);
    for (const name of marks) {
      const row = this.marks.get(name)?.row;
      this.marks.delete(name);
      if (row === undefined || row >= this.lines.length) continue;
      this.moveTo({ row, col: 0 });
      run();
    }
  }

  /** :g/pattern/command runs the command on each matching line, and :v on each line that doesn't match. */
  private global(rows: [number, number], arg: string, invert: boolean) {
    const delim = arg[0];
    if (!delim || /[\w\s\\"|]/.test(delim)) return this.fail("E146: Regular expressions can't be delimited by letters");
    const typed = this.searchPattern(arg.slice(1), delim);
    const pattern = typed || this.session.search?.pattern || "";
    const command = arg.slice(typed.length + 2).trim() || "p";
    const re = this.regex(pattern);
    if (!re) return this.fail(`E486: Invalid pattern: ${pattern}`);
    this.session.search = { pattern, backward: false };
    const all = this.markRows(rows[0], rows[1]);
    const names = all.filter((name) => re.test(this.lines[this.marks.get(name)!.row]) !== invert);
    for (const name of all) if (!names.includes(name)) this.marks.delete(name);
    if (!names.length) return this.fail(`E486: Pattern not found: ${pattern}`);
    for (const name of names) {
      const row = this.marks.get(name)?.row;
      this.marks.delete(name);
      if (row === undefined || row >= this.lines.length) continue;
      this.moveTo({ row, col: 0 });
      if (command !== "p") this.ex(command);
    }
  }

  /** Mark each row so it can be found again after earlier commands add or remove lines. Deleted rows are dropped. */
  private markRows(first: number, last: number): string[] {
    const names: string[] = [];
    for (let row = first; row <= last; row++) {
      const name = `\0${row}`;
      this.marks.set(name, { row, col: 0 });
      names.push(name);
    }
    return names;
  }

  // ---------- Scrolling ----------

  private so() {
    return Math.min(SCROLLOFF, Math.floor((this.height - 1) / 2));
  }

  /** Move the cursor as little as possible to keep it in view, with context lines, after the view scrolls. */
  private keepInView() {
    const total = this.lines.length;
    const bottom = this.top + this.height - 1;
    const lo = this.top === 0 ? 0 : Math.min(this.top + this.so(), total - 1);
    const hi = bottom >= total - 1 ? total - 1 : Math.max(this.top, bottom - this.so());
    const row = Math.max(lo, Math.min(hi, this.row));
    if (row !== this.row) this.moveTo({ row, col: this.colFor(row) }, true);
  }

  /** Ctrl-E and Ctrl-Y scroll by lines. The cursor moves only to stay in view. */
  private scrollLines(n: number) {
    const top = Math.max(0, Math.min(this.lines.length - 1, this.top + n));
    if (top === this.top) return this.fail();
    this.top = top;
    this.keepInView();
  }

  /** Ctrl-D and Ctrl-U scroll the view and the cursor by half a view, or by the last count given. */
  private scrollHalf(dir: number, count: number) {
    if (count) this.scrollBy = count;
    const n = this.scrollBy || Math.max(1, Math.floor(this.height / 2));
    const last = this.lines.length - 1;
    if (dir > 0 ? this.row === last : this.row === 0) return this.fail();
    this.top = dir > 0 ? Math.max(this.top, Math.min(this.top + n, Math.max(0, this.lines.length - this.height)))
      : Math.max(0, this.top - n);
    const row = Math.max(0, Math.min(last, this.row + dir * n));
    this.moveTo({ row, col: this.colFor(row) }, true);
    this.keepInView();
  }

  /** Ctrl-F and Ctrl-B scroll by pages, keeping two lines of the old page in view. */
  private scrollPage(n: number) {
    const total = this.lines.length;
    if (n > 0 ? this.top >= total - 1 : this.top === 0) return this.fail();
    this.top = Math.max(0, Math.min(total - 1, this.top + n * Math.max(1, this.height - 2)));
    this.keepInView();
  }

  /** zt, zz, and zb put the cursor line at the top, middle, or bottom of the view. */
  private scrollCursor(key: string, count: number) {
    if (count) this.moveTo({ row: Math.min(count - 1, this.lines.length - 1), col: this.colFor(count - 1) }, true);
    const row = this.row;
    if (key === "zt" || key === "z<CR>") this.top = Math.max(0, row - this.so());
    else if (key === "zz" || key === "z.") this.top = Math.max(0, row - Math.floor((this.height - 1) / 2));
    else this.top = Math.max(0, row - this.height + 1 + this.so());
    if (key === "z<CR>" || key === "z." || key === "z-") this.moveTo(this.firstNonBlank(row));
  }

  // ---------- Jumps, macros, and repeating ----------

  /** Ctrl-O and Ctrl-I go back and forth through the places jumps started from. */
  private jump(n: number) {
    if (this.jumpAt === this.jumps.length && n < 0) {
      this.addJump(this.cursor());
      this.jumpAt = this.jumps.length - 1;
    }
    const to = this.jumpAt + n;
    if (to < 0 || to >= this.jumps.length) return this.fail();
    this.jumpAt = to;
    const p = this.jumps[to];
    this.moveTo({ row: Math.min(p.row, this.lines.length - 1), col: p.col });
  }

  private addJump(p: Pos) {
    this.jumps = this.jumps.filter((q) => q.row !== p.row);
    this.jumps.push(p);
    if (this.jumps.length > 100) this.jumps.shift();
  }

  private stopRecording() {
    const { register, keys: typed } = this.recording!;
    this.recording = undefined;
    typed.pop(); // the q that stopped recording
    const name = register.toLowerCase();
    const old = register !== name ? this.session.registers.get(name) : undefined;
    const all = old ? [...(old.keys ?? textKeys(old.text)), ...typed] : typed;
    this.session.registers.set(name, { text: notation(all), kind: "char", keys: all });
    this.recorded = name;
  }

  /** @x runs register x as keys. @@ runs the last register again, and @: the last command line. */
  private macro(name: string, count: number) {
    if (name === "@") {
      if (!this.executed) return this.fail("E748: No previously used register");
      name = this.executed;
    }
    if (name === ":") {
      const last = this.session.history[":"].at(-1);
      if (!last) return this.fail("E30: No previous command line");
      for (let n = 0; n < count && !this.failed; n++) this.ex(last);
      return;
    }
    const reg = this.read(name);
    if (!reg) return this.fail();
    this.executed = name;
    const inputs = reg.keys ?? textKeys(reg.kind === "line" ? reg.text + "\n" : reg.text);
    for (let n = 0; n < count && !this.failed; n++) this.run(inputs);
  }

  /** .: repeat the last change. A count replaces the change's own count. */
  private repeat(count: number) {
    const change = this.session.change;
    if (!change) return this.fail();
    let n = count || change.count;
    if (change.lines) n = Math.min(n, this.lines.length - this.row);
    this.run(n ? [...String(n), ...change.keys] : change.keys);
    // The replay records itself as the last change. A Visual change stays one, with its own count of lines.
    if (change.lines && !count) this.session.change = change;
  }

  // ---------- Surround ----------

  /** ds, cs, ys, and yss, as the vim-surround plugin maps them. */
  private parseSurround(op: string, take: () => string, counted: () => [number, string], count: number,
    parsed: (run: () => void, flags: { change?: boolean; count?: number }) => Parsed): Parsed | null {
    if (op === "d") {
      const target = take();
      return parsed(() => this.surround(target, null), { change: true, count });
    }
    if (op === "c") {
      const target = take();
      const replacement = take();
      return parsed(() => this.surround(target, replacement), { change: true, count });
    }
    const [n, k] = counted();
    const total = times(count, n);
    let object: string | undefined;
    let motion: Motion | undefined;
    if (k === "s") object = "line";
    else if (k === "i" || k === "a") object = k + take();
    else {
      motion = this.motion(k === "g" ? k + take() : k, take, "y");
      if (!motion) return null;
    }
    const ch = take();
    return parsed(() => {
      let r: Range | null;
      if (object === "line") {
        const last = Math.min(this.row + (total || 1) - 1, this.lines.length - 1);
        r = { a: { row: this.row, col: indentOf(this.lines[this.row]) }, b: this.end(last), kind: "char" };
      } else if (object) r = this.object(object, total || 1);
      else {
        const t = motion!(total);
        r = t && this.targetRange(t);
        if (r?.kind === "char") r = this.adjust(r, "y");
      }
      if (!r) return this.fail();
      this.addSurround(r, ch, true);
    }, { change: true, count: total });
  }

  /** The delimiters a surround character stands for. Opening brackets add a space inside. */
  private pair(ch: string): [string, string] | undefined {
    const brackets: Record<string, [string, string]> = {
      b: ["(", ")"], ")": ["(", ")"], "(": ["( ", " )"], B: ["{", "}"], "}": ["{", "}"], "{": ["{ ", " }"],
      r: ["[", "]"], "]": ["[", "]"], "[": ["[ ", " ]"], a: ["<", ">"], ">": ["<", ">"],
    };
    if (brackets[ch]) return brackets[ch];
    return special(ch) || /[\p{L}\p{N}\s<]/u.test(ch) ? undefined : [ch, ch];
  }

  /** ds and cs: delete the delimiters around the cursor, or change them. ds( also drops the spaces inside. */
  private surround(target: string, replacement: string | null) {
    const open = BRACKETS[target];
    const next = replacement === null ? ["", ""] : this.pair(replacement);
    if (!next || (!open && !this.pair(target))) return this.fail();
    let outer: Range | null;
    let inner: Range | null;
    if (open) {
      outer = this.blockObject(open, true, 1);
      inner = outer && { a: { ...outer.a }, b: { row: outer.b.row, col: outer.b.col - 1 }, kind: "char" };
      if (inner) this.incl(inner.a);
    } else {
      inner = this.quoteObject(target, false, 1);
      outer = inner && { a: { row: inner.a.row, col: inner.a.col - 1 }, b: { row: inner.b.row, col: inner.b.col + 1 },
        kind: "char" };
    }
    if (!outer || !inner) return this.fail();
    let text = this.between(inner.a, less(inner.b, inner.a) ? inner.a : inner.b);
    if ("([{<".includes(target)) text = text.replace(/^[ \t]+|[ \t]+$/g, "");
    this.splice(outer.a, outer.b, next[0] + text + next[1]);
    this.moveTo(outer.a);
  }

  /** Surround a range. Lines get the delimiters on lines of their own. With `outside`, as for ys, blanks at
   * the end of the text stay outside the delimiters. */
  private addSurround(r: Range, ch: string, outside = false) {
    const pair = this.pair(ch);
    if (!pair) return this.fail();
    if (r.kind === "line") {
      this.insertLines(r.b.row + 1, [pair[1].trim()]);
      this.insertLines(r.a.row, [pair[0].trim()]);
      return this.moveTo(this.firstNonBlank(r.a.row));
    }
    const text = this.rangeText(r);
    const blanks = outside ? /[ \t]*$/.exec(text)![0] : "";
    this.splice(r.a, r.b, pair[0] + text.slice(0, text.length - blanks.length) + pair[1] + blanks);
    this.moveTo(r.a);
  }

  private targetRange(t: Target): Range {
    const [a, b] = order(this.cursor(), t.pos);
    if (t.kind === "line") return { a: { row: a.row, col: 0 }, b: { row: b.row, col: 0 }, kind: "line", start: a };
    const line = this.lines[b.row];
    const incl = t.kind === "incl";
    return { a, b: incl ? { row: b.row, col: Math.min(after(line, b.col), line.length) } : b, kind: "char", incl };
  }
}

/** Key notation for keys, as a register shows a recorded macro. */
const notation = (inputs: Input[]) =>
  inputs.map((k) => (typeof k !== "string" ? k.paste : k === "<" ? "<lt>" : k)).join("");

/** Surround targets for each bracket: b for (), B for {}, r for [], and a for <>. */
const BRACKETS: Record<string, string> = {
  b: "(", "(": "(", ")": "(", B: "{", "{": "{", "}": "{", r: "[", "[": "[", "]": "[", a: "<", "<": "<", ">": "<",
};
const CONTROL: Record<string, string> = {
  "\x1b": "<Esc>", "\r": "<CR>", "\n": "\n", "\t": "<Tab>", "\x7f": "<BS>", "\b": "<BS>",
};
/** The keys in a register's text, where control characters stand for keys, as in a macro yanked from text. */
const textKeys = (text: string): Input[] =>
  keys(text.replace(/[\x00-\x1f\x7f]/g, (c) => CONTROL[c] ?? `<C-${String.fromCharCode(c.charCodeAt(0) + 96)}>`));

interface Parsed { run: () => void; count: number; keys: string[]; register?: string; change?: boolean }
const VISUAL: Record<string, Mode> = { v: "visual", V: "vline", "<C-v>": "vblock" };
