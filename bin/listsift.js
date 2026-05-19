#!/usr/bin/env node
/**
 * bin/listsift.js — the executable. Wires the live filesystem/stdin/stdout
 * dependencies into the testable `run()` in src/cli.js.
 *
 * This file is deliberately tiny glue (not unit-tested): every behavior it
 * invokes is covered by tests through `run()` with injected deps. It performs
 * NO network I/O itself; only the optional Anthropic scorer (constructed
 * inside run() when --llm is passed with a key) can ever reach the network.
 */

import fs from "node:fs";
import { run } from "../src/cli.js";
import { loadPath, loadString, readStdin } from "../src/io.js";

const deps = {
  loadPath,
  loadString,
  readStdin,
  readFile: (p) => {
    try {
      return fs.readFileSync(p, "utf8");
    } catch {
      return "";
    }
  },
  writeFile: (p, c) => fs.writeFileSync(p, c, "utf8"),
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
  env: process.env,
};

run(process.argv.slice(2), deps)
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(
      `listsift: fatal: ${err && err.stack ? err.stack : err}\n`,
    );
    process.exit(1);
  });
