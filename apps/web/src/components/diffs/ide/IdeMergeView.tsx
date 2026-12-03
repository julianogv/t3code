import { getFiletypeFromFileName } from "@pierre/diffs";
import { useGT, plural, part } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  HighlighterIcon,
  XIcon,
} from "lucide-react";
import {
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type UIEvent,
} from "react";

import { useDiffThemeName } from "~/lib/diffRendering";
import { observeResize } from "~/lib/observeResize";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";

import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Toggle } from "../../ui/toggle";
import { mapLinePosition, type LineRangePair } from "./ideDiff.logic";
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
  type PaneConnector,
  type PaneRegion,
  type PaneScroll,
} from "./IdeEditorParts";
import {
  applyChunkSide,
  applyNonConflicting,
  computeMerge,
  displayLines,
  editMergeResult,
  ignoreChunkSide,
  initialMergeState,
  isChunkResolved,
  type MergeModel,
  type MergeSide,
  type MergeState,
} from "./ideMerge.logic";

type MergePane = "left" | "result" | "right";

// Keystrokes closer together than this undo as one step.
const TYPING_UNDO_GROUP_MS = 1000;
// onType runs from the editor's change handler; the purity rule can't see that through the editor prop.
const readClock = () => Date.now();

export interface IdeMergeViewProps {
  readonly filePath: string;
  /** All three use `\n` line endings. */
  readonly base: string;
  readonly ours: string;
  readonly theirs: string;
  readonly leftTitle: ReactNode;
  readonly rightTitle: ReactNode;
  readonly theme: "light" | "dark";
  readonly busy: boolean;
  /** Receives the merged text with `\n` endings. */
  readonly onApply: (result: string) => void;
  readonly toolbarStart?: ReactNode;
}

export function IdeMergeView(props: IdeMergeViewProps) {
  const model = computeMerge(props.base, props.ours, props.theirs);
  return (
    <Suspense fallback={<IdeMergeSurface {...props} model={model} highlighter={null} />}>
      <HighlightedIdeMergeSurface {...props} model={model} />
    </Suspense>
  );
}

type Highlighter = Awaited<ReturnType<typeof getSyntaxHighlighterPromise>>;

function HighlightedIdeMergeSurface(props: IdeMergeViewProps & { readonly model: MergeModel }) {
  const highlighter = use(getSyntaxHighlighterPromise(getFiletypeFromFileName(props.filePath)));
  return <IdeMergeSurface {...props} highlighter={highlighter} />;
}

interface History {
  readonly past: MergeState[];
  readonly future: MergeState[];
  lastTypingAt: number;
}

