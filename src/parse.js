/**
 * parse.js — pure, dependency-free parsing of mailing-list mail.
 *
 * Scope (honest): this is a pragmatic parser for the kinds of plain-text
 * messages that flow on high-volume security/bug mailing lists, NOT a
 * conformant RFC 5322 / MIME implementation. It handles:
 *   - mbox (the `From ` separator family — mboxo/mboxrd-ish)
 *   - a single RFC822-style message (one header block + body)
 *   - a maildir is read by the CLI as a directory of single-message files
 *
 * It deliberately does NOT:
 *   - decode MIME multipart / base64 / quoted-printable bodies
 *   - parse attachments
 *   - do charset transcoding beyond what Node gives us as a UTF-8 string
 *
 * For multipart messages we keep the raw decoded-as-text body; dedupe still
 * works on the textual shingles. This limitation is documented in the README.
 *
 * NO NETWORK. NO FILESYSTEM here — callers pass strings. (The CLI is the only
 * place that touches the filesystem.)
 */

/**
 * @typedef {Object} ParsedMessage
 * @property {Object<string,string>} headers  Lowercased header name -> raw value (last wins for dup non-list headers).
 * @property {string[]} references            Message-IDs from References/In-Reply-To, normalized (with angle brackets).
 * @property {string} messageId               Normalized Message-ID (with angle brackets) or "" if absent.
 * @property {string} subject                 Raw Subject header value (un-normalized).
 * @property {string} from                    Raw From header value.
 * @property {string} date                    Raw Date header value.
 * @property {string} body                    Body text (everything after the first blank line).
 * @property {string} raw                     The full original message text.
 */

const HEADER_LINE = /^([!-9;-~]+):[ \t]?(.*)$/; // header name chars per RFC 5322 (printable, no colon)

/**
 * Split a single raw message into its header block and body.
 * The boundary is the first empty line (CRLF or LF). Tolerates messages with
 * no body and messages with no headers.
 * @param {string} raw
 * @returns {{ headerBlock: string, body: string }}
 */
export function splitHeadersAndBody(raw) {
  const text = String(raw == null ? "" : raw).replace(/\r\n/g, "\n");
  const idx = text.indexOf("\n\n");
  if (idx === -1) {
    // No blank line: if it looks like headers (first line has "X: y"),
    // treat it all as headers; otherwise treat it all as body.
    const firstLine = text.split("\n", 1)[0] || "";
    if (HEADER_LINE.test(firstLine)) return { headerBlock: text, body: "" };
    return { headerBlock: "", body: text };
  }
  return { headerBlock: text.slice(0, idx), body: text.slice(idx + 2) };
}

/**
 * Parse a header block into a map plus the multi-value fields we care about.
 * Unfolds continuation lines (leading whitespace) per RFC 5322 3.2.2.
 * @param {string} headerBlock
 */
export function parseHeaderBlock(headerBlock) {
  const headers = {};
  const lines = String(headerBlock || "").split("\n");
  /** @type {{name:string, value:string}[]} */
  const fields = [];
  for (const line of lines) {
    if (line === "") continue;
    if (/^[ \t]/.test(line) && fields.length > 0) {
      // Folded continuation of the previous header.
      fields[fields.length - 1].value += " " + line.trim();
      continue;
    }
    const m = line.match(HEADER_LINE);
    if (!m) continue; // not a header line; ignore (robust to junk)
    fields.push({ name: m[1].toLowerCase(), value: m[2] });
  }
  for (const f of fields) {
    // Last value wins for ordinary headers (matches common MUA behavior).
    headers[f.name] = f.value.trim();
  }
  return { headers, fields };
}

/**
 * Normalize a Message-ID-ish token to the canonical `<id>` form.
 * Returns "" for empty/garbage. Lowercased domain is NOT applied (Message-IDs
 * are opaque); we only trim and ensure angle brackets.
 * @param {string} s
 */
export function normalizeMessageId(s) {
  if (!s) return "";
  const m = String(s).match(/<([^>]+)>/);
  const id = m ? m[1].trim() : String(s).trim();
  if (!id) return "";
  return `<${id}>`;
}

