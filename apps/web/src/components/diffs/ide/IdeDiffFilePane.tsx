import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import { useGT } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { resolveFileDiffPath } from "~/lib/diffRendering";

import { DiffPanelLoadingState } from "../../DiffPanelShell";
import {
  changeFileSaveSession,
  useFileSaveSession,
  type FileSaveTarget,
} from "../../files/fileSaveSessions";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { IdeDiffView } from "./IdeDiffView";
import {
  ConflictBadge,
  IdeMergeFilePane,
  type MergeConflictTarget,
  type MergeConflicts,
} from "./IdeMergeFilePane";

interface LoadedDocument {
  readonly path: string;
  readonly oldText: string;
  /** Normalized to `\n`; `eol` restores the file's own endings on save. */
  readonly newText: string;
  readonly eol: "\n" | "\r\n";
}

const normalizeEol = (text: string) => text.replaceAll("\r\n", "\n");

function SaveSessionLease({
  target,
  onPendingChange,
}: {
  target: FileSaveTarget;
  onPendingChange: (relativePath: string, pending: boolean) => void;
}) {
  useFileSaveSession(target, onPendingChange);
  return null;
}

export function IdeDiffFilePane({
  files,
  selectedPath,
  onSelectPath,
  loadDiffFiles,
  oldLabel,
  newLabel,
  theme,
  ignoreWhitespace,
  editTarget,
  mergeTarget,
  mergeConflicts,
}: {
  files: ReadonlyArray<{ readonly fileDiff: FileDiffMetadata }>;
  selectedPath: string | null;
  onSelectPath: (path: string) => void;
  loadDiffFiles: FileDiffContentsLoader | undefined;
  oldLabel: string;
  newLabel: string;
  theme: "light" | "dark";
  ignoreWhitespace: boolean;
  /** Where the right side saves, or null when it is not the working-tree file. */
  editTarget: (fileDiff: FileDiffMetadata) => FileSaveTarget | null;
  /** The working tree whose unmerged files open in the merge view, or null for history. */
  mergeTarget: MergeConflictTarget | null;
  mergeConflicts: MergeConflicts;
}) {
  const gt = useGT();
  const index = Math.max(
    0,
    files.findIndex((file) => resolveFileDiffPath(file.fileDiff) === selectedPath),
  );
  const fileDiff = files[index]?.fileDiff;
  const filePath = fileDiff ? resolveFileDiffPath(fileDiff) : "";
  const [doc, setDoc] = useState<LoadedDocument | null>(null);
  const [loadError, setLoadError] = useState<{ path: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const { conflicts, refresh: refreshConflicts } = mergeConflicts;
  // Saves in flight make the refreshed diff report contents we already show (or older ones).
  const savingRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads both full file versions from the environment for the selected file
  useEffect(() => {
    if (!fileDiff) return;
    const path = resolveFileDiffPath(fileDiff);
    const load = fileDiff.isPartial
      ? loadDiffFiles?.(fileDiff)
      : Promise.resolve({
          oldFile: { name: path, contents: fileDiff.deletionLines.join("") },
          newFile: { name: path, contents: fileDiff.additionLines.join("") },
        });
    if (!load) return;
    let cancelled = false;
    load.then(
      (loaded) => {
        if (cancelled) return;
        const rawNewText = loaded.newFile.contents;
        const oldText = normalizeEol(loaded.oldFile ? loaded.oldFile.contents : rawNewText);
        const newText = normalizeEol(rawNewText);
        const eol = rawNewText.includes("\r\n") ? "\r\n" : "\n";
        setLoadError(null);
        setDoc((previous) =>
          previous && previous.path === path && (savingRef.current || previous.newText === newText)
            ? { ...previous, oldText }
            : { path, oldText, newText, eol },
        );
      },
      (error: unknown) => {
        if (cancelled) return;
        // A refresh racing an edit fails the patch check; render keeps showing the loaded
        // document and only surfaces this when there is none for the file.
        setLoadError({ path, message: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [fileDiff, loadDiffFiles]);

  const onPendingChange = useStableCallback((_relativePath: string, pending: boolean) => {
    savingRef.current = pending;
    setSaving(pending);
  });

  if (!fileDiff) return null;
  const target = editTarget(fileDiff);
  const previousPath = fileDiff.prevName ?? filePath;
  const select = (offset: number) => {
    const next = files[index + offset];
    if (next) onSelectPath(resolveFileDiffPath(next.fileDiff));
  };

  const conflicted = conflicts?.paths.includes(filePath) ?? false;
  const fileNavigation = (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Previous file`}
            disabled={index === 0}
            onClick={() => select(-1)}
          />
        }
        label={gt`Previous file`}
      >
        <ChevronLeftIcon className="size-3.5" />
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Next file`}
            disabled={index >= files.length - 1}
            onClick={() => select(1)}
          />
        }
        label={gt`Next file`}
      >
        <ChevronRightIcon className="size-3.5" />
      </SharedTooltipTrigger>
      <span className="max-w-64 truncate px-1 text-xs font-medium">{filePath}</span>
      {conflicted ? <ConflictBadge /> : null}
      <span className="text-2xs text-muted-foreground tabular-nums">
        {index + 1}/{files.length}
      </span>
      <span className="mx-1 h-4 w-px bg-border" />
    </>
  );

  if (mergeTarget && conflicts && conflicted) {
    return (
      <IdeMergeFilePane
        target={mergeTarget}
        path={filePath}
        conflicts={conflicts}
        theme={theme}
        toolbarStart={fileNavigation}
        onResolved={refreshConflicts}
      />
    );
  }

  const lease = target ? (
    <SaveSessionLease
      key={JSON.stringify(target)}
      target={target}
      onPendingChange={onPendingChange}
    />
  ) : null;

  const unavailable =
    fileDiff.isPartial && !loadDiffFiles
      ? gt`Full file contents are unavailable for this selection.`
      : loadError?.path === filePath && doc?.path !== filePath
        ? loadError.message
        : null;
  if (unavailable !== null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-2">
          {fileNavigation}
        </div>
        <p className="p-3 text-xs text-muted-foreground">{unavailable}</p>
      </div>
    );
  }
  if (doc?.path !== filePath) {
    return <DiffPanelLoadingState label={gt`Loading file contents...`} />;
  }
  const onNewTextChange = target
    ? (text: string) => {
        setDoc({ ...doc, newText: text });
        changeFileSaveSession(target, doc.eol === "\r\n" ? text.replaceAll("\n", "\r\n") : text);
      }
    : undefined;
  return (
    <>
      {lease}
      <IdeDiffView
        key={filePath}
        filePath={filePath}
        oldText={doc.oldText}
        newText={doc.newText}
        theme={theme}
        ignoreWhitespace={ignoreWhitespace}
        onNewTextChange={onNewTextChange}
        toolbarStart={fileNavigation}
        toolbarEnd={
          saving ? <span className="pl-2 text-2xs text-muted-foreground">{gt`Saving…`}</span> : null
        }
        oldTitle={
          <>
            <span className="shrink-0 text-2xs font-medium">{oldLabel}</span>
            <span className="truncate font-mono text-2xs text-muted-foreground">
              {previousPath}
            </span>
          </>
        }
        newTitle={
          <>
            <span className="shrink-0 text-2xs font-medium">{newLabel}</span>
            <span className="truncate font-mono text-2xs text-muted-foreground">{filePath}</span>
            {!target ? (
              <span className="shrink-0 text-2xs text-muted-foreground">{gt`Read-only`}</span>
            ) : null}
          </>
        }
      />
    </>
  );
}
