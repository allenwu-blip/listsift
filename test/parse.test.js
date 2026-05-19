import { describe, it, expect } from "vitest";
import {
  parseMessage,
  parseMbox,
  parseAuto,
  splitHeadersAndBody,
  parseHeaderBlock,
  normalizeMessageId,
  extractReferences,
} from "../src/parse.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MBOX = fs.readFileSync(
  path.join(here, "fixtures", "security-list.mbox"),
  "utf8",
);

describe("splitHeadersAndBody", () => {
  it("splits on the first blank line", () => {
    const { headerBlock, body } = splitHeadersAndBody(
      "Subject: x\nFrom: a\n\nbody line 1\nbody line 2",
    );
    expect(headerBlock).toBe("Subject: x\nFrom: a");
    expect(body).toBe("body line 1\nbody line 2");
  });

  it("handles CRLF line endings", () => {
    const { headerBlock, body } = splitHeadersAndBody(
      "Subject: x\r\n\r\nhello",
    );
    expect(headerBlock).toBe("Subject: x");
    expect(body).toBe("hello");
  });

  it("treats a headerless blob as all body", () => {
    const { headerBlock, body } = splitHeadersAndBody("just some text");
    expect(headerBlock).toBe("");
    expect(body).toBe("just some text");
  });
});

describe("parseHeaderBlock", () => {
  it("unfolds continuation lines", () => {
    const { headers } = parseHeaderBlock(
      "Subject: a very\n long subject\nFrom: x@y",
    );
    expect(headers.subject).toBe("a very long subject");
    expect(headers.from).toBe("x@y");
  });

  it("ignores non-header junk lines without throwing", () => {
    const { headers } = parseHeaderBlock("garbage line\nSubject: ok");
    expect(headers.subject).toBe("ok");
  });
});

describe("normalizeMessageId / extractReferences", () => {
  it("canonicalizes to <id> form", () => {
    expect(normalizeMessageId("  <abc@x>  ")).toBe("<abc@x>");
    expect(normalizeMessageId("abc@x")).toBe("<abc@x>");
    expect(normalizeMessageId("")).toBe("");
  });

  it("pulls ids from References and In-Reply-To, de-duped", () => {
    const refs = extractReferences({
      references: "<a@x> <b@x>",
      "in-reply-to": "<b@x>",
    });
    expect(refs).toEqual(["<a@x>", "<b@x>"]);
  });
});

describe("parseMessage", () => {
  it("parses a single message's headers + body", () => {
    const m = parseMessage(
      "From: A <a@x>\nSubject: Hi\nMessage-ID: <1@x>\n\nthe body",
    );
    expect(m.from).toBe("A <a@x>");
    expect(m.subject).toBe("Hi");
    expect(m.messageId).toBe("<1@x>");
    expect(m.body).toBe("the body");
  });
});

describe("parseMbox", () => {
  it("splits the fixture into 9 messages", () => {
    const msgs = parseMbox(MBOX);
    expect(msgs.length).toBe(9);
  });

  it("does not split on a body line that starts with 'From '", () => {
    const blob = [
      "From sender@x  Mon Jan  1 00:00:00 2024",
      "Subject: one",
      "Message-ID: <a@x>",
      "",
      "From here things go wrong but this is body text, not a separator.",
      "More body.",
      "",
      "From sender@x  Mon Jan  1 00:01:00 2024",
      "Subject: two",
      "Message-ID: <b@x>",
      "",
      "second body",
    ].join("\n");
    const msgs = parseMbox(blob);
    expect(msgs.length).toBe(2);
    expect(msgs[0].subject).toBe("one");
    expect(msgs[0].body).toContain("From here things go wrong");
    expect(msgs[1].subject).toBe("two");
  });

  it("reverses mboxrd '>From ' quoting in bodies", () => {
    const blob = [
      "From s@x  Mon Jan  1 00:00:00 2024",
      "Subject: q",
      "",
      ">From the depths",
      ">>From deeper",
    ].join("\n");
    const [m] = parseMbox(blob);
    expect(m.body).toBe("From the depths\n>From deeper");
  });

  it("returns [] for empty input", () => {
    expect(parseMbox("")).toEqual([]);
    expect(parseMbox("   \n  ")).toEqual([]);
  });
});

describe("parseAuto", () => {
  it("detects mbox vs single message", () => {
    expect(parseAuto(MBOX).length).toBe(9);
    expect(
      parseAuto("Subject: solo\n\nbody").length,
    ).toBe(1);
  });
});
