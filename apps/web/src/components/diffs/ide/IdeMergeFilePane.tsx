import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewMergeConflictsResult } from "@t3tools/contracts/review";
import { useGT } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import { reviewEnvironment } from "~/state/review";
import { useAtomCommand } from "~/state/use-atom-command";

import { DiffPanelLoadingState } from "../../DiffPanelShell";
import { IdeMergeView } from "./IdeMergeView";

export interface MergeConflictTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** Changes whenever the working tree does, so the conflict list is read again. */
  readonly revision: string;
  readonly canWrite: boolean;
}

export function ConflictBadge() {
  const gt = useGT();
  return (
    <span className="shrink-0 rounded-sm bg-destructive/12 px-1.5 text-2xs font-medium text-destructive">
      {gt({ context: "badge on a file with merge conflicts" })`Conflict`}
    </span>
  );
}

export interface MergeConflicts {
  readonly conflicts: ReviewMergeConflictsResult | null;
  readonly refresh: () => void;
}

/** The unmerged paths of an in-progress merge, rebase, cherry-pick or revert. */
export function useMergeConflicts(target: MergeConflictTarget | null): MergeConflicts {
  const getMergeConflicts = useAtomCommand(reviewEnvironment.mergeConflicts);
  const [nonce, setNonce] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    value: ReviewMergeConflictsResult;
  } | null>(null);
  const environmentId = target?.environmentId;
  const cwd = target?.cwd;
  const key = target
    ? JSON.stringify([target.environmentId, target.cwd, target.revision, nonce])
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the repository's unmerged paths from the environment
  useEffect(() => {
    if (!environmentId || !cwd || key === null) return;
    let cancelled = false;
    void getMergeConflicts({ environmentId, input: { cwd } }).then((result) => {
      if (!cancelled && result._tag === "Success") setLoaded({ key, value: result.value });
    });
    return () => {
      cancelled = true;
    };
  }, [getMergeConflicts, key, environmentId, cwd]);

  return {
    // A stale list stays until the new one arrives, so the view does not flicker per edit.
    conflicts: target ? (loaded?.value ?? null) : null,
    refresh: () => setNonce((value) => value + 1),
  };
}

interface LoadedConflict {
  readonly path: string;
  readonly base: string;
  readonly ours: string;
  readonly theirs: string;
  readonly eol: "\n" | "\r\n";
}

const normalizeEol = (text: string | null) => (text ?? "").replaceAll("\r\n", "\n");

function failureMessage(result: Parameters<typeof squashAtomCommandFailure>[0]): string {
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error ? failure.message : String(failure);
}

export function IdeMergeFilePane({
  target,
  path,
  conflicts,
  theme,
  toolbarStart,
  onResolved,
}: {
  target: MergeConflictTarget;
  path: string;
  conflicts: ReviewMergeConflictsResult;
  theme: "light" | "dark";
  toolbarStart: ReactNode;
  onResolved: () => void;
}) {
  const gt = useGT();
  const getConflictFile = useAtomCommand(reviewEnvironment.mergeConflictFile);
  const resolveConflict = useAtomCommand(reviewEnvironment.resolveMergeConflict);
  const [loaded, setLoaded] = useState<LoadedConflict | null>(null);
  const [error, setError] = useState<{ path: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the three index stages of the conflicted file from the environment
  useEffect(() => {
    let cancelled = false;
    void getConflictFile({
      environmentId: target.environmentId,
      input: { cwd: target.cwd, path },
    }).then((result) => {
      if (cancelled) return;
      if (result._tag !== "Success") {
        setError({ path, message: failureMessage(result) });
        return;
      }
      const { base, ours, theirs } = result.value;
      setError(null);
      setLoaded({
        path,
        base: normalizeEol(base),
        ours: normalizeEol(ours),
        theirs: normalizeEol(theirs),
        eol: [ours, theirs, base].some((text) => text?.includes("\r\n")) ? "\r\n" : "\n",
      });
    });
    return () => {
      cancelled = true;
    };
  }, [getConflictFile, path, target.cwd, target.environmentId]);

  const header = (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-2">
      {toolbarStart}
    </div>
  );
  if (error?.path === path) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <p className="p-3 text-xs text-muted-foreground">{error.message}</p>
      </div>
    );
  }
  if (loaded?.path !== path) {
    return <DiffPanelLoadingState label={gt`Loading conflict...`} />;
  }

  const apply = async (text: string) => {
    setBusy(true);
    const result = await resolveConflict({
      environmentId: target.environmentId,
      input: {
        cwd: target.cwd,
        path,
        contents: loaded.eol === "\r\n" ? text.replaceAll("\n", "\r\n") : text,
      },
    });
    setBusy(false);
    if (result._tag !== "Success") {
      setError({ path, message: failureMessage(result) });
      return;
    }
    onResolved();
  };

  const title = (role: string, label: string) => (
    <>
      <span className="shrink-0 text-2xs font-medium">{role}</span>
      {label ? (
        <span className="truncate font-mono text-2xs text-muted-foreground">{label}</span>
      ) : null}
    </>
  );

  return (
    <IdeMergeView
      key={path}
      filePath={path}
      base={loaded.base}
      ours={loaded.ours}
      theirs={loaded.theirs}
      theme={theme}
      busy={busy || !target.canWrite}
      onApply={(text) => void apply(text)}
      toolbarStart={toolbarStart}
      leftTitle={title(gt`Your version`, conflicts.oursLabel)}
      rightTitle={title(gt`Changes from`, conflicts.theirsLabel)}
    />
  );
}
