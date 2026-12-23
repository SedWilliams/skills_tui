// Text layout helpers. Ink wraps text on its own, but scrolling needs exact line counts.
import * as os from "node:os";
import * as path from "node:path";
import cliTruncate from "cli-truncate";
import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";
import { NARROW } from "./fast/narrow.js";

export type Tone = "h1" | "h2" | "h3" | "code" | "fence" | "quote" | "rule" | "plain";
export interface Line {
  text: string;
  tone: Tone;
}

export const width = stringWidth;

/** Text where every character takes one cell, so its length is its width. */
const narrow = new RegExp(`^[${NARROW}]*$`);

export function truncate(text: string, columns: number, position: "end" | "start" | "middle" = "end"): string {
  if (columns <= 0) return "";
  if (!Number.isInteger(columns) || !narrow.test(text)) return cliTruncate(text, columns, { position });
  if (text.length <= columns) return text;
  const kept = columns - 1;
  const left = position === "end" ? kept : position === "start" || !kept ? 0 : Math.floor(columns / 2);
  return `${text.slice(0, left)}…${text.slice(text.length - (kept - left))}`;
}

export function pad(text: string, columns: number): string {
  const fitted = truncate(text, columns);
  return fitted + " ".repeat(Math.max(0, columns - stringWidth(fitted)));
}

export function wrap(text: string, columns: number): string[] {
  if (columns <= 0) return [];
  if (Number.isInteger(columns) && narrow.test(text)) {
    // Break where wrap-ansi does with trim off: at a full row before a space, else after the row's last space.
    const rows: string[] = [];
    let start = 0;
    while (text.length - start > columns) {
      const full = start + columns;
      const end = text[full] === " " ? full : text.lastIndexOf(" ", full - 1) + 1;
      if (end <= start) break; // A word longer than a row needs wrap-ansi.
      rows.push(text.slice(start, end));
      start = end;
    }
    if (text.length - start <= columns) return [...rows, text.slice(start)];
  }
  return wrapAnsi(text, columns, { hard: true, trim: false }).split("\n");
}

/** Wrap with the continuation lines indented, for "label  value" rows. */
export function hang(text: string, columns: number, indent: number): string[] {
  const [first, ...rest] = wrap(text, columns);
  return [first ?? "", ...rest.flatMap((line) => wrap(line.trimStart(), columns - indent)
    .map((part) => " ".repeat(indent) + part))];
}

/** Wrap a filesystem path at separators where possible. */
export function wrapPath(p: string, columns: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const part of p.split(/(?<=\/)/)) {
    if (line && stringWidth(line + part) > columns) {
      lines.push(...wrap(line, columns));
      line = "";
    }
    line += part;
  }
  return [...lines, ...wrap(line, columns)];
}

/** Return SKILL.md without its frontmatter, which the detail header already shows. */
export function body(text: string): string {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
    if (end !== -1) return lines.slice(end + 1).join("\n").trim();
  }
  return text;
}

export function short(p: string): string {
  const home = os.homedir();
  return p === home ? "~" : p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

/** A light Markdown pass: enough structure to read a skill, without hiding its source. */
export function markdown(text: string, columns: number): Line[] {
  const out: Line[] = [];
  const add = (tone: Tone, ...texts: string[]) => out.push(...texts.map((t) => ({ text: t, tone })));
  let fenced = false;
  for (const raw of text.replaceAll("\t", "    ").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      add("fence", truncate(raw, columns));
      continue;
    }
    if (fenced) {
      add("code", ...wrap(raw, columns));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(raw);
    if (heading) {
      const level = heading[1].length;
      if (out.length && out[out.length - 1].text !== "") add("plain", "");
      add(level === 1 ? "h1" : level === 2 ? "h2" : "h3", ...wrap(heading[2], columns));
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) {
      add("rule", "─".repeat(columns));
    } else if (/^\s*>/.test(raw)) {
      add("quote", ...wrap(raw.replace(/^\s*>\s?/, "│ "), columns));
    } else if (bullet) {
      add("plain", ...hang(`${bullet[1]}• ${bullet[2]}`, columns, bullet[1].length + 2));
    } else {
      add("plain", ...wrap(raw, columns));
    }
  }
  return out;
}

/** Keep a cursor visible inside a scrolled window of `rows` lines. */
export function follow(top: number, cursor: number, rows: number, total: number): number {
  if (cursor < top) top = cursor;
  if (cursor >= top + rows) top = cursor - rows + 1;
  return Math.max(0, Math.min(top, Math.max(0, total - rows)));
}
