import { diffLines, diffWordsWithSpace } from "diff";

export type IdeDiffBlockKind = "modified" | "inserted" | "deleted";

/** Half-open character range within one line. */
export interface IdeWordRange {
  readonly start: number;
  readonly end: number;
}

/** One change between the two sides. Line indexes are 0-based and `end` is exclusive. */
export interface IdeDiffBlock {
  readonly kind: IdeDiffBlockKind;
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
  /** Changed words per line index, only for modified blocks. */
  readonly oldWords: ReadonlyMap<number, ReadonlyArray<IdeWordRange>>;
  readonly newWords: ReadonlyMap<number, ReadonlyArray<IdeWordRange>>;
}

export interface IdeDiffModel {
  readonly oldLines: ReadonlyArray<string>;
  readonly newLines: ReadonlyArray<string>;
  readonly blocks: ReadonlyArray<IdeDiffBlock>;
}

export type IdeDiffSide = "old" | "new";

const EMPTY_WORDS: ReadonlyMap<number, ReadonlyArray<IdeWordRange>> = new Map();
// Word diffs on huge blocks cost more than they show; the line colour still marks the change.
const MAX_WORD_DIFF_CHARS = 20_000;

export function splitDisplayLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function withTrailingNewline(text: string): string {
  return text === "" || text.endsWith("\n") ? text : `${text}\n`;
}

export function wordRanges(
  oldText: string,
  newText: string,
  ignoreWhitespace: boolean,
): {
  old: Map<number, IdeWordRange[]>;
  new: Map<number, IdeWordRange[]>;
} {
  const result = { old: new Map<number, IdeWordRange[]>(), new: new Map<number, IdeWordRange[]>() };
  if (oldText.length + newText.length > MAX_WORD_DIFF_CHARS) return result;
  const cursor = { old: { line: 0, column: 0 }, new: { line: 0, column: 0 } };
  const push = (side: "old" | "new", value: string, changed: boolean) => {
    const position = cursor[side];
    const parts = value.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) {
        position.line += 1;
        position.column = 0;
      }
      if (changed && part.length > 0 && (!ignoreWhitespace || part.trim().length > 0)) {
        const ranges = result[side].get(position.line) ?? [];
        ranges.push({ start: position.column, end: position.column + part.length });
        result[side].set(position.line, ranges);
      }
      position.column += part.length;
    });
  };
  for (const change of diffWordsWithSpace(oldText, newText)) {
    if (change.added) push("new", change.value, true);
    else if (change.removed) push("old", change.value, true);
    else {
      push("old", change.value, false);
      push("new", change.value, false);
    }
  }
  return result;
}

export function computeIdeDiff(
  oldText: string,
  newText: string,
  options: { readonly ignoreWhitespace?: boolean } = {},
): IdeDiffModel {
  const ignoreWhitespace = options.ignoreWhitespace ?? false;
  const oldLines = splitDisplayLines(oldText);
  const newLines = splitDisplayLines(newText);
  const changes = diffLines(withTrailingNewline(oldText), withTrailingNewline(newText), {
    ignoreWhitespace,
    stripTrailingCr: true,
  });

  const blocks: IdeDiffBlock[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (let index = 0; index < changes.length; index++) {
    const change = changes[index]!;
    const count = change.count ?? 0;
    if (!change.added && !change.removed) {
      oldLine += count;
      newLine += count;
      continue;
    }
    let removed = 0;
    let added = 0;
    if (change.removed) {
      removed = count;
      const next = changes[index + 1];
      if (next?.added) {
        added = next.count ?? 0;
        index++;
      }
    } else {
      added = count;
    }
    const kind: IdeDiffBlockKind =
      removed > 0 && added > 0 ? "modified" : added > 0 ? "inserted" : "deleted";
    const words =
      kind === "modified"
        ? wordRanges(
            oldLines.slice(oldLine, oldLine + removed).join("\n"),
            newLines.slice(newLine, newLine + added).join("\n"),
            ignoreWhitespace,
          )
        : null;
    const shift = (map: Map<number, IdeWordRange[]>, offset: number) =>
      new Map([...map].map(([line, ranges]) => [line + offset, ranges] as const));
    blocks.push({
      kind,
      oldStart: oldLine,
      oldEnd: oldLine + removed,
      newStart: newLine,
      newEnd: newLine + added,
      oldWords: words ? shift(words.old, oldLine) : EMPTY_WORDS,
      newWords: words ? shift(words.new, newLine) : EMPTY_WORDS,
    });
    oldLine += removed;
    newLine += added;
  }
  return { oldLines, newLines, blocks };
}

/**
 * Maps a fractional line position on one side to the other, the way IntelliJ's synchronized
 * scrolling does: unchanged stretches move together, and a changed block is traversed
 * proportionally, so an insertion holds the other side still while it scrolls past.
 */
export interface LineRangePair {
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
}

export function mapLinePosition(
  blocks: ReadonlyArray<LineRangePair>,
  from: IdeDiffSide,
  position: number,
): number {
  let delta = 0;
  for (const block of blocks) {
    const fromStart = from === "old" ? block.oldStart : block.newStart;
    const fromEnd = from === "old" ? block.oldEnd : block.newEnd;
    const toStart = from === "old" ? block.newStart : block.oldStart;
    const toEnd = from === "old" ? block.newEnd : block.oldEnd;
    if (position < fromStart) break;
    if (position < fromEnd) {
      return toStart + ((position - fromStart) / (fromEnd - fromStart)) * (toEnd - toStart);
    }
    delta = toEnd - fromEnd;
  }
  return position + delta;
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

/** The text edit that puts a block's old lines back into the new side's `\n`-separated text. */
export function revertBlockEdit(
  model: IdeDiffModel,
  block: IdeDiffBlock,
  text: string,
): { readonly start: number; readonly end: number; readonly text: string } {
  const start = lineStartOffset(text, block.newStart);
  const end = lineStartOffset(text, block.newEnd);
  let replacement = model.oldLines
    .slice(block.oldStart, block.oldEnd)
    .map((line) => `${line}\n`)
    .join("");
  const endsWithoutNewline = text.length > 0 && !text.endsWith("\n");
  if (replacement.length > 0 && end === text.length && endsWithoutNewline) {
    // The last line had no newline; keep it that way, or join it onto the previous line.
    replacement = start === end ? `\n${replacement.slice(0, -1)}` : replacement.slice(0, -1);
  }
  return { start, end, text: replacement };
}
