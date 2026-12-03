import {
  computeIdeDiff,
  splitDisplayLines,
  wordRanges,
  type IdeDiffBlock,
  type IdeDiffBlockKind,
  type IdeWordRange,
} from "./ideDiff.logic";

export type MergeSide = "left" | "right";
export type MergeChunkKind = IdeDiffBlockKind | "conflict";
/** `unchanged` sides never need a decision; `pending` ones still do. */
export type MergeSideState = "unchanged" | "pending" | "applied" | "ignored";

/** A region where at least one side changed the base. Line ranges are half-open. */
export interface MergeChunk {
  readonly kind: MergeChunkKind;
  readonly baseStart: number;
  readonly baseEnd: number;
  readonly leftStart: number;
  readonly leftEnd: number;
  readonly rightStart: number;
  readonly rightEnd: number;
  readonly leftChanged: boolean;
  readonly rightChanged: boolean;
  /** Changed words against the base, per side line index. */
  readonly leftWords: ReadonlyMap<number, ReadonlyArray<IdeWordRange>>;
  readonly rightWords: ReadonlyMap<number, ReadonlyArray<IdeWordRange>>;
}

export interface MergeModel {
  readonly baseLines: ReadonlyArray<string>;
  readonly leftLines: ReadonlyArray<string>;
  readonly rightLines: ReadonlyArray<string>;
  readonly chunks: ReadonlyArray<MergeChunk>;
}

export interface MergeChunkState {
  readonly resultStart: number;
  readonly resultEnd: number;
  readonly left: MergeSideState;
  readonly right: MergeSideState;
}

export interface MergeState {
  /** `\n`-separated result text. */
  readonly result: string;
  readonly chunks: ReadonlyArray<MergeChunkState>;
}

const EMPTY_WORDS: ReadonlyMap<number, ReadonlyArray<IdeWordRange>> = new Map();

function overlaps(start: number, end: number, block: IdeDiffBlock): boolean {
  // An insertion conflicts with whatever touches its position; real ranges must intersect.
  if (start === end || block.oldStart === block.oldEnd) {
    return block.oldStart <= end && start <= block.oldEnd;
  }
  return block.oldStart < end && start < block.oldEnd;
}

function sideRange(
  blocks: ReadonlyArray<IdeDiffBlock>,
  baseStart: number,
  baseEnd: number,
  delta: number,
): readonly [number, number] {
  const first = blocks[0];
  const last = blocks.at(-1);
  if (!first || !last) return [baseStart + delta, baseEnd + delta];
  return [first.newStart - (first.oldStart - baseStart), last.newEnd + (baseEnd - last.oldEnd)];
}

function sameLines(
  a: ReadonlyArray<string>,
  aStart: number,
  aEnd: number,
  b: ReadonlyArray<string>,
  bStart: number,
  bEnd: number,
): boolean {
  if (aEnd - aStart !== bEnd - bStart) return false;
  for (let index = 0; index < aEnd - aStart; index++) {
    if (a[aStart + index] !== b[bStart + index]) return false;
  }
  return true;
}

function chunkWords(
  baseLines: ReadonlyArray<string>,
  sideLines: ReadonlyArray<string>,
  baseStart: number,
  baseEnd: number,
  sideStart: number,
  sideEnd: number,
): ReadonlyMap<number, ReadonlyArray<IdeWordRange>> {
  if (baseStart === baseEnd || sideStart === sideEnd) return EMPTY_WORDS;
  const ranges = wordRanges(
    baseLines.slice(baseStart, baseEnd).join("\n"),
    sideLines.slice(sideStart, sideEnd).join("\n"),
    false,
  ).new;
  return new Map([...ranges].map(([line, words]) => [line + sideStart, words] as const));
}