/**
 * Extract all Message-IDs referenced by References + In-Reply-To headers.
 * @param {Object<string,string>} headers
 * @returns {string[]}
 */
export function extractReferences(headers) {
  const out = [];
  const seen = new Set();
  for (const key of ["references", "in-reply-to"]) {
    const v = headers[key];
    if (!v) continue;
    const ids = v.match(/<[^>]+>/g) || [];
    for (const id of ids) {
      const n = normalizeMessageId(id);
      if (n && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
  }
  return out;
}

/**
 * Parse a single RFC822-ish message string into a ParsedMessage.
 * @param {string} raw
 * @returns {ParsedMessage}
 */
export function parseMessage(raw) {
  const rawText = String(raw == null ? "" : raw).replace(/\r\n/g, "\n");
  const { headerBlock, body } = splitHeadersAndBody(rawText);
  const { headers } = parseHeaderBlock(headerBlock);
  return {
    headers,
    references: extractReferences(headers),
    messageId: normalizeMessageId(headers["message-id"] || ""),
    subject: headers["subject"] || "",
    from: headers["from"] || "",
    date: headers["date"] || "",
    body,
    raw: rawText,
  };
}

/**
 * Heuristic test: does this text look like the start of an mbox `From ` line?
 * mbox separator is a line beginning with "From " followed by an envelope
 * sender and a date, e.g. `From foo@bar  Mon Jan  1 00:00:00 2024`.
 * @param {string} line
 */
export function isMboxFromLine(line) {
  return /^From .+\d{4}/.test(line) || /^From \S+@?\S* /.test(line);
}

/**
 * Parse an mbox blob into an array of ParsedMessage.
 *
 * Splits on lines that begin with `From ` at column 0. To avoid splitting on
 * a body line that legitimately starts with "From ", we require the *next*
 * non-empty lines to look like a header block (a line matching `Name: value`
 * within the first few lines). This is the standard pragmatic heuristic; it is
 * documented as best-effort in the README.
 *
 * Also reverses mboxrd ">From " quoting back to "From " in bodies.
 * @param {string} blob
 * @returns {ParsedMessage[]}
 */
export function parseMbox(blob) {
  const text = String(blob == null ? "" : blob).replace(/\r\n/g, "\n");
  if (text.trim() === "") return [];
  const lines = text.split("\n");
  /** @type {string[][]} */
  const chunks = [];
  let current = null;

  const looksLikeMessageStart = (i) => {
    if (!/^From /.test(lines[i])) return false;
    // Look ahead up to 8 lines for a header line, allowing a few junk lines.
    for (let j = i + 1; j < Math.min(lines.length, i + 9); j++) {
      const l = lines[j];
      if (l === "") return false; // blank before any header => not a message
      if (HEADER_LINE.test(l)) return true;
    }
    return false;
  };

  for (let i = 0; i < lines.length; i++) {
    if (looksLikeMessageStart(i) && (current === null || current.length > 0)) {
      if (current && current.length) chunks.push(current);
      current = [];
      continue; // drop the `From ` separator line itself
    }
    if (current === null) current = [];
    // mboxrd un-quote: ">From " / ">>From " -> drop one '>'.
    current.push(lines[i].replace(/^(>+)From /, (_, gt) => gt.slice(1) + "From "));
  }
  if (current && current.length) chunks.push(current);

  return chunks
    .map((c) => c.join("\n").trim())
    .filter((s) => s.length > 0)
    .map(parseMessage);
}

/**
 * Parse arbitrary input that may be a single message or an mbox.
 * Detection: if the very first non-empty line is an mbox `From ` separator,
 * treat as mbox; otherwise parse as a single message.
 * @param {string} blob
 * @returns {ParsedMessage[]}
 */
export function parseAuto(blob) {
  const text = String(blob == null ? "" : blob).replace(/\r\n/g, "\n");
  const firstNonEmpty = text.split("\n").find((l) => l.trim() !== "") || "";
  if (/^From /.test(firstNonEmpty)) return parseMbox(text);
  if (text.trim() === "") return [];
  return [parseMessage(text)];
}
