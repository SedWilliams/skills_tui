# Contributing

Bug reports, skills the scanner misses, and new agent targets are all welcome. Open an issue or a pull request.

## Getting set up

```sh
git clone https://github.com/SedWilliams/skills_tui.git
cd skills_tui
npm install
npm test
```

## Before you open a pull request

```sh
npm test           # the suite must be green
npm run typecheck  # tsc with no output
npm run build      # compiles src/ to dist/ and bundles the app
```

Style text with the roles in `src/type.ts` (`TYPE.heading`, `TYPE.secondary`, and the rest), not with `bold` or a color directly. The roles follow Claude Desktop's type system. Bold is for headings only, and the accent marks focus and selection.

The bundle in `dist/cli.js` and `dist/chunks/` makes the app start faster. It also swaps a few functions in Ink and its text packages for faster ones. `rolldown.config.ts` lists every swap. If a package update breaks an edit, the build stops and names the file to check. `src/fast/fast.test.ts` compares the modules in `src/fast/` with the packages they replace.

If your change alters a screen, regenerate the README images and commit them with it:

```sh
npm run assets
```

This needs Node 22, Google Chrome, and Python 3 on macOS or Linux. Set `CHROME=/path/to/chrome` if Chrome lives somewhere unusual. The first run downloads fonts, Pillow, and ffmpeg into `marketing/tools/.cache`. The demo skills live in `marketing/tools/demo-data.mjs`, and the scripted session lives in `marketing/tools/capture.mjs`.

## Directory layout

| | |
|---|---|
| `src/*.ts`, `src/*.tsx` | the app and its vitest tests |
| `src/fast/` | faster versions of text functions that Ink calls for every frame |
| `rolldown.config.ts` | how the build bundles the app and which package code it swaps |
| `marketing/tools/` | asset capture for the README, not part of the app |
| `docs/assets/` | the images the README shows, written by `npm run assets` |

## License

By contributing you agree that your contributions are licensed under the
[MIT License](LICENSE).