/** Three-way chunks the way diff3 groups them: overlapping changes from both sides conflict. */
export function computeMerge(base: string, left: string, right: string): MergeModel {
  const leftDiff = computeIdeDiff(base, left);
  const rightDiff = computeIdeDiff(base, right);
  const { oldLines: baseLines, newLines: leftLines } = leftDiff;
  const rightLines = rightDiff.newLines;
  const chunks: MergeChunk[] = [];
  let leftIndex = 0;
  let rightIndex = 0;
  let leftDelta = 0;
  let rightDelta = 0;
  while (leftIndex < leftDiff.blocks.length || rightIndex < rightDiff.blocks.length) {
    const nextLeft = leftDiff.blocks[leftIndex];
    const nextRight = rightDiff.blocks[rightIndex];
    const seed =
      nextLeft && (!nextRight || nextLeft.oldStart <= nextRight.oldStart) ? nextLeft : nextRight!;
    let baseStart = seed.oldStart;
    let baseEnd = seed.oldEnd;
    const leftBlocks: IdeDiffBlock[] = [];
    const rightBlocks: IdeDiffBlock[] = [];
    for (let grew = true; grew;) {
      grew = false;
      const candidateLeft = leftDiff.blocks[leftIndex];
      if (candidateLeft && overlaps(baseStart, baseEnd, candidateLeft)) {
        leftBlocks.push(candidateLeft);
        leftIndex++;
        baseStart = Math.min(baseStart, candidateLeft.oldStart);
        baseEnd = Math.max(baseEnd, candidateLeft.oldEnd);
        grew = true;
      }
      const candidateRight = rightDiff.blocks[rightIndex];
      if (candidateRight && overlaps(baseStart, baseEnd, candidateRight)) {
        rightBlocks.push(candidateRight);
        rightIndex++;
        baseStart = Math.min(baseStart, candidateRight.oldStart);
        baseEnd = Math.max(baseEnd, candidateRight.oldEnd);
        grew = true;
      }
    }
    const [leftStart, leftEnd] = sideRange(leftBlocks, baseStart, baseEnd, leftDelta);
    const [rightStart, rightEnd] = sideRange(rightBlocks, baseStart, baseEnd, rightDelta);
    leftDelta = leftEnd - baseEnd;
    rightDelta = rightEnd - baseEnd;
    const leftChanged = leftBlocks.length > 0;
    const rightChanged = rightBlocks.length > 0;
    const conflict =
      leftChanged &&
      rightChanged &&
      !sameLines(leftLines, leftStart, leftEnd, rightLines, rightStart, rightEnd);
    const [changedStart, changedEnd] = leftChanged ? [leftStart, leftEnd] : [rightStart, rightEnd];
    const kind: MergeChunkKind = conflict
      ? "conflict"
      : baseStart === baseEnd
        ? "inserted"
        : changedStart === changedEnd
          ? "deleted"
          : "modified";
    chunks.push({
      kind,
      baseStart,
      baseEnd,
      leftStart,
      leftEnd,
      rightStart,
      rightEnd,
      leftChanged,
      rightChanged,
      leftWords: leftChanged
        ? chunkWords(baseLines, leftLines, baseStart, baseEnd, leftStart, leftEnd)
        : EMPTY_WORDS,
      rightWords: rightChanged
        ? chunkWords(baseLines, rightLines, baseStart, baseEnd, rightStart, rightEnd)
        : EMPTY_WORDS,
    });
  }
  return { baseLines, leftLines, rightLines, chunks };
}

/** The result starts as the base, like IntelliJ's merge window, with every change undecided. */
export function initialMergeState(model: MergeModel, base: string): MergeState {
  return {
    result: base,
    chunks: model.chunks.map((chunk) => ({
      resultStart: chunk.baseStart,
      resultEnd: chunk.baseEnd,
      left: chunk.leftChanged ? "pending" : "unchanged",
      right: chunk.rightChanged ? "pending" : "unchanged",
    })),
  };
}

export function isChunkResolved(state: MergeChunkState): boolean {
  return state.left !== "pending" && state.right !== "pending";
}

function lineStartOffset(text: string, line: number): number {
  let offset = 0;
  for (let index = 0; index < line; index++) {
    const next = text.indexOf("\n", offset);
    if (next === -1) return text.length;
    offset = next + 1;
  }
  return offset;
}

/** Replaces result lines `[start, end)` with `lines`, keeping a missing final newline missing. */
function replaceLines(
  text: string,
  start: number,
  end: number,
  lines: ReadonlyArray<string>,
): string {
  const from = lineStartOffset(text, start);
  const to = lineStartOffset(text, end);
  let replacement = lines.map((line) => `${line}\n`).join("");
  if (replacement.length > 0 && to === text.length && text.length > 0 && !text.endsWith("\n")) {
    replacement = from === to ? `\n${replacement.slice(0, -1)}` : replacement.slice(0, -1);
  }
  return text.slice(0, from) + replacement + text.slice(to);
}

function shiftAfter(
  chunks: ReadonlyArray<MergeChunkState>,
  index: number,
  delta: number,
): MergeChunkState[] {
  return chunks.map((chunk, position) =>
    position > index
      ? { ...chunk, resultStart: chunk.resultStart + delta, resultEnd: chunk.resultEnd + delta }
      : chunk,
  );
}

/**
 * Takes one side's lines for a chunk. The first side applied replaces the base lines; applying
 * the other side of a conflict afterwards appends below it, as IntelliJ's second arrow does.
 */
