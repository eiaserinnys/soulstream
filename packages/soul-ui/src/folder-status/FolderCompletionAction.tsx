import { useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Loader2, RotateCcw } from "lucide-react";

import { Button } from "../components/ui/button";
import { DashboardIconCap } from "../components/DashboardIconCap";
import { Badge } from "../components/ui/badge";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { cn } from "../lib/cn";
import {
  type FolderSnapshot,
  type FolderStatus,
  useFolderCardStore,
} from "../stores/folder-card-store";

interface FolderCompletionActionProps {
  task: {
    id: string;
    title: string;
    status?: FolderStatus | null;
    version?: number | null;
  };
  className?: string;
  buttonClassName?: string;
  onStatusChanged?: (snapshot: FolderSnapshot | null) => Promise<void> | void;
}

function statusErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function normalizeFolderStatus(
  status: FolderStatus | null | undefined,
): FolderStatus {
  return status === "completed" ? "completed" : "open";
}

export function createFolderLifecycleIdempotencyKey(
  folderId: string,
  status: FolderStatus,
  expectedVersion: number,
): string {
  const randomId = globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `task:${folderId}:status:${status}:v${expectedVersion}:${randomId}`;
}

export function FolderCompletionBadge({
  status,
  className,
}: {
  status: FolderStatus | null | undefined;
  className?: string;
}) {
  const { t } = useTranslation();
  const normalized = normalizeFolderStatus(status);
  return (
    <Badge
      variant={normalized === "completed" ? "success" : "outline"}
      size="sm"
      className={cn("h-5 px-1.5 text-[10px]", className)}
    >
      {t(normalized === "completed" ? "shared.folderCompletion.completed" : "shared.folderCompletion.open")}
    </Badge>
  );
}

export function FolderCompletionAction({
  task,
  className,
  buttonClassName,
  onStatusChanged,
}: FolderCompletionActionProps) {
  const { t } = useTranslation();
  const loadFolder = useFolderCardStore((s) => s.loadFolder);
  const setFolderStatus = useFolderCardStore((s) => s.setFolderStatus);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentStatus = normalizeFolderStatus(task.status);
  const nextStatus: FolderStatus = currentStatus === "completed" ? "open" : "completed";
  const actionLabel = t(nextStatus === "completed" ? "folders.planner.completeFolder" : "shared.folderCompletion.reopen");
  const Icon = nextStatus === "completed" ? CheckCircle2 : RotateCcw;

  const stopPointer = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
  };

  const handleConfirm = async () => {
    setPending(true);
    setError(null);
    try {
      const version = typeof task.version === "number"
        ? task.version
        : (await loadFolder(task.id, { force: true }))?.folder.version;
      if (typeof version !== "number") {
        throw new Error(t("folders.errors.noVersion"));
      }
      const snapshot = await setFolderStatus({
        folderId: task.id,
        expectedVersion: version,
        status: nextStatus,
        idempotencyKey: createFolderLifecycleIdempotencyKey(
          task.id,
          nextStatus,
          version,
        ),
      });
      await onStatusChanged?.(snapshot);
      setOpen(false);
    } catch (caught) {
      setError(statusErrorMessage(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={cn("flex shrink-0 items-center gap-1.5", className)}>
      <FolderCompletionBadge status={currentStatus} />
      <DashboardIconCap
        label={actionLabel}
        className={buttonClassName}
        disabled={pending}
        onPointerDown={stopPointer}
        onClick={(event) => {
          event.stopPropagation();
          setError(null);
          setOpen(true);
        }}
      >
        {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
      </DashboardIconCap>

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup className="max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t(nextStatus === "completed" ? "shared.folderCompletion.confirmComplete" : "shared.folderCompletion.confirmReopen")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(nextStatus === "completed" ? "shared.folderCompletion.completeDescription" : "shared.folderCompletion.reopenDescription", { title: task.title })}
            </AlertDialogDescription>
            {error ? (
              <p data-testid="task-status-error" className="text-sm text-accent-red">
                {error}
              </p>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter variant="bare">
            <Button
              variant="outline"
              disabled={pending}
              onPointerDown={stopPointer}
              onClick={() => setOpen(false)}
            >
              {t("folders.common.cancel")}
            </Button>
            <Button
              variant={nextStatus === "completed" ? "success" : "default"}
              disabled={pending}
              onPointerDown={stopPointer}
              onClick={() => void handleConfirm()}
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {actionLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
