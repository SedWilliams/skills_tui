/**
 * Text roles, ported from Claude Desktop's type system (the `--cds-font-*` tokens in its app bundle).
 *
 * The desktop app sets each role by typeface, size, weight, and tone. A terminal draws every role in one
 * monospace font at one size, so each role here uses what a terminal has: bold, faint, and color.
 * These desktop rules carry over:
 *
 * - Weight stays light. Body text is 400 and headings stop at 580, so bold marks titles and headings only.
 *   Focus and selection show through color and inverse, not weight.
 * - Headings are the same size as body text and differ by weight alone. They keep the text color.
 * - Secondary text is the primary text color at 57% opacity, not a separate gray. Faint does the same.
 * - The accent marks state you can act on: focus, selection, marks, and chosen options.
 * - Italic is for emphasis only, so no role uses it.
 */
import type { TextProps } from "ink";

/** The one accent color. A named color, so it follows the terminal theme. */
export const ACCENT = "cyan";

type Role = Pick<TextProps, "bold" | "dimColor" | "color">;

export const TYPE = {
  /** The app name. Desktop: page title, 24px at 580. */
  title: { bold: true },
  /** Markdown headings, the focused panel's title, and section labels. Desktop: heading, 15px at 580. */
  heading: { bold: true },
  /** Skill names, values, SKILL.md prose, and key names. Desktop: body, 14px at 400. */
  body: {},
  /** Labels, hints, list descriptions, paths, counts, borders, and rules. Desktop: text-secondary. */
  secondary: { dimColor: true },
  /** Focus, selection, marks, and chosen options. */
  accent: { color: ACCENT },
  /** Code in a SKILL.md. Desktop sets code in a mono face. Here every role is mono, so color marks code. */
  code: { color: "green" },
} satisfies Record<string, Role>;
