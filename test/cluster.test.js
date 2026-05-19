import { describe, it, expect } from "vitest";
import { parseMbox, parseMessage } from "../src/parse.js";
import { clusterMessages, shouldLink, prepare } from "../src/cluster.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MBOX = fs.readFileSync(
  path.join(here, "fixtures", "security-list.mbox"),
  "utf8",
);

/** Map clusterId -> sorted list of Message-IDs for readable assertions. */
function clusterMidMap(clusters) {
  const map = {};
  for (const c of clusters) {
    map[c.id] = c.members.map((m) => m.msg.messageId).sort();
  }
  return map;
}

describe("clusterMessages on the fixture mailbox", () => {
  const messages = parseMbox(MBOX);
  const clusters = clusterMessages(messages);

  it("parses 9 messages into 4 clusters with 5 duplicates collapsed", () => {
    expect(messages.length).toBe(9);
    expect(clusters.length).toBe(4);
    const collapsed = clusters.reduce((s, c) => s + c.duplicatesCollapsed, 0);
    expect(collapsed).toBe(5);
  });

  it("groups the 5 mass-duplicated libfoo reports into ONE cluster", () => {
    const libfoo = clusters.find((c) =>
      c.members.some((m) => m.msg.messageId === "<dup-001@example.invalid>"),
    );
    const ids = libfoo.members.map((m) => m.msg.messageId).sort();
    expect(ids).toEqual([
      "<dup-001@example.invalid>",
      "<dup-002@example.invalid>",
      "<dup-003@example.invalid>",
      "<dup-004@example.invalid>",
      "<dup-005@example.invalid>",
    ]);
    expect(libfoo.size).toBe(5);
    expect(libfoo.duplicatesCollapsed).toBe(4);
  });

  it("threads the real libbar report with its reply via References", () => {
    const libbar = clusters.find((c) =>
      c.members.some((m) => m.msg.messageId === "<real-100@example.invalid>"),
    );
    const ids = libbar.members.map((m) => m.msg.messageId).sort();
    expect(ids).toEqual([
      "<real-100@example.invalid>",
      "<real-101@example.invalid>",
    ]);
  });

  it("keeps the unique libbaz report and the vague report as separate singletons", () => {
    const baz = clusters.find((c) =>
      c.members.some((m) => m.msg.messageId === "<unique-300@example.invalid>"),
    );
    const vague = clusters.find((c) =>
      c.members.some((m) => m.msg.messageId === "<vague-200@example.invalid>"),
    );
    expect(baz.size).toBe(1);
    expect(vague.size).toBe(1);
    expect(baz.id).not.toBe(vague.id);
  });

  it("does NOT merge the unrelated libbaz and libbar reports", () => {
    const map = clusterMidMap(clusters);
    for (const ids of Object.values(map)) {
      const hasBaz = ids.includes("<unique-300@example.invalid>");
      const hasBar = ids.includes("<real-100@example.invalid>");
      expect(hasBaz && hasBar).toBe(false);
    }
  });
});

describe("clustering determinism & order-independence", () => {
  it("is invariant to input message order", () => {
    const messages = parseMbox(MBOX);
    const forward = clusterMessages(messages);

    const reversed = clusterMessages(messages.slice().reverse());

    // Compare as sets-of-sets of Message-IDs (cluster ids differ by index,
    // but the PARTITION of messages must be identical).
    const norm = (cs) =>
      cs
        .map((c) => c.members.map((m) => m.msg.messageId).sort().join("|"))
        .sort();
    expect(norm(reversed)).toEqual(norm(forward));
  });

  it("produces byte-identical JSON across repeated runs (deterministic)", () => {
    const messages = parseMbox(MBOX);
    const a = JSON.stringify(
      clusterMessages(messages).map((c) => ({
        id: c.id,
        ids: c.members.map((m) => m.msg.messageId),
      })),
    );
    const b = JSON.stringify(
      clusterMessages(parseMbox(MBOX)).map((c) => ({
        id: c.id,
        ids: c.members.map((m) => m.msg.messageId),
      })),
    );
    expect(a).toBe(b);
  });
});

describe("shouldLink rule", () => {
  const cfg = { similarity: 0.5, shingleK: 4, specificSubjectTokens: 4 };

  it("links an explicit In-Reply-To relationship even with no body overlap", () => {
    const [a, b] = prepare([
      parseMessage(
        "Subject: Bug X\nMessage-ID: <p@x>\n\nLong detailed original report about a crash in module alpha.",
      ),
      parseMessage(
        "Subject: Re: Bug X\nMessage-ID: <c@x>\nIn-Reply-To: <p@x>\nReferences: <p@x>\n\n+1",
      ),
    ]);
    expect(shouldLink(a, b, cfg).linked).toBe(true);
    expect(shouldLink(a, b, cfg).reason).toMatch(/threading/);
  });

  it("does not link two unrelated short messages with a generic subject", () => {
    const [a, b] = prepare([
      parseMessage("Subject: build fails\nMessage-ID: <m1@x>\n\nmake errors out on arm"),
      parseMessage("Subject: build fails\nMessage-ID: <m2@x>\n\ncentos sandbox cannot find libssl headers"),
    ]);
    const r = shouldLink(a, b, cfg);
    expect(r.linked).toBe(false);
  });
});

describe("empty-subject messages are not falsely merged on subject", () => {
  it("two subject-less, unrelated messages stay in separate clusters", () => {
    const msgs = [
      parseMessage("Message-ID: <e1@x>\n\nsomething about a crash in module alpha only"),
      parseMessage("Message-ID: <e2@x>\n\ncompletely different note regarding docs typos"),
    ];
    const clusters = clusterMessages(msgs);
    // Empty normalized subject must NOT make them one cluster.
    expect(clusters.length).toBe(2);
  });

  it("subject-less messages still cluster via threading", () => {
    const msgs = [
      parseMessage("Message-ID: <t1@x>\n\noriginal subjectless report with detail"),
      parseMessage("Message-ID: <t2@x>\nIn-Reply-To: <t1@x>\nReferences: <t1@x>\n\n+1 same here"),
    ];
    const clusters = clusterMessages(msgs);
    expect(clusters.length).toBe(1);
    expect(clusters[0].size).toBe(2);
  });
});
