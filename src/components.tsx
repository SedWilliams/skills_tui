import { Box, Text, useInput, usePaste, type Key } from "ink";
import { useReducer, useRef, useState, type ReactNode } from "react";
import { pad, truncate, width as textWidth } from "./text.js";
import { ACCENT, TYPE } from "./type.js";
import { Vim, fit, newSession, type Mode } from "./vim.js";

/**
 * A rounded box with its title set into the top border. Focus colors the border with the accent and sets the
 * title as a heading. Without focus, the border and title are secondary.
 */
export function Panel(props: {
  title: string; width: number; height?: number; focused?: boolean; right?: string; children: ReactNode;
}) {
  const { title, width, height, focused = false, right = "" } = props;
  const border = focused ? TYPE.accent : TYPE.secondary;
  const rightW = right ? textWidth(right) + 3 : 0;
  const label = truncate(title, Math.max(0, width - 6 - rightW));
  const fill = Math.max(0, width - 5 - textWidth(label) - rightW);
  return (
    <Box flexDirection="column" width={width} height={height} flexShrink={0}>
      <Text>
        <Text {...border}>╭─ </Text>
        <Text {...(focused ? TYPE.heading : TYPE.secondary)}>{label}</Text>
        <Text {...border}> {"─".repeat(fill)}</Text>
        {right ? <Text> <Text {...TYPE.secondary}>{right}</Text><Text {...border}> ─</Text></Text> : null}
        <Text {...border}>╮</Text>
      </Text>
      <Box borderStyle="round" borderTop={false} borderColor={focused ? ACCENT : undefined} borderDimColor={!focused}
        flexDirection="column" width={width}
        paddingX={1} overflow="hidden" height={height === undefined ? undefined : height - 1}>
        {props.children}
      </Box>
    </Box>
  );
}

export type Hint = [key: string, label: string, enabled?: boolean];

const hintText = (hints: Hint[]) => hints.map(([k, l]) => `${k} ${l}`).join("  ");

/** How many rows the key bar needs: one if every group fits, else one row per group. */
export function keyRows(groups: Hint[][], columns: number): number {
  return textWidth(groups.map(hintText).join("  │  ")) <= columns - 2 ? 1 : groups.length;
}

