// Replaces @alcalzone/ansi-tokenize in the bundle. Ink splits each line into styled characters and joins them again.
import {
  ansiCodesToString, diffAnsiCodes, tokenize as tokenizeAny,
  type AnsiCode, type StyledChar, type Token,
} from "@alcalzone/ansi-tokenize";
import { NARROW } from "./narrow.js";

export * from "@alcalzone/ansi-tokenize";

/** Narrow text and line breaks, styled only with the codes chalk writes for text styles and the 16 named colors. */
const simple = new RegExp(`^(?:[${NARROW}\\n]|\\x1B\\[(?:[1-4]|[7-9]|2[2-4]|2[7-9]|[349][0-7]|10[0-7]|[34]9)m)*$`);

/** The code that ends a style matched by `simple`. An end code ends itself. */
function endOf(code: string): string {
  const n = Number(code.slice(2, -1));
  const end = n === 1 ? 22 : n < 10 ? n + 20 : n < 30 ? n : n < 40 || (n >= 90 && n < 100) ? 39 : 49;
  return `\x1B[${end}m`;
}

const chars = new Map<string, Token>();
const codes = new Map<string, Token>();

function memo(cache: Map<string, Token>, key: string, create: () => Token): Token {
  let token = cache.get(key);
  if (!token) cache.set(key, token = create());
  return token;
}

export function tokenize(text: string, endChar?: number): Token[] {
  if (endChar !== undefined || !simple.test(text)) return tokenizeAny(text, endChar);
  const tokens: Token[] = [];
  for (let i = 0; i < text.length; i++) {
    const value = text[i];
    if (value !== "\x1B") {
      tokens.push(memo(chars, value, () => ({ type: "char", value, fullWidth: false })));
      continue;
    }
    const end = text.indexOf("m", i);
    const code = text.slice(i, end + 1);
    tokens.push(memo(codes, code, () => ({ type: "ansi", code, endCode: endOf(code) })));
    i = end;
  }
  return tokens;
}

const sameStyles = (a: AnsiCode[], b: AnsiCode[]) =>
  a === b || (a.length === b.length && a.every((style, i) => style.code === b[i].code && style.endCode === b[i].endCode));

export function styledCharsToString(line: StyledChar[]): string {
  let text = "";
  let styles: AnsiCode[] = [];
  for (const char of line) {
    // Most neighbors share a style, and comparing is much cheaper than building an empty difference.
    if (!sameStyles(styles, char.styles)) {
      text += ansiCodesToString(styles.length ? diffAnsiCodes(styles, char.styles) : char.styles);
      styles = char.styles;
    }
    text += char.value;
  }
  return styles.length ? text + ansiCodesToString(diffAnsiCodes(styles, [])) : text;
}
