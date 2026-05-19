/**
 * io.js — the ONLY module that touches the filesystem.
 *
 * Reads a mailbox source into an array of ParsedMessage. Supported sources:
 *   - a file path to an mbox (single file containing many messages)
 *   - a maildir directory (we read regular files in cur/ and new/, each a
 *     single message — the standard maildir layout)
 *   - a directory of single .eml/.txt message files (non-maildir)
 *   - stdin content (passed in as a string by the caller)
 *
 * NO NETWORK. Filesystem reads only. The deterministic core (parse/normalize/
 * cluster/validity/digest) never imports this — it stays pure and is tested
 * without touching disk.
 */

import fs from "node:fs";
import path from "node:path";
import { parseAuto, parseMessage, parseMbox } from "./parse.js";

/**
 * Is this path a maildir? Heuristic: it is a directory containing at least one
 * of the standard `cur` / `new` / `tmp` subdirectories.
 * @param {string} p
 */
export function isMaildir(p) {
  try {
    if (!fs.statSync(p).isDirectory()) return false;
  } catch {
    return false;
  }
  return ["cur", "new"].some((sub) => {
    try {
      return fs.statSync(path.join(p, sub)).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * Read every regular file directly under a directory (one level), sorted by
 * name for deterministic ordering.
 * @param {string} dir
 * @returns {string[]} absolute file paths
 */
function regularFilesIn(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .sort()
    .map((n) => path.join(dir, n))
    .filter((f) => {
      try {
        return fs.statSync(f).isFile();
      } catch {
        return false;
      }
    });
}

/**
 * Load a maildir: messages live as one-file-per-message in cur/ and new/.
 * @param {string} dir
 * @returns {import('./parse.js').ParsedMessage[]}
 */
export function loadMaildir(dir) {
  const files = [
    ...regularFilesIn(path.join(dir, "new")),
    ...regularFilesIn(path.join(dir, "cur")),
  ];
  return files.map((f) => parseMessage(fs.readFileSync(f, "utf8")));
}

/**
 * Load any supported source path. Auto-detects mbox vs maildir vs a plain
 * directory of message files vs a single message file.
 * @param {string} srcPath
 * @returns {import('./parse.js').ParsedMessage[]}
 */
export function loadPath(srcPath) {
  const st = fs.statSync(srcPath); // throws clearly if missing
  if (st.isDirectory()) {
    if (isMaildir(srcPath)) return loadMaildir(srcPath);
    // Plain directory: treat each regular file as a single message.
    return regularFilesIn(srcPath).map((f) =>
      parseMessage(fs.readFileSync(f, "utf8")),
    );
  }
  const content = fs.readFileSync(srcPath, "utf8");
  return parseAuto(content);
}

/**
 * Parse a string blob (e.g. piped stdin) as mbox-or-single-message.
 * @param {string} blob
 * @param {"auto"|"mbox"|"message"} [format="auto"]
 * @returns {import('./parse.js').ParsedMessage[]}
 */
export function loadString(blob, format = "auto") {
  if (format === "mbox") return parseMbox(blob);
  if (format === "message") return [parseMessage(blob)];
  return parseAuto(blob);
}

/**
 * Read all of stdin as a UTF-8 string. Resolves "" if stdin is a TTY/empty.
 * @returns {Promise<string>}
 */
export function readStdin() {
  return new Promise((resolve, reject) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}