/** Keys in body text and their labels in secondary, as Claude Desktop shows shortcuts. A disabled key is secondary too. */
export function KeyBar({ groups, width }: { groups: Hint[][]; width: number }) {
  const rows = keyRows(groups, width) === 1 ? [groups] : groups.map((g) => [g]);
  return (
    <Box flexDirection="column" paddingX={1} flexShrink={0}>
      {rows.map((row, r) => (
        <Text key={r} wrap="truncate">
          {row.map((hints, g) => (
            <Text key={g}>
              {g > 0 ? <Text {...TYPE.secondary}>  │  </Text> : null}
              {hints.map(([key, label, enabled = true], i) => (
                <Text key={key}>
                  {i > 0 ? "  " : ""}<Text {...(enabled ? TYPE.body : TYPE.secondary)}>{key}</Text>
                  <Text {...TYPE.secondary}> {label}</Text>
                </Text>
              ))}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}

const printable = (input: string, key: Key) =>
  input !== "" && !key.ctrl && !key.meta && !key.return && !key.tab && !key.escape
  && !key.backspace && !key.delete;

// ---------- Single-line input ----------

type LineState = { value: string; cursor: number };
type LineAction =
  | { type: "insert"; text: string } | { type: "backspace" } | { type: "delete" }
  | { type: "move"; to: (s: LineState) => number } | { type: "clear-before" };

function lineReducer(s: LineState, a: LineAction): LineState {
  switch (a.type) {
    case "insert":
      return { value: s.value.slice(0, s.cursor) + a.text + s.value.slice(s.cursor), cursor: s.cursor + a.text.length };
    case "backspace":
      return s.cursor === 0 ? s : { value: s.value.slice(0, s.cursor - 1) + s.value.slice(s.cursor), cursor: s.cursor - 1 };
    case "delete":
      return { ...s, value: s.value.slice(0, s.cursor) + s.value.slice(s.cursor + 1) };
    case "move":
      return { ...s, cursor: Math.max(0, Math.min(s.value.length, a.to(s))) };
    case "clear-before":
      return { value: s.value.slice(s.cursor), cursor: 0 };
  }
}

/** Uncontrolled: reports changes through onChange. Remount with a new `key` to reset it. */
export function LineInput(props: {
  initial?: string; focused: boolean; placeholder?: string; width: number; onChange: (value: string) => void;
}) {
  const { focused, placeholder = "", width } = props;
  const [state, setState] = useState(() => ({ value: props.initial ?? "", cursor: (props.initial ?? "").length }));
  // Report changes from the key handler, not an effect, so the parent's update lands in the
  // same render as the keystroke. The ref keeps several keys in one input chunk in order.
  const current = useRef(state);
  const dispatch = (action: LineAction) => {
    const next = lineReducer(current.current, action);
    if (next === current.current) return;
    const changed = next.value !== current.current.value;
    current.current = next;
    setState(next);
    if (changed) props.onChange(next.value);
  };

  useInput((input, key) => {
    if (key.leftArrow) dispatch({ type: "move", to: (s) => s.cursor - 1 });
    else if (key.rightArrow) dispatch({ type: "move", to: (s) => s.cursor + 1 });
    else if (key.home || (key.ctrl && input === "a")) dispatch({ type: "move", to: () => 0 });
    else if (key.end || (key.ctrl && input === "e")) dispatch({ type: "move", to: (s) => s.value.length });
    else if (key.backspace) dispatch({ type: "backspace" });
    else if (key.delete || (key.ctrl && input === "d")) dispatch({ type: "delete" });
    else if (key.ctrl && input === "u") dispatch({ type: "clear-before" });
    else if (printable(input, key)) dispatch({ type: "insert", text: input.replace(/[\r\n]+/g, " ") });
  }, { isActive: focused });
  usePaste((text) => dispatch({ type: "insert", text: text.replace(/[\r\n]+/g, " ") }), { isActive: focused });

  if (!state.value && !focused) return <Text {...TYPE.secondary} wrap="truncate">{placeholder}</Text>;
  if (!state.value) {
    return <Text wrap="truncate"><Text inverse>{placeholder[0] ?? " "}</Text><Text {...TYPE.secondary}>{placeholder.slice(1)}</Text></Text>;
  }
  // Scroll horizontally so the cursor stays in view.
  const start = Math.max(0, state.cursor - width + 1);
  const visible = state.value.slice(start, start + width);
  const at = state.cursor - start;
  if (!focused) return <Text wrap="truncate">{visible}</Text>;
  return (
    <Text wrap="truncate">
      {visible.slice(0, at)}<Text inverse>{visible[at] ?? " "}</Text>{visible.slice(at + 1)}
    </Text>
  );
}

// ---------- Multi-line editor ----------

/** Registers, history, and the last search and change, shared by every editor while the app runs, as in Vim. */
const session = newSession();

/** A Vim editor for `text`. The engine changes in place, so call `render` after handing it keys. */
export function useVim(text: string) {
  const [vim] = useState(() => new Vim(text, session));
  const [, render] = useReducer((n: number) => n + 1, 0);
  return [vim, render] as const;
}

const CHARACTER_KEYS: Record<string, string> = { "\r": "<CR>", "\n": "\n", "\t": "<Tab>" };

/**
 * Vim's names for the keys in an Ink key event. Typing faster than the screen redraws can deliver several keys
 * in one event, so text splits into one key per character. Alt with a key arrives as Esc and the key, as it
 * does in a terminal, so Alt+j leaves Insert mode and moves down, as in terminal Vim.
 */
export function vimKeys(input: string, key: Key): string[] {
  if (key.upArrow) return ["<Up>"];
  if (key.downArrow) return ["<Down>"];
  if (key.leftArrow) return ["<Left>"];
  if (key.rightArrow) return ["<Right>"];
  if (key.pageUp) return ["<PageUp>"];
  if (key.pageDown) return ["<PageDown>"];
  if (key.home) return [key.ctrl ? "<C-Home>" : "<Home>"];
  if (key.end) return [key.ctrl ? "<C-End>" : "<End>"];
  if (key.escape) return ["<Esc>"];
  if (key.return) return ["<CR>"];
  if (key.tab) return ["<Tab>"];
  if (key.backspace) return ["<BS>"];
  if (key.delete) return ["<Del>"];
  if (key.ctrl) return input.trim() ? [`<C-${input.toLowerCase()}>`] : [];
  const chars = [...input].map((ch) =>
    CHARACTER_KEYS[ch] ?? (ch < " " ? `<C-${String.fromCharCode(ch.charCodeAt(0) + 96)}>` : ch));
  return key.meta ? ["<Esc>", ...chars] : chars;
}

type Look = "text" | "match" | "current" | "selected" | "cursor";

/**
 * One line's visible columns in runs of the same highlight. A cell past the line's end shows a cursor or a
 * selection reaching there.
 */
function runs(vim: Vim, row: number, left: number, columns: number, focused: boolean): ReactNode[] {
  const line = vim.lines[row];
  const end = Math.min(left + columns, line.length + 1);
  const looks: Look[] = Array.from({ length: Math.max(0, end - left) }, () => "text");
  const mark = (from: number, to: number, look: Look) => {
    for (let c = Math.max(from, left); c < Math.min(to, end); c++) looks[c - left] = look;
  };
  for (const [a, b] of vim.matches(row)) mark(a, b, "match");
  const { preview } = vim;
  if (preview?.a.row === row) mark(preview.a.col, preview.b.row === row ? preview.b.col : line.length, "current");
  const selection = vim.selection(row);
  if (selection) mark(selection[0], selection[1], "selected");
  if (focused && row === vim.row && !vim.cmdline) {
    mark(vim.col, vim.col + ((line.codePointAt(vim.col) ?? 0) > 0xffff ? 2 : 1), "cursor");
  }
  const out: ReactNode[] = [];
  for (let i = 0; i < looks.length;) {
    let j = i + 1;
    while (j < looks.length && looks[j] === looks[i]) j++;
    const look = looks[i];
    // Tabs show as one space, so each column of the line stays one cell wide.
    const past = left + j > line.length && look !== "text" ? " " : "";
    const text = line.slice(left + i, left + j).replaceAll("\t", " ") + past;
    if (look === "text") out.push(text);
    else if (look === "match") out.push(<Text key={i} backgroundColor="yellow" color="black">{text}</Text>);
    else if (look === "cursor" && vim.visual()) out.push(<Text key={i} inverse color={ACCENT}>{text}</Text>);
    else out.push(<Text key={i} inverse>{text}</Text>);
    i = j;
  }
  return out;
}

/**
 * The editor's text. Line numbers count from the cursor line, as with Vim's number and relativenumber, so
 * counts such as 5j are easy to read off. Long lines scroll sideways to keep the cursor in view.
 */
export function EditorView({ vim, width, height, focused }: {
  vim: Vim; width: number; height: number; focused: boolean;
}) {
  const left = useRef(0);
  const digits = String(vim.lines.length).length;
  const columns = Math.max(1, width - digits - 2);
  const target = vim.preview?.a ?? vim.cursor();
  const top = fit(vim.top, target.row, height, vim.lines.length);
  if (target.col < left.current) left.current = target.col;
  else if (target.col >= left.current + columns) left.current = target.col - columns + 1;
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      {vim.lines.slice(top, top + height).map((_, i) => {
        const row = top + i;
        const here = row === vim.row;
        const number = here ? String(row + 1).padEnd(digits) : String(Math.abs(row - vim.row)).padStart(digits);
        return (
          <Text key={row} wrap="truncate">
            <Text {...(here ? TYPE.accent : TYPE.secondary)}>{number}  </Text>
            {runs(vim, row, left.current, columns, focused)}
          </Text>
        );
      })}
    </Box>
  );
}

const MODES: Partial<Record<Mode, string>> = {
  insert: "-- INSERT --", replace: "-- REPLACE --", visual: "-- VISUAL --", vline: "-- VISUAL LINE --",
  vblock: "-- VISUAL BLOCK --",
};

/**
 * Vim's last line. On the left, the command being typed, a message, or the mode. On the right, the keys of an
 * unfinished command or the size of the selection, then the cursor's line and column and the view's place.
 */
export function VimStatus({ vim, width, height }: { vim: Vim; width: number; height: number }) {
  const total = vim.lines.length;
  const top = fit(vim.top, vim.preview?.a.row ?? vim.row, height, total);
  const below = total - top - height;
  const place = below <= 0 ? (top === 0 ? "All" : "Bot")
    : top === 0 ? "Top" : `${Math.floor((top * 100) / (top + below))}%`;
  const ruler = `${vim.row + 1},${vim.lines[vim.row] ? vim.col + 1 : "0-1"}`;
  let size = "";
  if (vim.visual()) {
    const rows = Math.abs(vim.row - vim.anchor.row) + 1;
    const cols = Math.abs(vim.col - vim.anchor.col) + 1;
    size = vim.mode === "vblock" ? `${rows}x${cols}` : String(vim.mode === "visual" && rows === 1 ? cols : rows);
  }
  const right = [vim.pending.join("") || size, pad(ruler, 10) + place].filter(Boolean).join("   ");
  const room = Math.max(0, width - textWidth(right) - 2);
  let status: ReactNode;
  if (vim.cmdline) {
    const typed = vim.cmdline.prompt + vim.cmdline.text;
    status = <Text>{truncate(typed, Math.max(0, room - 1), "start")}<Text inverse> </Text></Text>;
  } else if (vim.message) status = <Text color={vim.error ? "red" : undefined}>{truncate(vim.message, room)}</Text>;
  else {
    const mode = MODES[vim.mode] ?? "";
    const recording = vim.recording ? `recording @${vim.recording.register}` : "";
    status = <Text bold>{truncate(mode + recording, room)}</Text>;
  }
  return (
    <Box flexDirection="row" justifyContent="space-between" width={width} flexShrink={0}>
      <Text wrap="truncate">{status}</Text>
      <Text {...TYPE.secondary} wrap="truncate">{right}</Text>
    </Box>
  );
}
