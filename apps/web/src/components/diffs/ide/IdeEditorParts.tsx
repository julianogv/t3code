import { useGT } from "gt-react";
import {
  useEffect,
  useRef,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type UIEvent,
} from "react";

import type { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";

import { SharedTooltipTrigger } from "../../ui/shared-tooltip";

import type { IdeDiffBlockKind, IdeWordRange } from "./ideDiff.logic";

export const LINE_HEIGHT = 20;

const isEditableTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input, textarea, select") !== null);

/**
 * F7 / Shift+F7 move between differences, as in JetBrains IDEs. Listens on the document so the
 * keys work right after a file opens from the tree, while focus is still outside the view.
 */
export function useDifferenceNavigationKeys(
  containerRef: RefObject<HTMLElement | null>,
  onNavigate: (direction: "next" | "previous") => void,
) {
  const navigate = useStableCallback(onNavigate);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document keydown so F7 works without focus inside the view
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "F7" || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const container = containerRef.current;
      if (!container?.checkVisibility()) return;
      const inside = event.target instanceof Node && container.contains(event.target);
      if (!inside && isEditableTarget(event.target)) return;
      event.preventDefault();
      navigate(event.shiftKey ? "previous" : "next");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [containerRef, navigate]);
}
const OVERSCAN_LINES = 20;
export const DIVIDER_WIDTH = 24;
const SCROLLBAR_WIDTH = 12;
export const ACTION_COLUMN_WIDTH = 18;
export const TAB_SIZE = 4;
const INDENT = " ".repeat(TAB_SIZE);

export type IdeRegionKind = IdeDiffBlockKind | "conflict";

export interface IdePalette {
  /** Full diff colour: changed words, gutter and connectors. */
  readonly full: Record<IdeRegionKind, string>;
}

// IntelliJ's DIFF_* scheme colours (New UI Dark inherits Darcula; Light overrides MODIFIED).
export const PALETTES: Record<"light" | "dark", IdePalette> = {
  dark: {
    full: { modified: "#385570", inserted: "#294436", deleted: "#484a4a", conflict: "#45302b" },
  },
  light: {
    full: { modified: "#c2d8f2", inserted: "#bee6be", deleted: "#d6d6d6", conflict: "#ffd5cc" },
  },
};

// With word highlighting IntelliJ fades the rest of the line to 40% diff colour over the editor.
function lineFill(palette: IdePalette, kind: IdeRegionKind, highlightWords: boolean): string {
  return highlightWords
    ? `color-mix(in srgb, ${palette.full[kind]} 40%, var(--code-background))`
    : palette.full[kind];
}

interface SyntaxPiece {
  readonly content: string;
  readonly color?: string | undefined;
  readonly fontStyle?: number | undefined;
}

export type LineTokens = ReadonlyArray<ReadonlyArray<SyntaxPiece>>;

export function tokenizeLines(
  highlighter: Awaited<ReturnType<typeof getSyntaxHighlighterPromise>>,
  lines: ReadonlyArray<string>,
  language: string,
  themeName: string,
): LineTokens {
  if (lines.length === 0) return [];
  try {
    return highlighter.codeToTokens(lines.join("\n"), { lang: language, theme: themeName })
      .tokens as LineTokens;
  } catch {
    return lines.map((line) => [{ content: line }]);
  }
}

export interface PaneScroll {
  readonly top: number;
  readonly left: number;
}

/** A highlighted line range in one pane. Regions are sorted and do not overlap. */
export interface PaneRegion {
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly kind: IdeRegionKind;
  /** Decided merge changes keep only a dotted outline, as in IntelliJ. */
  readonly resolved?: boolean;
  readonly words?: ReadonlyMap<number, ReadonlyArray<IdeWordRange>>;
  /** Gutter buttons on the region's first line, or on its marker when it has no lines. */
  readonly action?: ReactNode;
}

/** Joins a range in the pane on the divider's left to one in the pane on its right. */
export interface PaneConnector {
  readonly key: string;
  readonly leftStart: number;
  readonly leftEnd: number;
  readonly rightStart: number;
  readonly rightEnd: number;
  readonly kind: IdeRegionKind;
  readonly resolved?: boolean;
}

