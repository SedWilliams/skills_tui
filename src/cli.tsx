#!/usr/bin/env node
import { createInterface, type Interface } from "node:readline";
import { parseArgs } from "node:util";
import { USAGE, findCommand, run } from "./commands.js";
import { Config, absolute } from "./core.js";

// The add command's questions share one interface. Declared before the await below uses them.
let lines: Interface | undefined;
let ended = false;
const queued: string[] = [];
const waiting: ((answer: string | undefined) => void)[] = [];

const argv = process.argv.slice(2);
const command = findCommand(argv);
if (command) {
  // A reader such as head may close the pipe before the output ends. That isn't a failure.
  process.stdout.on("error", (exc: NodeJS.ErrnoException) => {
    if (exc.code !== "EPIPE") throw exc;
    process.exit();
  });
  // Setting exitCode instead of calling exit() lets output to a pipe finish writing.
  process.exitCode = await run(command.name, command.args,
    { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text), ask });
  lines?.close();
} else {
  await openApp(argv);
}

/** Ask on stderr, so stdout stays clean for --json. Piped input works too. */
function ask(question: string): Promise<string | undefined> {
  // A pipe can deliver several lines at once, so lines wait in a queue until a question takes them.
  lines ??= createInterface({ input: process.stdin })
    .on("line", (line) => {
      const resolve = waiting.shift();
      if (resolve) resolve(line);
      else queued.push(line);
    })
    .on("close", () => {
      ended = true;
      for (const resolve of waiting.splice(0)) resolve(undefined);
    });
  process.stderr.write(question);
  if (queued.length) return Promise.resolve(queued.shift());
  if (ended) return Promise.resolve(undefined);
  return new Promise((resolve) => waiting.push(resolve));
}

function fail(message: string): never {
  console.error(`tui-skills: ${message}\n\n${USAGE}`);
  process.exit(2);
}

async function openApp(args: string[]) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        root: { type: "string", multiple: true, default: [] },
        project: { type: "string", default: "" },
        "config-dir": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (exc) {
    fail((exc as Error).message);
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }

  let config: Config;
  try {
    config = Config.load(values["config-dir"] ? absolute(values["config-dir"]) : undefined);
  } catch (exc) {
    fail(`Could not load configuration: ${(exc as Error).message}`);
  }
  config.roots.push(...values.root.map(absolute));

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(`tui-skills: the interactive app needs a terminal. Scripts and agents can run commands instead:
  tui-skills list --json
  tui-skills install <skill> --agent <agents>
Run tui-skills --help for all commands.`);
    process.exit(1);
  }

  // React reads NODE_ENV when it loads, and the development build is several times slower.
  process.env.NODE_ENV ??= "production";
  // This file has no JSX, because the JSX runtime import would load React before NODE_ENV is set.
  const { createElement } = await import("react");
  const { render } = await import("ink");
  const { App } = await import("./app.js");
  // Incremental rendering rewrites only changed lines instead of repainting the whole screen.
  // The app handles Ctrl+C itself, so the editor can use it to leave Insert mode instead of quitting.
  // At Ink's default of 30 frames a second, a key pressed right after another waits up to 33 ms to show.
  const app = render(createElement(App, { config, project: values.project }),
    { alternateScreen: true, incrementalRendering: true, exitOnCtrlC: false, maxFps: 120 });
  await app.waitUntilExit();
}
