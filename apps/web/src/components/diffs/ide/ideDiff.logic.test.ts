import { describe, expect, it } from "vite-plus/test";

import { computeIdeDiff, mapLinePosition, revertBlockEdit } from "./ideDiff.logic";

const OLD = [
  "import os",
  "import sys",
  "",
  "def greet(name):",
  "    print(name)",
  "    return True",
  "",
].join("\n");
const NEW = [
  "import os",
  "import sys",
  "import logging",
  "",
  "def greet(name):",
  "    logging.info(name)",
  "    return True",
  "",
].join("\n");

describe("computeIdeDiff", () => {
  it("classifies insertions, modifications and deletions with line ranges", () => {
    const model = computeIdeDiff(OLD, NEW);
    expect(
      model.blocks.map(({ kind, oldStart, oldEnd, newStart, newEnd }) => ({
        kind,
        oldStart,
        oldEnd,
        newStart,
        newEnd,
      })),
    ).toEqual([
      { kind: "inserted", oldStart: 2, oldEnd: 2, newStart: 2, newEnd: 3 },
      { kind: "modified", oldStart: 4, oldEnd: 5, newStart: 5, newEnd: 6 },
    ]);
    expect(computeIdeDiff("a\nb\n", "a\n").blocks[0]?.kind).toBe("deleted");
  });

  it("marks only the changed words of a modified line", () => {
    const block = computeIdeDiff(OLD, NEW).blocks[1]!;
    expect(block.oldWords.get(4)).toEqual([{ start: 4, end: 9 }]);
    expect(block.newWords.get(5)).toEqual([{ start: 4, end: 16 }]);
  });

  it("ignores a missing trailing newline", () => {
    expect(computeIdeDiff("a\nb", "a\nb\n").blocks).toEqual([]);
  });
});

describe("mapLinePosition", () => {
  it("keeps the other side still while scrolling through an insertion", () => {
    const { blocks } = computeIdeDiff(OLD, NEW);
    expect(mapLinePosition(blocks, "new", 2.5)).toBe(2);
    expect(mapLinePosition(blocks, "new", 4)).toBe(3);
    expect(mapLinePosition(blocks, "old", 3)).toBe(4);
  });
});

describe("revertBlockEdit", () => {
  const apply = (text: string, edit: { start: number; end: number; text: string }) =>
    text.slice(0, edit.start) + edit.text + text.slice(edit.end);

  it("restores every block back to the old text", () => {
    let text = NEW;
    for (;;) {
      const model = computeIdeDiff(OLD, text);
      const block = model.blocks[0];
      if (!block) break;
      text = apply(text, revertBlockEdit(model, block, text));
    }
    expect(text).toBe(OLD);
  });

  it("keeps a final line without a newline that way", () => {
    const model = computeIdeDiff("a\nb", "a\nc");
    const edit = revertBlockEdit(model, model.blocks[0]!, "a\nc");
    expect(apply("a\nc", edit)).toBe("a\nb");
  });

  it("restores deleted lines", () => {
    const model = computeIdeDiff("a\nb\nc\n", "a\nc\n");
    expect(apply("a\nc\n", revertBlockEdit(model, model.blocks[0]!, "a\nc\n"))).toBe("a\nb\nc\n");
  });
});