function regionForLine(regions: ReadonlyArray<PaneRegion>, line: number): PaneRegion | undefined {
  let low = 0;
  let high = regions.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const region = regions[middle]!;
    if (line < region.start) high = middle - 1;
    else if (line >= region.end) low = middle + 1;
    else return region;
  }
  return undefined;
}

export interface PaneEditor {
  readonly value: string;
  /** Receives the edited text and the caret offset after the edit. */
  readonly onChange: (text: string, caret: number) => void;
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLTextAreaElement>) => void) | undefined;
}

export function IdePane({
  lines,
  tokens,
  regions,
  scroll,
  viewportHeight,
  scrollerRef,
  onScroll,
  palette,
  highlightWords,
  onScrollTo,
  gutterEdge,
  scrollbarEdge,
  actionWidth = 0,
  editor,
  editorRef,
}: {
  lines: ReadonlyArray<string>;
  tokens: LineTokens | null;
  regions: ReadonlyArray<PaneRegion>;
  scroll: PaneScroll;
  viewportHeight: number;
  scrollerRef: RefObject<HTMLDivElement | null>;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  palette: IdePalette;
  highlightWords: boolean;
  onScrollTo: (top: number) => void;
  /** IntelliJ mirrors the left editor so its line numbers meet the divider. */
  gutterEdge: "start" | "end";
  scrollbarEdge: "start" | "end";
  actionWidth?: number;
  editor?: PaneEditor | undefined;
  editorRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const gutterDigits = Math.max(2, String(lines.length).length);
  const gutterWidth = `calc(${gutterDigits}ch + ${24 + actionWidth}px)`;
  const longestLine = lines.reduce((longest, line) => Math.max(longest, line.length), 0);
  const contentHeight = Math.max(lines.length, 1) * LINE_HEIGHT + LINE_HEIGHT * 2;
  const first = Math.max(0, Math.floor(scroll.top / LINE_HEIGHT) - OVERSCAN_LINES);
  const last = Math.min(
    lines.length,
    Math.ceil((scroll.top + viewportHeight) / LINE_HEIGHT) + OVERSCAN_LINES,
  );
  const gutterAtEnd = gutterEdge === "end";

  const visibleRows: ReactNode[] = [];
  for (let line = first; line < last; line++) {
    const region = regionForLine(regions, line);
    const filled = region !== undefined && !region.resolved;
    const gutter = (
      <LineNumber
        line={line}
        width={gutterWidth}
        fill={filled ? palette.full[region.kind] : undefined}
        edge={gutterEdge}
        action={region && line === region.start ? region.action : null}
        actionWidth={actionWidth}
      />
    );
    visibleRows.push(
      <div
        key={line}
        className="pointer-events-none absolute inset-x-0 flex"
        style={{
          top: line * LINE_HEIGHT,
          height: LINE_HEIGHT,
          backgroundColor: filled ? lineFill(palette, region.kind, highlightWords) : undefined,
        }}
      >
        {!gutterAtEnd && gutter}
        <div
          className={cn(
            "min-w-0 flex-1 whitespace-pre pr-4 pl-3",
            !editor && "pointer-events-auto",
          )}
          style={{ lineHeight: `${LINE_HEIGHT}px` }}
        >
          <LineContent
            text={lines[line] ?? ""}
            tokens={tokens?.[line] ?? null}
            words={highlightWords && filled ? region.words?.get(line) : undefined}
            wordColor={filled ? palette.full[region.kind] : undefined}
          />
        </div>
        {gutterAtEnd && gutter}
      </div>,
    );
  }

  // A region with no lines is drawn as a line where the other side's lines belong, and a
  // decided one keeps a dotted outline.
  const overlays: ReactNode[] = [];
  for (const region of regions) {
    if (region.end < first - 1 || region.start > last + 1) continue;
    const color = palette.full[region.kind];
    if (region.start === region.end) {
      overlays.push(
        <div
          key={`gap-${region.key}`}
          className={cn(
            "pointer-events-none absolute inset-x-0 z-[3] flex",
            gutterAtEnd ? "justify-end" : "justify-start",
          )}
          style={{ top: region.start * LINE_HEIGHT - 1, height: 2 }}
        >
          <div
            className={cn("absolute inset-0", region.resolved && "border-t border-dotted")}
            style={region.resolved ? { borderColor: color } : { backgroundColor: color }}
          />
          {region.action ? (
            <div
              className={cn("pointer-events-auto sticky flex", gutterAtEnd ? "right-0" : "left-0")}
              style={{ height: LINE_HEIGHT, marginTop: -LINE_HEIGHT / 2 + 1 }}
            >
              {region.action}
            </div>
          ) : null}
        </div>,
      );
    } else if (region.resolved) {
      overlays.push(
        <div
          key={`resolved-${region.key}`}
          className="pointer-events-none absolute inset-x-0 z-[3] border-y border-dotted"
          style={{
            top: region.start * LINE_HEIGHT,
            height: (region.end - region.start) * LINE_HEIGHT,
            borderColor: color,
          }}
        />,
      );
    }
  }

  return (
    <div className="relative flex min-w-0 flex-1">
      <div
        ref={scrollerRef}
        className="min-w-0 flex-1 overflow-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={onScroll}
      >
        <div
          className="relative"
          style={{
            height: contentHeight,
            minWidth: `calc(${longestLine}ch + ${gutterDigits}ch + ${72 + actionWidth}px)`,
          }}
        >
          {visibleRows}
          {editor && editorRef ? (
            <IdePaneEditor
              editor={editor}
              textareaRef={editorRef}
              left={gutterAtEnd ? 0 : gutterWidth}
              height={contentHeight}
            />
          ) : null}
          {overlays}
        </div>
      </div>
      <IdeScrollbar
        edge={scrollbarEdge}
        regions={regions}
        scrollTop={scroll.top}
        viewportHeight={viewportHeight}
        contentHeight={contentHeight}
        palette={palette}
        onScrollTo={onScrollTo}
      />
    </div>
  );
}

/**
 * A transparent textarea laid exactly over the highlighted rows: the browser owns caret,
 * selection, IME and undo, while the rows below paint syntax and diff colours.
 */
function IdePaneEditor({
  editor,
  textareaRef,
  left,
  height,
}: {
  editor: PaneEditor;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  left: number | string;
  height: number;
}) {
  const gt = useGT();
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    editor.onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const target = event.currentTarget;
    if (event.shiftKey) {
      const lineStart = target.value.lastIndexOf("\n", target.selectionStart - 1) + 1;
      const leading = /^ {1,4}|^\t/.exec(target.value.slice(lineStart))?.[0];
      if (!leading) return;
      target.setSelectionRange(lineStart, lineStart + leading.length);
      document.execCommand("delete");
      return;
    }
    document.execCommand("insertText", false, INDENT);
  };
  return (
    <textarea
      ref={textareaRef}
      value={editor.value}
      onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
        editor.onChange(event.target.value, event.target.selectionEnd)
      }
      onKeyDown={onKeyDown}
      wrap="off"
      spellCheck={false}
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      aria-label={gt`File editor`}
      className="absolute top-0 right-0 z-[1] m-0 resize-none overflow-hidden border-0 bg-transparent p-0 pr-4 pl-3 text-transparent caret-(--code-foreground) outline-none selection:bg-(--code-foreground)/25 selection:text-transparent"
      style={{
        left,
        height,
        font: "inherit",
        lineHeight: `${LINE_HEIGHT}px`,
        tabSize: TAB_SIZE,
        whiteSpace: "pre",
      }}
    />
  );
}