function IdeMergeSurface({
  filePath,
  base,
  ours,
  theirs,
  model,
  highlighter,
  leftTitle,
  rightTitle,
  theme,
  busy,
  onApply,
  toolbarStart,
}: IdeMergeViewProps & { readonly model: MergeModel; readonly highlighter: Highlighter | null }) {
  const gt = useGT();
  const palette = PALETTES[theme];
  const themeName = useDiffThemeName(theme);
  const language = getFiletypeFromFileName(filePath);
  const [state, setState] = useState(() => initialMergeState(model, base));
  const historyRef = useRef<History>({ past: [], future: [], lastTypingAt: 0 });
  const leftScrollerRef = useRef<HTMLDivElement>(null);
  const resultScrollerRef = useRef<HTMLDivElement>(null);
  const rightScrollerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Programmatic scrolls echo back as scroll events; these name the panes we moved.
  const echoRef = useRef<Partial<Record<MergePane, PaneScroll>>>({});
  const [scroll, setScroll] = useState<Record<MergePane, PaneScroll>>({
    left: { top: 0, left: 0 },
    result: { top: 0, left: 0 },
    right: { top: 0, left: 0 },
  });
  const [viewportHeight, setViewportHeight] = useState(600);
  const [highlightWords, setHighlightWords] = useState(true);
  const [confirmUnresolved, setConfirmUnresolved] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the scroller's DOM height for line virtualization
  useEffect(() => {
    const element = resultScrollerRef.current;
    if (!element) return;
    return observeResize(element, () => setViewportHeight(element.clientHeight));
  }, []);

  const scrollerFor = (pane: MergePane) =>
    (pane === "left" ? leftScrollerRef : pane === "result" ? resultScrollerRef : rightScrollerRef)
      .current;

  const resultLines = displayLines(state.result);
  const tokens = highlighter
    ? {
        left: tokenizeLines(highlighter, model.leftLines, language, themeName),
        result: tokenizeLines(highlighter, resultLines, language, themeName),
        right: tokenizeLines(highlighter, model.rightLines, language, themeName),
      }
    : null;

  const commit = (next: MergeState) => {
    if (next === state) return;
    const history = historyRef.current;
    history.past.push(state);
    history.future.length = 0;
    history.lastTypingAt = 0;
    setConfirmUnresolved(false);
    setState(next);
  };

  const onType = (text: string, caret: number) => {
    const history = historyRef.current;
    const now = readClock();
    if (now - history.lastTypingAt > TYPING_UNDO_GROUP_MS) {
      history.past.push(state);
      history.future.length = 0;
    }
    history.lastTypingAt = now;
    setState(editMergeResult(state, text, caret));
  };

  const stepHistory = (direction: "undo" | "redo") => {
    const history = historyRef.current;
    const from = direction === "undo" ? history.past : history.future;
    const to = direction === "undo" ? history.future : history.past;
    const target = from.pop();
    if (!target) return;
    to.push(state);
    history.lastTypingAt = 0;
    setState(target);
  };

  // The result is controlled, so the browser's own undo stack cannot follow chunk actions.
  const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "z" || key === "y") {
      event.preventDefault();
      stepHistory(key === "y" || event.shiftKey ? "redo" : "undo");
    }
  };

  const pairs = (side: MergeSide): LineRangePair[] =>
    model.chunks.map((chunk, index) => ({
      oldStart: side === "left" ? chunk.leftStart : chunk.rightStart,
      oldEnd: side === "left" ? chunk.leftEnd : chunk.rightEnd,
      newStart: state.chunks[index]!.resultStart,
      newEnd: state.chunks[index]!.resultEnd,
    }));

  const syncFrom = (pane: MergePane, top: number, left: number) => {
    const source = scrollerFor(pane);
    if (!source) return;
    const center = (top + source.clientHeight / 2) / LINE_HEIGHT;
    const resultCenter = pane === "result" ? center : mapLinePosition(pairs(pane), "old", center);
    const next = { ...scroll, [pane]: { top, left } };
    for (const other of ["left", "result", "right"] as const) {
      if (other === pane) continue;
      const target = scrollerFor(other);
      if (!target) continue;
      const mapped =
        other === "result" ? resultCenter : mapLinePosition(pairs(other), "new", resultCenter);
      const height = target.clientHeight;
      const maxTop = Math.max(0, target.scrollHeight - height);
      const nextTop = Math.min(maxTop, Math.max(0, mapped * LINE_HEIGHT - height / 2));
      const nextLeft = Math.min(Math.max(0, target.scrollWidth - target.clientWidth), left);
      if (
        Math.abs(target.scrollTop - nextTop) >= 1 ||
        Math.abs(target.scrollLeft - nextLeft) >= 1
      ) {
        echoRef.current[other] = { top: nextTop, left: nextLeft };
        target.scrollTop = nextTop;
        target.scrollLeft = nextLeft;
      }
      next[other] = { top: nextTop, left: nextLeft };
    }
    setScroll(next);
  };

  const onPaneScroll = (pane: MergePane) => (event: UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollLeft } = event.currentTarget;
    const echo = echoRef.current[pane];
    delete echoRef.current[pane];
    if (echo && Math.abs(echo.top - scrollTop) < 1 && Math.abs(echo.left - scrollLeft) < 1) {
      return;
    }
    syncFrom(pane, scrollTop, scrollLeft);
  };

  const scrollPaneTo = (pane: MergePane) => (top: number) => {
    const scroller = scrollerFor(pane);
    if (scroller) scroller.scrollTop = top;
  };

  const unresolved = model.chunks.flatMap((chunk, index) =>
    isChunkResolved(state.chunks[index]!) ? [] : [{ chunk, index }],
  );
  const conflictCount = unresolved.filter(({ chunk }) => chunk.kind === "conflict").length;
  const changeCount = unresolved.length - conflictCount;
  const nonConflictingPending = (side: MergeSide) =>
    unresolved.some(
      ({ chunk, index }) => chunk.kind !== "conflict" && state.chunks[index]![side] === "pending",
    );

  const centerLine = (scroll.result.top + viewportHeight / 2) / LINE_HEIGHT;
  const nextChange = unresolved.find(
    ({ index }) => state.chunks[index]!.resultStart > centerLine + 0.5,
  );
  const previousChange = unresolved.findLast(
    ({ index }) => state.chunks[index]!.resultEnd < centerLine - 0.5,
  );
  const reveal = (index: number) => {
    const scroller = scrollerFor("result");
    const chunk = state.chunks[index];
    if (!scroller || !chunk) return;
    scroller.scrollTop = Math.max(0, chunk.resultStart * LINE_HEIGHT - scroller.clientHeight / 3);
    syncFrom("result", scroller.scrollTop, scroller.scrollLeft);
  };
  useDifferenceNavigationKeys(containerRef, (direction) => {
    const target = direction === "previous" ? previousChange : nextChange;
    if (target) reveal(target.index);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the file at its first change; resolving chunks must not jump back
  useLayoutEffect(() => {
    const first = unresolved[0];
    if (first) reveal(first.index);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Runs once per opened file; resolving chunks must not jump back to the first change.
  }, []);

  const sideRegions = (side: MergeSide): PaneRegion[] =>
    model.chunks.flatMap((chunk, index) => {
      const changed = side === "left" ? chunk.leftChanged : chunk.rightChanged;
      if (!changed) return [];
      const decision = state.chunks[index]![side];
      const applyLabel = side === "left" ? gt`Accept left change` : gt`Accept right change`;
      const apply = (
        <GutterAction
          key="apply"
          label={applyLabel}
          onClick={() => commit(applyChunkSide(model, state, index, side))}
        >
          {side === "left" ? (
            <ChevronsRightIcon className="size-3.5" />
          ) : (
            <ChevronsLeftIcon className="size-3.5" />
          )}
        </GutterAction>
      );
      const ignore = (
        <GutterAction
          key="ignore"
          label={gt`Ignore`}
          onClick={() => commit(ignoreChunkSide(state, index, side))}
        >
          <XIcon className="size-3" />
        </GutterAction>
      );
      return [
        {
          key: String(index),
          start: side === "left" ? chunk.leftStart : chunk.rightStart,
          end: side === "left" ? chunk.leftEnd : chunk.rightEnd,
          kind: chunk.kind,
          resolved: decision !== "pending",
          words: side === "left" ? chunk.leftWords : chunk.rightWords,
          // The apply arrow always sits next to the divider it points across.
          action:
            decision === "pending" ? (side === "left" ? [ignore, apply] : [apply, ignore]) : null,
        },
      ];
    });

  const resultRegions: PaneRegion[] = model.chunks.map((chunk, index) => ({
    key: String(index),
    start: state.chunks[index]!.resultStart,
    end: state.chunks[index]!.resultEnd,
    kind: chunk.kind,
    resolved: isChunkResolved(state.chunks[index]!),
  }));

  const connectors = (side: MergeSide): PaneConnector[] =>
    model.chunks.flatMap((chunk, index) => {
      if (!(side === "left" ? chunk.leftChanged : chunk.rightChanged)) return [];
      const current = state.chunks[index]!;
      const sideStart = side === "left" ? chunk.leftStart : chunk.rightStart;
      const sideEnd = side === "left" ? chunk.leftEnd : chunk.rightEnd;
      return [
        {
          key: String(index),
          leftStart: side === "left" ? sideStart : current.resultStart,
          leftEnd: side === "left" ? sideEnd : current.resultEnd,
          rightStart: side === "left" ? current.resultStart : sideStart,
          rightEnd: side === "left" ? current.resultEnd : sideEnd,
          kind: chunk.kind,
          resolved: current[side] !== "pending",
        },
      ];
    });

  const status =
    unresolved.length === 0
      ? gt`All changes have been processed`
      : [
          changeCount > 0
            ? gt`${plural(
                { count: changeCount },
                {
                  one: part`${{ count: changeCount }} change`,
                  other: part`${{ count: changeCount }} changes`,
                },
              )}`
            : null,
          conflictCount > 0
            ? gt`${plural(
                { count: conflictCount },
                {
                  one: part`${{ count: conflictCount }} conflict`,
                  other: part`${{ count: conflictCount }} conflicts`,
                },
              )}`
            : null,
        ]
          .filter(Boolean)
          .join(". ");

  const onApplyClick = () => {
    if (unresolved.length > 0 && !confirmUnresolved) {
      setConfirmUnresolved(true);
      return;
    }
    onApply(state.result);
  };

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
              aria-label={gt`Previous change (Shift+F7)`}
              disabled={!previousChange}
              onClick={() => previousChange && reveal(previousChange.index)}
            />
          }
          label={gt`Previous change (Shift+F7)`}
        >
          <ArrowUpIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Next change (F7)`}
              disabled={!nextChange}
              onClick={() => nextChange && reveal(nextChange.index)}
            />
          }
          label={gt`Next change (F7)`}
        >
          <ArrowDownIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <span className="mx-1 h-4 w-px bg-border" />
        <span className="pr-1 text-2xs text-muted-foreground">{gt`Apply non-conflicting changes:`}</span>
        <Button
          type="button"
          size="compact"
          variant="ghost"
          disabled={!nonConflictingPending("left")}
          onClick={() => commit(applyNonConflicting(model, state, ["left"]))}
        >
          {gt`Left`}
        </Button>
        <Button
          type="button"
          size="compact"
          variant="ghost"
          disabled={!nonConflictingPending("left") && !nonConflictingPending("right")}
          onClick={() => commit(applyNonConflicting(model, state, ["left", "right"]))}
        >
          {gt`All`}
        </Button>
        <Button
          type="button"
          size="compact"
          variant="ghost"
          disabled={!nonConflictingPending("right")}
          onClick={() => commit(applyNonConflicting(model, state, ["right"]))}
        >
          {gt`Right`}
        </Button>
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
        <span className="ml-auto pr-1 text-xs text-muted-foreground tabular-nums">{status}</span>
      </div>
      <div className="flex shrink-0 border-b border-border/70 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-2 truncate px-3 py-1.5">
          {leftTitle}
        </div>
        <div style={{ width: DIVIDER_WIDTH }} className="shrink-0" />
        <div className="flex min-w-0 flex-1 items-center gap-2 truncate px-3 py-1.5">
          <span className="text-2xs font-medium">{gt`Result`}</span>
        </div>
        <div style={{ width: DIVIDER_WIDTH }} className="shrink-0" />
        <div className="flex min-w-0 flex-1 items-center gap-2 truncate px-3 py-1.5">
          {rightTitle}
        </div>
      </div>
      <div
        className="relative flex min-h-0 flex-1 font-mono"
        style={{ tabSize: TAB_SIZE, fontSize: "var(--font-size-code, 12px)" }}
      >
        <IdePane
          lines={model.leftLines}
          tokens={tokens?.left ?? null}
          regions={sideRegions("left")}
          scroll={scroll.left}
          viewportHeight={viewportHeight}
          scrollerRef={leftScrollerRef}
          onScroll={onPaneScroll("left")}
          palette={palette}
          highlightWords={highlightWords}
          gutterEdge="end"
          scrollbarEdge="start"
          actionWidth={ACTION_COLUMN_WIDTH * 2}
          onScrollTo={scrollPaneTo("left")}
        />
        <IdeDivider
          connectors={connectors("left")}
          leftTop={scroll.left.top}
          rightTop={scroll.result.top}
          height={viewportHeight}
          palette={palette}
        />
        <IdePane
          lines={resultLines}
          tokens={tokens?.result ?? null}
          regions={resultRegions}
          scroll={scroll.result}
          viewportHeight={viewportHeight}
          scrollerRef={resultScrollerRef}
          onScroll={onPaneScroll("result")}
          palette={palette}
          highlightWords={highlightWords}
          gutterEdge="start"
          scrollbarEdge="end"
          editorRef={editorRef}
          editor={{ value: state.result, onChange: onType, onKeyDown: onEditorKeyDown }}
          onScrollTo={scrollPaneTo("result")}
        />
        <IdeDivider
          connectors={connectors("right")}
          leftTop={scroll.result.top}
          rightTop={scroll.right.top}
          height={viewportHeight}
          palette={palette}
        />
        <IdePane
          lines={model.rightLines}
          tokens={tokens?.right ?? null}
          regions={sideRegions("right")}
          scroll={scroll.right}
          viewportHeight={viewportHeight}
          scrollerRef={rightScrollerRef}
          onScroll={onPaneScroll("right")}
          palette={palette}
          highlightWords={highlightWords}
          gutterEdge="start"
          scrollbarEdge="end"
          actionWidth={ACTION_COLUMN_WIDTH * 2}
          onScrollTo={scrollPaneTo("right")}
        />
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-border/70 px-3 py-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onApply(ours)}
        >
          {gt`Accept Left`}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onApply(theirs)}
        >
          {gt`Accept Right`}
        </Button>
        {confirmUnresolved ? (
          <span className="ml-auto text-xs text-muted-foreground">
            {gt`Some changes are still unresolved. Apply anyway?`}
          </span>
        ) : null}
        <Button
          type="button"
          size="sm"
          className={confirmUnresolved ? undefined : "ml-auto"}
          disabled={busy}
          onClick={onApplyClick}
        >
          {confirmUnresolved ? gt`Apply anyway` : gt`Apply`}
        </Button>
      </div>
    </div>
  );
}
