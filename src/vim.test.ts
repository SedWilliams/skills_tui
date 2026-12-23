import { describe, expect, it } from "vitest";
import { Vim, fit, keys, newSession } from "./vim.js";

/** An editor holding `text`, which marks the cursor with |. */
function editor(text: string, session = newSession()) {
  const at = text.indexOf("|");
  const before = text.slice(0, at).split("\n");
  const vim = new Vim(text.slice(0, at) + text.slice(at + 1), session);
  vim.setCursor({ row: before.length - 1, col: before.at(-1)!.length });
  return vim;
}

/** The editor's text with | at the cursor. */
const marked = (vim: Vim) =>
  vim.lines.map((line, row) => (row === vim.row ? line.slice(0, vim.col) + "|" + line.slice(vim.col) : line)).join("\n");

// The text before, the keys, and the text after, with | at the cursor. Neovim 0.12 gave each text after, with
// shiftwidth 2, softtabstop 2, expandtab, and scrolloff 8. The Markdown cases add Neovim's Markdown options and
// vim-commentary, and the surround cases vim-surround.
const CASES: Record<string, [string, string, string][]> = {
  "Motions": [
    ["|foo bar baz", "w", "foo |bar baz"],
    ["|foo bar baz", "3w", "foo bar ba|z"],
    ["|foo.bar(baz)", "w", "foo|.bar(baz)"],
    ["|foo.bar(baz)", "W", "foo.bar(baz|)"],
    ["foo bar |baz", "b", "foo |bar baz"],
    ["foo bar\n  |baz", "b", "foo |bar\n  baz"],
    ["|foo bar", "e", "fo|o bar"],
    ["fo|o bar", "e", "foo ba|r"],
    ["foo |bar", "ge", "fo|o bar"],
    ["|one\n\ntwo", "w", "one\n|\ntwo"],
    ["|one\n\ntwo", "2w", "one\n\n|two"],
    ["|abc", "$", "ab|c"],
    ["|abc\ndef", "2$", "abc\nde|f"],
    ["   ab|c", "0", "|   abc"],
    ["   ab|c", "^", "   |abc"],
    ["|ab  ", "g_", "a|b  "],
    ["|abcdef", "4|", "abc|def"],
    ["|a,b,c", "f,", "a|,b,c"],
    ["|a,b,c", "2f,", "a,b|,c"],
    ["|a,b,c", "t,;", "a,|b,c"],
    ["a,b,|c", "F,", "a,b|,c"],
    ["a,b,|c", "T,,", "a,b,|c"],
    ["|a(b[c]d)e", "%", "a(b[c]d|)e"],
    ["a(b[c]d|)e", "%", "a|(b[c]d)e"],
    ["|a\nb\n\nc", "}", "a\nb\n|\nc"],
    ["a\nb\n\n|c", "{", "a\nb\n|\nc"],
    ["|a\nb", "}", "a\n|b"],
    ["|x\n y\n z", "+", "x\n |y\n z"],
    ["x\n y\n |z", "-", "x\n |y\n z"],
    ["one\ntwo\nth|ree", "gg", "on|e\ntwo\nthree"],
    ["o|ne\ntwo\nthree", "G", "one\ntwo\nt|hree"],
    ["o|ne\ntwo\nthree", "2G", "one\nt|wo\nthree"],
    ["|long line\nab\nlong line", "$jj", "long line\nab\nlong lin|e"],
    ["long l|ine\nab\nlong line", "jj", "long line\nab\nlong l|ine"],
    ["|a b\nc d", "<Space><Space><Space>", "a b\n|c d"],
    ["a b\n|c d", "<BS>", "a |b\nc d"],
    ["|é😀x", "ll", "é😀|x"],
  ],
  "Operators": [
    ["|foo bar baz", "dw", "|bar baz"],
    ["foo |bar", "dw", "foo| "],
    ["foo ba|r\nbaz", "dw", "foo b|a\nbaz"],
    ["|foo\nbar", "dw", "|\nbar"],
    ["|\nfoo", "dw", "|foo"],
    ["|foo bar", "cwnew<Esc>", "ne|w bar"],
    ["fo|o bar", "cwX<Esc>", "fo|X bar"],
    ["foo |  bar", "cwX<Esc>", "foo |Xbar"],
    ["|foo bar", "de", "| bar"],
    ["foo |bar", "db", "|bar"],
    ["foo |bar baz", "d$", "foo| "],
    ["foo |bar baz", "d0", "|bar baz"],
    ["|a\nb\nc", "dj", "|c"],
    ["a\n|b\nc", "dk", "|c"],
    ["a\n|b\nc", "dG", "|a"],
    ["|a\nb\n\nc", "d}", "|\nc"],
    ["a |b\nc\n\nd", "d}", "a| \n\nd"],
    ["|a,b,c", "dt,", "|,b,c"],
    ["|a,b,c", "df,", "|b,c"],
    ["a|(b c)d", "d%", "a|d"],
    ["|foo bar", "yw$p", "foo barfoo| "],
    ["|a\nb", "yjGp", "a\nb\n|a\nb"],
    ["|  a\n  b", ">>", "|    a\n  b"],
    ["|a\nb\nc", "2>>", "|  a\n  b\nc"],
    ["|    a", "<<", "|  a"],
    ["|a\nb\nc", ">j", "|  a\n  b\nc"],
    ["|foo bar", "g~w", "|FOO bar"],
    ["|foo bar", "gUiw", "|FOO bar"],
    ["|FOO BAR", "guu", "|foo bar"],
    ["|foo bar", "g?w", "|sbb bar"],
    ["|a\nb\nc", "dd", "|b\nc"],
    ["|a\nb\nc", "2dd", "|c"],
    ["a\nb\n|c", "dd", "a\n|b"],
    ["  a|bc\nd", "ccX<Esc>", "  |X\nd"],
    ["|a\nb", "yyp", "a\n|a\nb"],
    ["a\n|b", "yyP", "a\n|b\nb"],
  ],
  "Text objects": [
    ["foo b|ar baz", "diw", "foo | baz"],
    ["foo b|ar baz", "daw", "foo |baz"],
    ["foo bar b|az", "daw", "foo ba|r"],
    ["|foo bar", "d2aw", "|"],
    ["a.b|.c d", "diW", "| d"],
    ["say \"h|i there\" ok", "di\"", "say \"|\" ok"],
    ["say \"h|i there\" ok", "da\"", "say |ok"],
    ["|say \"hi\" ok", "ci\"X<Esc>", "say \"|X\" ok"],
    ["it's 'a|b' c", "di'", "it's '|' c"],
    ["f(a, (b|, c), d)", "di(", "f(a, (|), d)"],
    ["f(a, (b|, c), d)", "d2i(", "f(|)"],
    ["f(a, (b|, c), d)", "da(", "f(a, |, d)"],
    ["|call(x)", "di(", "call(|)"],
    ["f(|)", "ci(X<Esc>", "f(|X)"],
    ["if (x) {\n  fo|o();\n  bar();\n}", "di{", "if (x) {\n|}"],
    ["if (x) {\n  fo|o();\n  bar();\n}", "ci{X<Esc>", "if (x) {\n  |X\n}"],
    ["[1, [|2, 3]]", "di[", "[1, [|]]"],
    ["<a|b>", "di<", "<|>"],
    ["a\n|b\n\nc", "dip", "|\nc"],
    ["a\n|b\n\nc", "dap", "|c"],
    ["a\n\n|b\nc", "yipP", "a\n\n|b\nc\nb\nc"],
  ],
  "Commands": [
    ["|abc", "x", "|bc"],
    ["|abc", "2x", "|c"],
    ["ab|c", "x", "a|b"],
    ["a|bc", "X", "|bc"],
    ["|abc", "sX<Esc>", "|Xbc"],
    ["a|bc\nd", "SX<Esc>", "|X\nd"],
    ["a|bc", "D", "|a"],
    ["a|bc", "CX<Esc>", "a|X"],
    ["a|bc", "Yp", "abb|cc"],
    ["|abc", "rX", "|Xbc"],
    ["|abc", "3rX", "XX|X"],
    ["a|bc", "r<CR>", "a\n|c"],
    ["|abc", "RXY<Esc>", "X|Yc"],
    ["|abc", "RXYZW<BS><BS><Esc>", "X|Yc"],
    ["|abc", "~~", "AB|c"],
    ["|abc", "5~", "AB|C"],
    ["|a\n  b", "J", "a| b"],
    ["|a\nb\nc", "3J", "a b| c"],
    ["|a\n  b", "gJ", "a|  b"],
    ["|a\n)b", "J", "a|)b"],
    ["|- one\n- two", "J", "- one| two"],
    ["|> one\n> two", "J", "> one| two"],
    ["a|bc", "ylp", "ab|bc"],
    ["a|bc", "ylP", "a|bbc"],
    ["a|bc", "yl3p", "abbb|bc"],
    ["a|bc", "ylgp", "abb|c"],
    ["|x 7 y", "<C-a>", "x |8 y"],
    ["|x 7 y", "10<C-x>", "x -|3 y"],
    ["|x-3", "<C-a>", "x-|2"],
    ["|0x0f", "<C-a>", "0x1|0"],
    ["|0b101", "<C-a>", "0b11|0"],
    ["|007", "<C-a>", "00|8"],
  ],
  "Insert mode": [
    ["a|b", "iX<Esc>", "a|Xb"],
    ["a|b", "aX<Esc>", "ab|X"],
    ["  a|b", "IX<Esc>", "  |Xab"],
    ["  a|b", "gIX<Esc>", "|X  ab"],
    ["a|b", "AX<Esc>", "ab|X"],
    ["  a|b", "oX<Esc>", "  ab\n  |X"],
    ["  a|b", "OX<Esc>", "  |X\n  ab"],
    ["  a|b", "o<Esc>", "  ab\n|"],
    ["  - a|b", "A<CR>c<Esc>", "  - ab\n  |c"],
    ["  fo|o bar", "i<CR><Esc>", "  fo\n | o bar"],
    ["|ab", "3ix<Esc>", "xx|xab"],
    ["|ab", "3oc<Esc>", "ab\nc\nc\n|c"],
    ["a|b", "ifoo<BS><Esc>", "af|ob"],
    ["a\n|b", "i<BS><Esc>", "|ab"],
    ["    |x", "i<BS><Esc>", " | x"],
    ["   |x", "i<BS><Esc>", " | x"],
    ["a b|", "afoo bar<C-w><Esc>", "a bfoo| "],
    ["a b|", "a<C-w><C-w><Esc>", "|"],
    ["  a|b", "afoo<C-u><Esc>", "  a|b"],
    ["  a|b", "a<C-u><Esc>", " | "],
    ["|a", "i<Tab>x<Esc>", "  |xa"],
    ["a|b", "a<Tab>x<Esc>", "ab  |x"],
    ["  |a", "i<C-t><Esc>", "   | a"],
    ["    |a", "i<C-d><Esc>", " | a"],
    ["|ab", "yla<C-r>\"<Esc>", "a|ab"],
    ["|ab", "ifoo<Left><Left>X<Esc>", "f|Xooab"],
    ["|ab\ncd", "ifoo<Down>X<Esc>", "fooab\ncd|X"],
    ["|ab", "ix<C-c>", "|xab"],
  ],
  "Visual mode": [
    ["|foo bar", "vd", "|oo bar"],
    ["|foo bar", "ved", "| bar"],
    ["fo|o\nbar", "vjd", "f|o"],
    ["fo|o\nbar", "v$d", "fo|bar"],
    ["|foo bar", "veU", "|FOO bar"],
    ["|foo bar", "vecX<Esc>", "|X bar"],
    ["|a\nb\nc", "Vjd", "|c"],
    ["|a\nb\nc", "Vjy$p", "a\n|a\nb\nb\nc"],
    ["|a\nb", "Vj>", "|  a\n  b"],
    ["|a\nb\nc", "VjJ", "a| b\nc"],
    ["|ab\ncd", "vjr*", "|**\n*d"],
    ["|foo bar", "veywvep", "foo fo|o"],
    ["|a\nb", "yyjVp", "a\n|a"],
    ["fo|o bar", "viwo<Esc>", "|foo bar"],
    ["|foo bar", "ve<Esc>gvd", "| bar"],
    ["f(a, b|)", "vi(d", "f(|)"],
    ["|- one\n- two\n- three", "<C-v>jjd", "| one\n two\n three"],
    ["|- one\n- two\n- three", "<C-v>jjIX <Esc>", "|X - one\nX - two\nX - three"],
    ["|- one\n- two\n- three", "<C-v>jj$A!<Esc>", "|- one!\n- two!\n- three!"],
    ["|- one\n- two\n- three", "<C-v>jjlcX<Esc>", "|Xone\nXtwo\nXthree"],
    ["|- one\n- two\n- three", "<C-v>jjly$p", "- one|- \n- two- \n- thr- ee"],
    ["fo|o\nbar", "vjAX<Esc>", "foo\nbar|X"],
    ["fo|o\nbar", "vjIX<Esc>", "|Xfoo\nbar"],
  ],
  "Undo, repeat, and registers": [
    ["|a\nb\nc", "ddu", "|a\nb\nc"],
    ["|a\nb\nc", "dddduu", "|a\nb\nc"],
    ["|a\nb\nc", "ddu<C-r>", "|b\nc"],
    ["a|bc", "Afoo<Esc>u", "ab|c"],
    ["foo |bar", "dbu", "|foo bar"],
    ["|a\nb", "ofoo<Esc>u", "|a\nb"],
    ["|ab", "ifoo<Left>X<Esc>u", "fo|oab"],
    ["|a b c", "dw.", "|c"],
    ["|a b c", "x3.", "|c"],
    ["|a\nb\nc\nd", "dd2.", "|d"],
    ["|foo foo", "ciwbar<Esc>w.", "bar ba|r"],
    ["|a\nb", "A!<Esc>j.", "a!\nb|!"],
    ["|a\nb\nc", "Vjd.", "|"],
    ["|abc", "vlU.", "|ABc"],
    ["|a\nb", "\"ayyj\"ap", "a\nb\n|a"],
    ["|a\nb", "\"ayyj\"Ayy\"ap", "a\nb\n|a\nb"],
    ["|a\nb", "yyjdd\"0p", "a\n|a"],
    ["|a\nb", "dddd\"2p", "\n|a"],
    ["|a b", "dwdw\"-p", "|b"],
    ["|a\nb", "\"_ddp", "|b"],
  ],
  "Search and Ex commands": [
    ["|alpha beta\nalpha", "/alpha<CR>", "alpha beta\n|alpha"],
    ["|alpha beta\nalpha", "/alpha<CR>n", "|alpha beta\nalpha"],
    ["|ab ab\nab", "*", "ab |ab\nab"],
    ["ab ab\na|b", "#", "ab |ab\nab"],
    ["|ab abc", "*", "|ab abc"],
    ["|ab abc", "g*", "ab |abc"],
    ["|alpha beta\ngamma", "d/gam<CR>", "|gamma"],
    ["|x\ny", "/missing<CR>", "|x\ny"],
    ["|a1 b2", "/\\d<CR>", "a|1 b2"],
    ["|foo(bar)", "/(<CR>", "foo|(bar)"],
    ["|ab\nab", ":s/b/B/<CR>", "|aB\nab"],
    ["|ab ab\nab", ":%s/b/B/g<CR>", "aB aB\n|aB"],
    ["|ab ab", ":s/\\(a\\)\\(b\\)/\\2\\1/g<CR>", "|ba ba"],
    ["|ab", ":s/a/[&]/<CR>", "|[a]b"],
    ["|a b", ":s/ /\\r/<CR>", "a\n|b"],
    ["|ab\nab", ":s/a/A/<CR>j&", "Ab\n|Ab"],
    ["|foo bar", ":s/\\w\\+/\\u&/g<CR>", "|Foo Bar"],
    ["|a\nb\nc", ":2d<CR>", "a\n|c"],
    ["|a\nb\nc", ":1m$<CR>", "b\nc\n|a"],
    ["|a\nb\nc", ":1t.<CR>", "a\n|a\nb\nc"],
    ["|x1\ny\nx2", ":g/x/d<CR>", "|y"],
    ["|x1\ny\nx2", ":v/x/d<CR>", "x1\n|x2"],
    ["|a\nb", ":%norm A;<CR>", "a;\nb|;"],
    ["|a\nb\nc", ":3<CR>", "a\nb\n|c"],
  ],
  "Macros and marks": [
    ["|a\nb\nc", "qaA!<Esc>jq2@a", "a!\nb!\nc|!"],
    ["|a\nb\nc\nd", "qaxjq@a@@", "\n\n\n|d"],
    ["|1\n2\n3", "qa<C-a>jq5@a", "2\n3\n|4"],
    ["|a\nb\nc", "majjd'a", "|"],
    ["|a\nb\nc", "jmaggy`a", "|a\nb\nc"],
    ["|a\nb\nc", "G''", "|a\nb\nc"],
    ["|a b c", "qqwq@q", "a b |c"],
  ],
  "Markdown": [
    ["|A long paragraph that keeps going well past the seventy-nine column limit for formatting.\nsecond line", "gqip", "A long paragraph that keeps going well past the seventy-nine column limit for\n|formatting. second line"],
    ["|- An item long enough that formatting it breaks it past the seventy-nine column limit.", "gqq", "- An item long enough that formatting it breaks it past the seventy-nine column\n  |limit."],
    ["|> A quote long enough that formatting it breaks it past the seventy-nine column limit.", "gqq", "> A quote long enough that formatting it breaks it past the seventy-nine column\n|> limit."],
    ["|one\ntwo", "gcj", "|<!-- one -->\n<!-- two -->"],
    ["|<!-- one -->\n<!-- two -->", "gcj", "|one\ntwo"],
    ["|  - item", "gcc", "|  <!-- - item -->"],
    ["|<!-- a -->\nb", "gcj", "|<!-- <!-1- a -1-> -->\n<!-- b -->"],
  ],
  "Surround": [
    ["say \"h|i\" ok", "ds\"", "say |hi ok"],
    ["say \"h|i\" ok", "cs\"'", "say |'hi' ok"],
    ["f( a|b )", "ds(", "f|ab"],
    ["f( a|b )", "ds)", "f| ab "],
    ["f(a|b)", "cs)]", "f|[ab]"],
    ["f(a|b)", "cs)[", "f|[ ab ]"],
    ["|foo bar", "ysiw)", "|(foo) bar"],
    ["|foo bar", "ysiw(", "|( foo ) bar"],
    ["|foo bar", "ysw'", "|'foo' bar"],
    ["  |foo bar", "yss]", "  |[foo bar]"],
    ["|foo bar", "veS\"", "|\"foo\" bar"],
  ],
};