function LineNumber({
  line,
  width,
  fill,
  edge,
  action,
  actionWidth,
}: {
  line: number;
  width: string;
  fill: string | undefined;
  edge: "start" | "end";
  action: ReactNode;
  actionWidth: number;
}) {
  // Actions sit beside the divider: after the number on the left pane, before it on the right.
  const actions =
    actionWidth > 0 ? (
      <span className="pointer-events-auto flex h-full shrink-0" style={{ width: actionWidth }}>
        {action}
      </span>
    ) : null;
  return (
    <div
      className={cn(
        "sticky z-[2] flex shrink-0 select-none items-center tabular-nums",
        edge === "start" ? "left-0 justify-start" : "right-0 justify-end",
        fill ? "text-(--code-foreground)/70" : "text-muted-foreground/55",
      )}
      style={{
        width,
        lineHeight: `${LINE_HEIGHT}px`,
        backgroundColor: fill ?? "var(--code-background)",
      }}
    >
      {edge === "start" && actions}
      <span className="flex-1 pr-2 pl-3 text-right">{line + 1}</span>
      {edge === "end" && actions}
    </div>
  );
}

function syntaxStyle(piece: SyntaxPiece): CSSProperties | undefined {
  const fontStyle = piece.fontStyle ?? 0;
  if (!piece.color && fontStyle === 0) return undefined;
  return {
    ...(piece.color ? { color: piece.color } : {}),
    ...(fontStyle & 1 ? { fontStyle: "italic" } : {}),
    ...(fontStyle & 2 ? { fontWeight: 700 } : {}),
  };
}