export function applyChunkSide(
  model: MergeModel,
  state: MergeState,
  index: number,
  side: MergeSide,
): MergeState {
  const chunk = model.chunks[index];
  const current = state.chunks[index];
  if (!chunk || !current || current[side] !== "pending") return state;
  const other: MergeSide = side === "left" ? "right" : "left";
  const lines =
    side === "left"
      ? model.leftLines.slice(chunk.leftStart, chunk.leftEnd)
      : model.rightLines.slice(chunk.rightStart, chunk.rightEnd);
  const append = current[other] === "applied";
  const start = append ? current.resultEnd : current.resultStart;
  const end = current.resultEnd;
  const result = replaceLines(state.result, start, end, lines);
  const delta = lines.length - (end - start);
  const chunks = shiftAfter(state.chunks, index, delta);
  chunks[index] = {
    resultStart: current.resultStart,
    resultEnd: current.resultEnd + delta,
    left: side === "left" ? "applied" : current.left,
    right: side === "right" ? "applied" : current.right,
    // Both sides made the same edit: taking one settles the other.
    ...(chunk.kind !== "conflict" && current[other] === "pending" ? { [other]: "ignored" } : {}),
  };
  return { result, chunks };
}

export function ignoreChunkSide(state: MergeState, index: number, side: MergeSide): MergeState {
  const current = state.chunks[index];
  if (!current || current[side] !== "pending") return state;
  const chunks = [...state.chunks];
  chunks[index] = { ...current, [side]: "ignored" };
  return { ...state, chunks };
}

/** Applies every non-conflicting change from the given sides. */
export function applyNonConflicting(
  model: MergeModel,
  state: MergeState,
  sides: ReadonlyArray<MergeSide>,
): MergeState {
  let next = state;
  model.chunks.forEach((chunk, index) => {
    if (chunk.kind === "conflict") return;
    for (const side of sides) next = applyChunkSide(model, next, index, side);
  });
  return next;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    starts.push(index + 1);
  }
  return starts;
}

function lineAtOrBefore(starts: ReadonlyArray<number>, offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

function lineAtOrAfter(starts: ReadonlyArray<number>, offset: number): number {
  const line = lineAtOrBefore(starts, offset);
  return starts[line] === offset ? line : line + 1;
}

/** The replaced character range, preferring the one that ends at the caret. */
function locateEdit(
  before: string,
  after: string,
  caret: number | undefined,
): { readonly start: number; readonly end: number; readonly length: number } {
  const delta = after.length - before.length;
  if (caret !== undefined) {
    const start = delta >= 0 ? caret - delta : caret;
    const end = delta >= 0 ? start : start - delta;
    if (
      start >= 0 &&
      end <= before.length &&
      before.startsWith(after.slice(0, start)) &&
      before.slice(end) === after.slice(start + Math.max(delta, 0))
    ) {
      return { start, end, length: Math.max(delta, 0) };
    }
  }
  let prefix = 0;
  const shortest = Math.min(before.length, after.length);
  while (prefix < shortest && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  return { start: prefix, end: before.length - suffix, length: after.length - suffix - prefix };
}

/**
 * Follows a free edit of the result text the way IntelliJ's range markers do: text inserted at a
 * chunk's edges stays outside it, and anything typed within it stretches it.
 */
export function editMergeResult(state: MergeState, text: string, caret?: number): MergeState {
  if (text === state.result) return state;
  const edit = locateEdit(state.result, text, caret);
  const delta = edit.length - (edit.end - edit.start);
  const oldStarts = lineStarts(state.result);
  const newStarts = lineStarts(text);
  const lineCount = splitDisplayLines(text).length;
  const offsetOf = (line: number) => oldStarts[line] ?? state.result.length;
  const chunks = state.chunks.map((chunk) => {
    const from = offsetOf(chunk.resultStart);
    const to = offsetOf(chunk.resultEnd);
    const nextFrom =
      from < edit.start ? from : from >= edit.end ? from + delta : edit.start + edit.length;
    const resultStart = Math.min(lineAtOrBefore(newStarts, nextFrom), lineCount);
    if (chunk.resultStart === chunk.resultEnd) {
      return { ...chunk, resultStart, resultEnd: resultStart };
    }
    const nextTo = to <= edit.start ? to : to >= edit.end ? to + delta : edit.start + edit.length;
    const resultEnd = Math.max(resultStart, Math.min(lineAtOrAfter(newStarts, nextTo), lineCount));
    return { ...chunk, resultStart, resultEnd };
  });
  return { result: text, chunks };
}

export function displayLines(text: string): ReadonlyArray<string> {
  return splitDisplayLines(text);
}
