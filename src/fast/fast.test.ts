import * as tokens from "@alcalzone/ansi-tokenize";
import stringWidth from "string-width";
import { describe, expect, it } from "vitest";
import * as fast from "./ansi-tokenize.js";
import { NARROW } from "./narrow.js";
import { LazySegmenter } from "./segmenter.js";
import fastWidth from "./string-width.js";

/** Repeatable random numbers below `n`. */
function random(seed: number) {
  return (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
}

describe("fast text modules", () => {
  it("treats a character as narrow only if it takes one cell and joins no neighbor", () => {
    const narrow = new RegExp(`[${NARROW}]`);
    const segmenter = new Intl.Segmenter();
    const count = (text: string) => [...segmenter.segment(text)].length;
    const wrong: string[] = [];
    let checked = 0;
    for (let code = 0; code <= 0xffff; code++) {
      const char = String.fromCharCode(code);
      if (!narrow.test(char)) continue;
      checked++;
      const [token] = tokens.tokenize(char);
      if (stringWidth(char) !== 1 || token.type !== "char" || token.fullWidth
          || count(char + char) !== 2 || count(`a${char}─${char}\n${char}`) !== 6) wrong.push(code.toString(16));
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(1500);
  });

  it("matches the replaced packages on styled, wide, and combining text", () => {
    const pieces = ["a", "Z ", "é", "│", "─", "…", "● ", "\n", "\t", "\r\n", "中", "🐾", "👩‍💻", "e\u0301", "▶\uFE0F", "\u200B", "↗",
      ...["", 0, 1, 2, 3, 4, 7, 22, 24, 27, 31, 36, 39, 42, 49, 53, 91, 104, "1;31", "38;5;9", "48;2;1;2;3"].map((n) => `\x1B[${n}m`),
      "\x1B]8;;https://a.b\x07", "\x1B]8;;\x07", "\x1B[2K", "\x1B"];
    const next = random(7);
    for (let i = 0; i < 20_000; i++) {
      // Half the cases use only plain pieces and common styles, so the short paths get as many checks as the rest.
      const from = i % 2 ? pieces : ["a", "Z ", "│", "\n", "\x1B[1m", "\x1B[2m", "\x1B[22m", "\x1B[36m", "\x1B[39m", "\x1B[7m", "\x1B[27m"];
      const text = Array.from({ length: next(12) }, () => from[next(from.length)]).join("");
      for (const options of [undefined, { countAnsiEscapeCodes: true }, { ambiguousIsNarrow: false }]) {
        expect(fastWidth(text, options)).toBe(stringWidth(text, options));
      }
      expect(fast.tokenize(text)).toEqual(tokens.tokenize(text));
      expect(fast.tokenize(text, 3)).toEqual(tokens.tokenize(text, 3));
      const chars = tokens.styledCharsFromTokens(tokens.tokenize(text));
      expect(fast.styledCharsToString(chars)).toBe(tokens.styledCharsToString(chars));
    }
  });

  it("knows the end of every single-number style", () => {
    for (let n = 0; n < 120; n++) {
      const text = `\x1B[${n}ma`;
      expect(fast.tokenize(text)).toEqual(tokens.tokenize(text));
    }
  });

  it("segments text as Intl.Segmenter does", () => {
    const text = "e\u0301 👩‍💻 ok";
    const lazy = new LazySegmenter(undefined, { granularity: "grapheme" });
    expect([...lazy.segment(text)]).toEqual([...new Intl.Segmenter().segment(text)]);
  });
});