function LineContent({
  text,
  tokens,
  words,
  wordColor,
}: {
  text: string;
  tokens: ReadonlyArray<SyntaxPiece> | null;
  words: ReadonlyArray<IdeWordRange> | undefined;
  wordColor: string | undefined;
}) {
  // Tokens lag one render behind an edit; fall back to plain text until they match.
  const tokenText = tokens?.map((piece) => piece.content).join("");
  const pieces: ReadonlyArray<SyntaxPiece> =
    tokens && tokenText === text ? tokens : [{ content: text }];
  const ranges = words && wordColor ? words : [];
  // Split syntax tokens at changed-word boundaries so both colourings apply.
  const out: ReactNode[] = [];
  let offset = 0;
  let key = 0;
  for (const piece of pieces) {
    const pieceStart = offset;
    const pieceEnd = offset + piece.content.length;
    let cursor = pieceStart;
    for (const range of ranges) {
      if (range.end <= cursor || range.start >= pieceEnd) continue;
      const start = Math.max(cursor, range.start);
      const end = Math.min(pieceEnd, range.end);
      if (start > cursor) {
        out.push(
          <span key={key++} style={syntaxStyle(piece)}>
            {piece.content.slice(cursor - pieceStart, start - pieceStart)}
          </span>,
        );
      }
      out.push(
        <span
          key={key++}
          className="rounded-xs"
          style={{ ...syntaxStyle(piece), backgroundColor: wordColor }}
        >
          {piece.content.slice(start - pieceStart, end - pieceStart)}
        </span>,
      );
      cursor = end;
    }
    if (cursor < pieceEnd) {
      out.push(
        <span key={key++} style={syntaxStyle(piece)}>
          {piece.content.slice(cursor - pieceStart)}
        </span>,
      );
    }
    offset = pieceEnd;
  }
  return <>{out}</>;
}

