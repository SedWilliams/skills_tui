import cliTruncate from "cli-truncate";
import { describe, expect, it } from "vitest";
import wrapAnsi from "wrap-ansi";
import { truncate, wrap } from "./text.js";

const TEXTS = ["", "one two", "  x    y ", "abc de", "ab cde", "• a bullet", "│ quoted text", "xyzzy", "a verylongword", "a\tb",
  "a\r\nb", "cafe\u0301", "中 🐾", "\x1b[31mred\x1b[0m"];

/** Fixed samples, then every short mix of letters and spaces, then longer random ones. */
function* samples(): Generator<string> {
  yield* TEXTS;
  for (let length = 1; length <= 9; length++) {
    for (let bits = 0; bits < 2 ** length; bits++) {
      yield bits.toString(2).padStart(length, "0").replaceAll("0", "x").replaceAll("1", " ");
    }
  }
  let seed = 256;
  const next = (n: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  for (let i = 0; i < 1500; i++) yield Array.from({ length: next(90) }, () => "abcdé•│-     中"[next(i % 9 ? 14 : 15)]).join("");
}

describe("text layout", () => {
  it("wraps exactly where wrap-ansi does", () => {
    for (const text of samples()) {
      for (const columns of text.length < 12 ? [1, 2, 3, 4, 5, 8, 12] : [3, 7, 10, 24, 41]) {
        expect(wrap(text, columns), JSON.stringify([text, columns])).toEqual(wrapAnsi(text, columns, { hard: true, trim: false }).split("\n"));
      }
    }
    expect(wrap("hello", 0)).toEqual([]);
  });

  it("truncates exactly as cli-truncate does", () => {
    for (const text of samples()) {
      for (const position of ["end", "start", "middle"] as const) {
        for (const columns of [1, 2, 3, 6, 11, 40]) {
          expect(truncate(text, columns, position), JSON.stringify([text, columns, position])).toBe(cliTruncate(text, columns, { position }));
        }
      }
    }
    expect(truncate("hello", 0)).toBe("");
  });
});
