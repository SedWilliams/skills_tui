#!/usr/bin/env node
// The bundle's entry. It has no static imports, so the compile cache is on before Node loads the app's code.
import * as module from "node:module";

module.enableCompileCache?.(); // Needs Node 22.1.
await import("./cli.js");
