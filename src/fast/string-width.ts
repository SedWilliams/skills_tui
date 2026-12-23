// Replaces string-width in the bundle. Ink measures every string on the screen again for each frame.
import stringWidth, { type Options } from "string-width";
import { NARROW } from "./narrow.js";

const narrow = new RegExp(`^[${NARROW}]*$`);
const style = /\x1B\[[\d;]*m/g;
const widths = new Map<string, number>();

export default function fastStringWidth(text: string, options?: Options): number {
  if (typeof text !== "string") return 0;
  if (options?.ambiguousIsNarrow !== false && narrow.test(text)) return text.length;
  if (options) return stringWidth(text, options);
  let width = widths.get(text);
  if (width === undefined) {
    if (widths.size >= 4096) widths.clear();
    const plain = text.replace(style, "");
    width = narrow.test(plain) ? plain.length : stringWidth(text);
    widths.set(text, width);
  }
  return width;
}