// Keys, then the cursor's line and the top line in view before and after. Neovim gives the same with a 22-line
// window and scrolloff 8.
const VIEWS: [string, number, number, number, number][] = [
  ["<C-d>", 0, 0, 19, 11], ["<C-f>", 0, 0, 28, 20], ["50G", 0, 0, 49, 39], ["G", 0, 0, 99, 78], ["30j", 0, 0, 30, 17],
  ["zt", 30, 20, 30, 22], ["zz", 30, 20, 30, 20], ["zb", 30, 20, 30, 17], ["H", 30, 20, 28, 20], ["M", 30, 20, 30, 20],
  ["L", 30, 20, 33, 20], ["5<C-e>", 0, 0, 13, 5],
];

describe("vim", () => {
  for (const [group, cases] of Object.entries(CASES)) {
    describe(group, () => {
      it.each(cases)("%j %s", (before, typed, after) => {
        const vim = editor(before);
        vim.type(typed);
        expect(vim.mode).toBe("normal");
        expect(marked(vim)).toBe(after);
      });
    });
  }

  it.each(VIEWS)("scrolls with %s", (typed, row, top, wantRow, wantTop) => {
    const vim = new Vim(Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n"));
    vim.height = 22;
    vim.top = top;
    vim.setCursor({ row, col: 0 });
    vim.type(typed);
    expect([vim.row, vim.top]).toEqual([wantRow, wantTop]);
  });

  it("keeps the cursor in view with eight lines of context, and centers it after a long jump", () => {
    expect(fit(0, 5, 22, 100)).toBe(0);
    expect(fit(0, 30, 22, 100)).toBe(17);
    expect(fit(0, 49, 22, 100)).toBe(39);
    expect(fit(40, 45, 22, 100)).toBe(37);
    expect(fit(78, 99, 22, 100)).toBe(78);
  });

  it("reads Vim key notation", () => {
    expect(keys("ciw<Esc>")).toEqual(["c", "i", "w", "<Esc>"]);
    expect(keys("<<>")).toEqual(["<", "<", ">"]);
    expect(keys("<lt>Esc><C-r>a<Space>")).toEqual(["<", "E", "s", "c", ">", "<C-r>", "a", " "]);
  });

  it("asks the screen to save and close", () => {
    const vim = new Vim("text");
    expect(vim.type(":w<CR>")).toEqual({ write: true, quit: false, force: false });
    expect(vim.type(":q<CR>")).toEqual({ write: false, quit: true, force: false });
    expect(vim.type(":q!<CR>")).toEqual({ write: false, quit: true, force: true });
    expect(vim.type(":wq<CR>")).toEqual({ write: true, quit: true, force: false });
    expect(vim.type(":x<CR>")).toEqual({ write: "changed", quit: true, force: false });
    expect(vim.type("ZZ")).toEqual({ write: "changed", quit: true, force: false });
    expect(vim.type("ZQ")).toEqual({ write: false, quit: true, force: true });
    expect(vim.type(":nonsense<CR>")).toBeUndefined();
    expect(vim.message).toBe("E492: Not an editor command: nonsense");
  });

  it("leaves Insert mode on Ctrl-C, and says how to close the editor in Normal mode", () => {
    const vim = editor("|");
    vim.type("ifoo<C-c>");
    expect(vim.mode).toBe("normal");
    expect(marked(vim)).toBe("fo|o");
    vim.type("<C-c>");
    expect(vim.message).toBe("Type :q and press Enter to close the editor");
  });

  it("shares registers, the last search, and the last change between editors", () => {
    const session = newSession();
    const first = editor("|one two", session);
    first.type("yiw/two<CR>");
    const second = editor("|x two", session);
    second.type("pn");
    expect(marked(second)).toBe("xone |two");
    first.type("0dw");
    second.type("0.");
    expect(marked(second)).toBe("|two");
  });

  it("types pasted text in Insert mode, puts it after the cursor, and replaces a selection with it", () => {
    const vim = editor("|ab");
    vim.press({ paste: "XY" });
    expect(marked(vim)).toBe("aX|Yb");
    vim.type("iz");
    vim.press({ paste: "1\r\n2" });
    vim.type("<Esc>");
    expect(marked(vim)).toBe("aXz1\n|2Yb");
    vim.type("ggvl");
    vim.press({ paste: "Q" });
    expect(marked(vim)).toBe("|Qz1\n2Yb");
  });

  it("loads text from another editor as one change that u undoes", () => {
    const vim = editor("|old");
    vim.load("new\ntext");
    expect(vim.text()).toBe("new\ntext");
    vim.type("u");
    expect(vim.text()).toBe("old");
  });

  it("undoes a macro as one change, and stops it at the first command that fails", () => {
    const vim = editor("|a\nb\nc");
    vim.type("qaA!<Esc>jq2@a");
    expect(vim.text()).toBe("a!\nb!\nc!");
    vim.type("u");
    expect(vim.text()).toBe("a!\nb\nc");
    const counter = editor("|1\n2\n3");
    counter.type("qa<C-a>jq100@a");
    expect(counter.text()).toBe("2\n3\n4");
  });

  it("highlights matches of the last search, and shows where a search being typed goes", () => {
    const vim = editor("|a foo\nfoo b");
    vim.type("/fo");
    expect(vim.preview).toEqual({ a: { row: 0, col: 2 }, b: { row: 0, col: 4 } });
    expect(vim.matches(1)).toEqual([[0, 2]]);
    vim.type("o<CR>");
    expect(vim.preview).toBeUndefined();
    expect(vim.cursor()).toEqual({ row: 0, col: 2 });
    expect(vim.matches(1)).toEqual([[0, 3]]);
    vim.type(":noh<CR>");
    expect(vim.matches(1)).toEqual([]);
  });

  it("reports the columns of each line in the Visual selection", () => {
    const vim = editor("a|bc\nde");
    vim.type("vj");
    expect([vim.selection(0), vim.selection(1)]).toEqual([[1, 4], [0, 2]]);
    vim.type("<Esc>V");
    expect([vim.selection(0), vim.selection(1)]).toEqual([null, [0, 3]]);
    vim.type("<Esc>gg<C-v>j");
    expect([vim.selection(0), vim.selection(1)]).toEqual([[1, 2], [1, 2]]);
  });
});