export function IdeDivider({
  connectors,
  leftTop,
  rightTop,
  height,
  palette,
}: {
  connectors: ReadonlyArray<PaneConnector>;
  leftTop: number;
  rightTop: number;
  height: number;
  palette: IdePalette;
}) {
  const width = DIVIDER_WIDTH;
  const shapes: ReactNode[] = [];
  for (const connector of connectors) {
    const lt0 = connector.leftStart * LINE_HEIGHT - leftTop;
    const lb0 = connector.leftEnd * LINE_HEIGHT - leftTop;
    const rt0 = connector.rightStart * LINE_HEIGHT - rightTop;
    const rb0 = connector.rightEnd * LINE_HEIGHT - rightTop;
    if (Math.max(lb0, rb0) < -LINE_HEIGHT) continue;
    if (Math.min(lt0, rt0) > height + LINE_HEIGHT) continue;
    // Control points at 30% and 70% of the width, as IntelliJ's drawCurveTrapezium does.
    const c1 = width * 0.3;
    const c2 = width * 0.7;
    // A side with no lines still gets a 2px band so the connector never vanishes.
    const band = (top: number, bottom: number) =>
      top === bottom ? ([top - 1, top + 1] as const) : ([top, bottom] as const);
    const [lt, lb] = band(lt0, lb0);
    const [rt, rb] = band(rt0, rb0);
    const outline = `M 0 ${lt} C ${c1} ${lt}, ${c2} ${rt}, ${width} ${rt} L ${width} ${rb} C ${c2} ${rb}, ${c1} ${lb}, 0 ${lb} Z`;
    const color = palette.full[connector.kind];
    shapes.push(
      <path
        key={connector.key}
        d={outline}
        style={
          connector.resolved
            ? { fill: "none", stroke: color, strokeWidth: 1, strokeDasharray: "2 2" }
            : { fill: color }
        }
      />,
    );
  }
  return (
    <svg
      aria-hidden="true"
      className="shrink-0"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ width, height: "100%" }}
      preserveAspectRatio="none"
    >
      {shapes}
    </svg>
  );
}

function IdeScrollbar({
  edge,
  regions,
  scrollTop,
  viewportHeight,
  contentHeight,
  palette,
  onScrollTo,
}: {
  edge: "start" | "end";
  regions: ReadonlyArray<PaneRegion>;
  scrollTop: number;
  viewportHeight: number;
  contentHeight: number;
  palette: IdePalette;
  onScrollTo: (top: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; startTop: number } | null>(null);
  const scale = viewportHeight / Math.max(contentHeight, 1);
  const thumbHeight = Math.max(24, viewportHeight * Math.min(1, scale));
  const maxScroll = Math.max(1, contentHeight - viewportHeight);
  const thumbTop = (scrollTop / maxScroll) * (viewportHeight - thumbHeight);
  const scrollable = contentHeight > viewportHeight;
  const inset = edge === "start" ? "left" : "right";

  const onTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (!track || !scrollable) return;
    const rect = track.getBoundingClientRect();
    const y = event.clientY - rect.top;
    if (y < thumbTop || y > thumbTop + thumbHeight) {
      onScrollTo((y / viewportHeight) * contentHeight - viewportHeight / 2);
    }
    dragRef.current = { startY: event.clientY, startTop: scrollTop };
    track.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const ratio = maxScroll / Math.max(1, viewportHeight - thumbHeight);
    onScrollTo(drag.startTop + (event.clientY - drag.startY) * ratio);
  };
  const onPointerUp = () => {
    dragRef.current = null;
  };
  // A file that fits keeps its markers beside their lines; a longer one maps to the track.
  const ratio = viewportHeight / Math.max(contentHeight, viewportHeight);

  return (
    <div
      ref={trackRef}
      className={cn(
        "group/scrollbar absolute inset-y-0 z-[4]",
        edge === "start" ? "left-0" : "right-0",
      )}
      style={{ width: SCROLLBAR_WIDTH }}
      onPointerDown={onTrackPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {regions.map((region) =>
        region.resolved ? null : (
          <div
            key={region.key}
            className="pointer-events-none absolute"
            style={{
              top: region.start * LINE_HEIGHT * ratio,
              height: Math.max(2, (region.end - region.start) * LINE_HEIGHT * ratio),
              backgroundColor: palette.full[region.kind],
              [inset]: 2,
              width: 4,
            }}
          />
        ),
      )}
      {scrollable && (
        <div
          className="absolute rounded-full bg-(--code-foreground)/15 transition-colors group-hover/scrollbar:bg-(--code-foreground)/30"
          style={{ top: thumbTop, height: thumbHeight, [inset]: 2, width: 7 }}
        />
      )}
    </div>
  );
}

/** One small square gutter button, the size of IntelliJ's diff gutter icons. */
export function GutterAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          className="pointer-events-auto flex h-full shrink-0 items-center justify-center text-(--code-foreground)/60 hover:text-(--code-foreground)"
          style={{ width: ACTION_COLUMN_WIDTH }}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onClick}
        />
      }
      label={label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}
