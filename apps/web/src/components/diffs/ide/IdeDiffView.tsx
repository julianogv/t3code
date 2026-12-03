import { getFiletypeFromFileName } from "@pierre/diffs";
import { useGT, plural, part } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, ChevronsRightIcon, HighlighterIcon } from "lucide-react";
import {
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";

import { useDiffThemeName } from "~/lib/diffRendering";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { observeResize } from "~/lib/observeResize";

import { Button } from "../../ui/button";
import { Toggle } from "../../ui/toggle";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import {
  computeIdeDiff,
  mapLinePosition,
  revertBlockEdit,
  type IdeDiffBlock,
  type IdeDiffModel,
  type IdeDiffSide,
} from "./ideDiff.logic";
import {
  ACTION_COLUMN_WIDTH,
  DIVIDER_WIDTH,
  GutterAction,
  IdeDivider,
  IdePane,
  LINE_HEIGHT,
  PALETTES,
  TAB_SIZE,
  tokenizeLines,
  useDifferenceNavigationKeys,
  type LineTokens,
  type PaneRegion,
  type PaneScroll,
} from "./IdeEditorParts";

export interface IdeDiffViewProps {
  readonly filePath: string;
  readonly oldText: string;
  /** Uses `\n` line endings. */
  readonly newText: string;
  readonly oldTitle: ReactNode;
  readonly newTitle: ReactNode;
  readonly theme: "light" | "dark";
  readonly ignoreWhitespace: boolean;
  /** Makes the right side editable; receives the whole edited text with `\n` endings. */
  readonly onNewTextChange?: ((text: string) => void) | undefined;
  /** Controls before the diff navigation, such as moving between files. */
  readonly toolbarStart?: ReactNode;
  readonly toolbarEnd?: ReactNode;
}

export function IdeDiffView(props: IdeDiffViewProps) {
  const model = computeIdeDiff(props.oldText, props.newText, {
    ignoreWhitespace: props.ignoreWhitespace,
  });
  return (
    <Suspense fallback={<IdeDiffSurface {...props} model={model} tokens={null} />}>
      <HighlightedIdeDiffSurface {...props} model={model} />
    </Suspense>
  );
}

function HighlightedIdeDiffSurface(props: IdeDiffViewProps & { readonly model: IdeDiffModel }) {
  const language = getFiletypeFromFileName(props.filePath);
  const themeName = useDiffThemeName(props.theme);
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const tokens = {
    old: tokenizeLines(highlighter, props.model.oldLines, language, themeName),
    new: tokenizeLines(highlighter, props.model.newLines, language, themeName),
  };
  return <IdeDiffSurface {...props} tokens={tokens} />;
}

function IdeDiffSurface({
  model,
  tokens,
  newText,
  oldTitle,
  newTitle,
  theme,
  onNewTextChange,
  toolbarStart,
  toolbarEnd,
}: IdeDiffViewProps & {
  readonly model: IdeDiffModel;
  readonly tokens: { readonly old: LineTokens; readonly new: LineTokens } | null;
}) {
  const gt = useGT();
  const palette = PALETTES[theme];
  const editable = onNewTextChange !== undefined;
  const containerRef = useRef<HTMLDivElement>(null);
  const oldScrollerRef = useRef<HTMLDivElement>(null);
  const newScrollerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  // A programmatic scroll echoes back as a scroll event; this names the side we moved.
  const echoRef = useRef<{ side: IdeDiffSide; top: number; left: number } | null>(null);
  const [scroll, setScroll] = useState<Record<IdeDiffSide, PaneScroll>>({
    old: { top: 0, left: 0 },
    new: { top: 0, left: 0 },
  });
  const [viewportHeight, setViewportHeight] = useState(600);
  const [highlightWords, setHighlightWords] = useState(true);
  const [currentBlock, setCurrentBlock] = useState(-1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the scroller's DOM height for line virtualization
  useEffect(() => {
    const element = newScrollerRef.current;
    if (!element) return;
    return observeResize(element, () => setViewportHeight(element.clientHeight));
  }, []);

  const scrollerFor = (side: IdeDiffSide) =>
    side === "old" ? oldScrollerRef.current : newScrollerRef.current;

  const syncFrom = (side: IdeDiffSide, top: number, left: number) => {
    const other: IdeDiffSide = side === "old" ? "new" : "old";
    const target = scrollerFor(other);
    if (!target) return;
    const height = target.clientHeight;
    const center = (top + height / 2) / LINE_HEIGHT;
    const mapped = mapLinePosition(model.blocks, side, center);
    const maxTop = Math.max(0, target.scrollHeight - height);
    const nextTop = Math.min(maxTop, Math.max(0, mapped * LINE_HEIGHT - height / 2));
    const maxLeft = Math.max(0, target.scrollWidth - target.clientWidth);
    const nextLeft = Math.min(maxLeft, left);
    if (Math.abs(target.scrollTop - nextTop) >= 1 || Math.abs(target.scrollLeft - nextLeft) >= 1) {
      echoRef.current = { side: other, top: nextTop, left: nextLeft };
      target.scrollTop = nextTop;
      target.scrollLeft = nextLeft;
    }
    setScroll({
      [side]: { top, left },
      [other]: { top: nextTop, left: nextLeft },
    } as Record<IdeDiffSide, PaneScroll>);
  };

  const onPaneScroll = (side: IdeDiffSide) => (event: UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollLeft } = event.currentTarget;
    const echo = echoRef.current;
    if (
      echo &&
      echo.side === side &&
      Math.abs(echo.top - scrollTop) < 1 &&
      Math.abs(echo.left - scrollLeft) < 1
    ) {
      echoRef.current = null;
      return;
    }
    echoRef.current = null;
    syncFrom(side, scrollTop, scrollLeft);
  };

  const revealBlock = (index: number) => {
    const block = model.blocks[index];
    const scroller = oldScrollerRef.current;
    if (!block || !scroller) return;
    setCurrentBlock(index);
    const top = Math.max(0, block.oldStart * LINE_HEIGHT - scroller.clientHeight / 3);
    scroller.scrollTop = top;
    syncFrom("old", scroller.scrollTop, scroller.scrollLeft);
  };

  // Reverting goes through the editor's own input pipeline so Ctrl+Z undoes it.
  const revertBlock = (block: IdeDiffBlock) => {
    const editor = editorRef.current;
    if (!editor || !onNewTextChange) return;
    const edit = revertBlockEdit(model, block, editor.value);
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(edit.start, edit.end);
    const inserted =
      edit.text.length > 0
        ? document.execCommand("insertText", false, edit.text)
        : document.execCommand("delete");
    if (!inserted) {
      onNewTextChange(editor.value.slice(0, edit.start) + edit.text + editor.value.slice(edit.end));
    }
    setCurrentBlock(-1);
  };

  const centerLine = (scroll.new.top + viewportHeight / 2) / LINE_HEIGHT;
  const nextBlockIndex = (() => {
    const after = model.blocks.findIndex((block) => block.newStart > centerLine + 0.5);
    if (currentBlock >= 0 && currentBlock + 1 < model.blocks.length) {
      return Math.max(
        currentBlock + 1,
        after === -1 ? currentBlock + 1 : Math.min(after, currentBlock + 1),
      );
    }
    return after;
  })();
  const previousBlockIndex = (() => {
    if (currentBlock > 0) return currentBlock - 1;
    if (currentBlock === 0) return -1;
    for (let index = model.blocks.length - 1; index >= 0; index--) {
      if (model.blocks[index]!.newEnd < centerLine - 0.5) return index;
    }
    return -1;
  })();

  useDifferenceNavigationKeys(containerRef, (direction) => {
    const index = direction === "previous" ? previousBlockIndex : nextBlockIndex;
    if (index >= 0) revealBlock(index);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the file at its first difference; later edits must not jump back
  useLayoutEffect(() => {
    revealBlock(0);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Runs once per opened file; edits must not jump back to the first difference.
  }, []);

  const differenceCount = model.blocks.length;
  const blockKey = (block: IdeDiffBlock) => `${block.oldStart}-${block.newStart}`;
  const oldRegions: PaneRegion[] = model.blocks.map((block) => ({
    key: blockKey(block),
    start: block.oldStart,
    end: block.oldEnd,
    kind: block.kind,
    words: block.oldWords,
    action: editable ? (
      <GutterAction label={gt`Revert`} onClick={() => revertBlock(block)}>
        <ChevronsRightIcon className="size-3.5" />
      </GutterAction>
    ) : undefined,
  }));
  const newRegions: PaneRegion[] = model.blocks.map((block) => ({
    key: blockKey(block),
    start: block.newStart,
    end: block.newEnd,
    kind: block.kind,
    words: block.newWords,
  }));
  const connectors = model.blocks.map((block) => ({
    key: blockKey(block),
    leftStart: block.oldStart,
    leftEnd: block.oldEnd,
    rightStart: block.newStart,
    rightEnd: block.newEnd,
    kind: block.kind,
  }));

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-(--code-background) text-(--code-foreground) outline-none [--code-background:var(--background)] [--code-foreground:var(--foreground)]"
      ref={containerRef}
      tabIndex={-1}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-2">
        {toolbarStart}
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Previous difference`}
              disabled={previousBlockIndex < 0}
              onClick={() => revealBlock(previousBlockIndex)}
            />
          }
          label={gt`Previous difference (Shift+F7)`}
        >
          <ArrowUpIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Next difference`}
              disabled={nextBlockIndex < 0}
              onClick={() => revealBlock(nextBlockIndex)}
            />
          }
          label={gt`Next difference (F7)`}
        >
          <ArrowDownIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <span className="mx-1 h-4 w-px bg-border" />
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={gt`Highlight words`}
              variant="ghost"
              size="sm"
              pressed={highlightWords}
              onPressedChange={(pressed) => setHighlightWords(Boolean(pressed))}
            />
          }
          label={gt`Highlight words`}
        >
          <HighlighterIcon className="size-3.5" />
        </SharedTooltipTrigger>
        {toolbarEnd}
        <span className="ml-auto pr-1 text-xs text-muted-foreground tabular-nums">
          {differenceCount === 0
            ? gt`No differences`
            : gt`${plural(
                { count: differenceCount },
                {
                  one: part`${{ count: differenceCount }} difference`,
                  other: part`${{ count: differenceCount }} differences`,
                },
              )}`}
        </span>
      </div>
      <div className="flex shrink-0 border-b border-border/70 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2 truncate px-3 py-1.5">
          {oldTitle}
        </div>
        <div style={{ width: DIVIDER_WIDTH }} className="shrink-0" />
        <div className="flex min-w-0 flex-1 items-center gap-2 truncate px-3 py-1.5">
          {newTitle}
        </div>
      </div>
      <div
        className="relative flex min-h-0 flex-1 font-mono"
        style={{ tabSize: TAB_SIZE, fontSize: "var(--font-size-code, 12px)" }}
      >
        <IdePane
          lines={model.oldLines}
          tokens={tokens?.old ?? null}
          regions={oldRegions}
          scroll={scroll.old}
          viewportHeight={viewportHeight}
          scrollerRef={oldScrollerRef}
          onScroll={onPaneScroll("old")}
          palette={palette}
          highlightWords={highlightWords}
          gutterEdge="end"
          scrollbarEdge="start"
          actionWidth={editable ? ACTION_COLUMN_WIDTH : 0}
          onScrollTo={(top) => {
            const scroller = oldScrollerRef.current;
            if (scroller) scroller.scrollTop = top;
          }}
        />
        <IdeDivider
          connectors={connectors}
          leftTop={scroll.old.top}
          rightTop={scroll.new.top}
          height={viewportHeight}
          palette={palette}
        />
        <IdePane
          lines={model.newLines}
          tokens={tokens?.new ?? null}
          regions={newRegions}
          scroll={scroll.new}
          viewportHeight={viewportHeight}
          scrollerRef={newScrollerRef}
          onScroll={onPaneScroll("new")}
          palette={palette}
          highlightWords={highlightWords}
          gutterEdge="start"
          scrollbarEdge="end"
          editorRef={editorRef}
          editor={onNewTextChange ? { value: newText, onChange: onNewTextChange } : undefined}
          onScrollTo={(top) => {
            const scroller = newScrollerRef.current;
            if (scroller) scroller.scrollTop = top;
          }}
        />
      </div>
    </div>
  );
}
