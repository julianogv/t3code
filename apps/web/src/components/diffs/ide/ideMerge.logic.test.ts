import { describe, expect, it } from "vite-plus/test";

import {
  applyChunkSide,
  applyNonConflicting,
  computeMerge,
  editMergeResult,
  ignoreChunkSide,
  initialMergeState,
  isChunkResolved,
} from "./ideMerge.logic";

const lines = (...values: string[]) => values.map((value) => `${value}\n`).join("");

describe("computeMerge", () => {
  it("separates one-sided changes from overlapping ones", () => {
    const base = lines("a", "b", "c", "d", "e");
    const left = lines("a", "B-left", "c", "d", "e", "f");
    const right = lines("a", "B-right", "c", "D", "e");
    const model = computeMerge(base, left, right);

    expect(
      model.chunks.map((chunk) => [chunk.kind, chunk.leftChanged, chunk.rightChanged]),
    ).toEqual([
      ["conflict", true, true],
      ["modified", false, true],
      ["inserted", true, false],
    ]);
    expect(model.chunks[2]).toMatchObject({
      baseStart: 5,
      baseEnd: 5,
      leftStart: 5,
      leftEnd: 6,
      rightStart: 5,
      rightEnd: 5,
    });
  });

  it("does not report identical edits on both sides as a conflict", () => {
    const model = computeMerge(lines("a", "b"), lines("a", "x"), lines("a", "x"));
    expect(model.chunks).toHaveLength(1);
    expect(model.chunks[0]).toMatchObject({
      kind: "modified",
      leftChanged: true,
      rightChanged: true,
    });
  });
});

describe("merge actions", () => {
  const base = lines("a", "b", "c", "d", "e");
  const left = lines("a", "B-left", "c", "d", "e", "f");
  const right = lines("a", "B-right", "c", "D", "e");
  const model = computeMerge(base, left, right);

  it("applies non-conflicting changes and leaves conflicts undecided", () => {
    const state = applyNonConflicting(model, initialMergeState(model, base), ["left", "right"]);
    expect(state.result).toBe(lines("a", "b", "c", "D", "e", "f"));
    expect(state.chunks.map(isChunkResolved)).toEqual([false, true, true]);
    expect(state.chunks[2]).toMatchObject({ resultStart: 5, resultEnd: 6 });
  });

  it("appends the second side of a conflict below the first", () => {
    let state = initialMergeState(model, base);
    state = applyChunkSide(model, state, 0, "right");
    state = applyChunkSide(model, state, 0, "left");
    expect(state.result).toBe(lines("a", "B-right", "B-left", "c", "d", "e"));
    expect(state.chunks[0]).toMatchObject({ resultStart: 1, resultEnd: 3, left: "applied" });
    expect(state.chunks[1]).toMatchObject({ resultStart: 4, resultEnd: 5 });
    expect(isChunkResolved(state.chunks[0]!)).toBe(true);
  });

  it("resolves a conflict side without touching the result when ignored", () => {
    let state = initialMergeState(model, base);
    state = applyChunkSide(model, state, 0, "left");
    state = ignoreChunkSide(state, 0, "right");
    expect(state.result).toBe(lines("a", "B-left", "c", "d", "e"));
    expect(isChunkResolved(state.chunks[0]!)).toBe(true);
  });

  it("keeps a missing final newline when applying at the end", () => {
    const noNewline = computeMerge("a\nb", "a\nb\nc", "a\nb");
    const state = applyChunkSide(noNewline, initialMergeState(noNewline, "a\nb"), 0, "left");
    expect(state.result).toBe("a\nb\nc");
  });
});

describe("editMergeResult", () => {
  const base = lines("a", "b", "c", "d", "e");
  const model = computeMerge(base, lines("a", "B", "c", "d", "e"), lines("a", "b", "c", "D", "e"));

  it("moves chunks below a line added after an unchanged line", () => {
    // Enter at the end of "c", then typing: the caret ends after "new".
    const state = editMergeResult(
      initialMergeState(model, base),
      lines("a", "b", "c", "new", "d", "e"),
      9,
    );
    expect(state.chunks.map((chunk) => [chunk.resultStart, chunk.resultEnd])).toEqual([
      [1, 2],
      [4, 5],
    ]);
  });

  it("stretches a chunk when a line is added after its last line", () => {
    // Enter at the end of "b", the chunk's only line, then typing "b2".
    const state = editMergeResult(
      initialMergeState(model, base),
      lines("a", "b", "b2", "c", "d", "e"),
      6,
    );
    expect(state.chunks.map((chunk) => [chunk.resultStart, chunk.resultEnd])).toEqual([
      [1, 3],
      [4, 5],
    ]);
  });

  it("keeps an empty chunk above text typed on the line below it", () => {
    const deletion = computeMerge(lines("a", "b", "c"), lines("a", "c"), lines("a", "b", "c"));
    let state = applyChunkSide(
      deletion,
      initialMergeState(deletion, lines("a", "b", "c")),
      0,
      "left",
    );
    expect(state.chunks[0]).toMatchObject({ resultStart: 1, resultEnd: 1 });
    state = editMergeResult(state, lines("a", "xc"), 3);
    expect(state.chunks[0]).toMatchObject({ resultStart: 1, resultEnd: 1 });
  });
});
