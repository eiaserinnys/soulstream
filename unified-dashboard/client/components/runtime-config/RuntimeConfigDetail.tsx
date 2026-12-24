import { useRef, type FocusEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { busyButtonClassName } from "../config/busy-button";
import { SettingFieldWidget, type SettingField } from "../config/SettingFieldWidget";
import { SettingsAlert, SettingsDetailHeader, SettingsGroupBox } from "../config/SettingsListDetail";
import { RuntimeConfigFieldList } from "./RuntimeConfigFields";

import {
  NODE_ATOM_OVERRIDE_FIELDS,
  NODE_FIELDS,
  NODE_WORKER_OVERRIDE_FIELDS,
  type FieldDraft,
  type RuntimeField,
  type RuntimeSelection,
} from "./runtimeConfigModel";

export interface RuntimeConfigErrorNotice {
  message: string;
  detail?: string;
}

export interface RuntimeConfigDetailProps {
  selection: RuntimeSelection;
  selectionTitle: string;
  loading: boolean;
  ready: boolean;
  loadError: string | null;
  targetFields: readonly RuntimeField[];
  currentDraft: FieldDraft | null;
  newNodeId: string;
  pending: "save" | "delete" | null;
  saved: boolean | "deleted";
  canSave: boolean;
  conflict: boolean;
  error: RuntimeConfigErrorNotice | null;
  nodeIdError: string | null;
  deleteArmed: boolean;
  selectedNodeExists: boolean;
  reloadRef: RefObject<HTMLButtonElement | null>;
  saveRef: RefObject<HTMLButtonElement | null>;
  formRef: RefObject<HTMLFormElement | null>;
  onReload: () => void;
  onSave: () => void;
  onRememberFocus: (event: FocusEvent<HTMLFormElement>) => void;
  onNodeIdChange: (value: string) => void;
  onValueChange: (field: RuntimeField, value: string) => void;
  onSecretChange: (field: RuntimeField, value: string) => void;
  onSecretRemove: (field: RuntimeField, remove: boolean) => void;
  onDeleteStart: () => void;
  onDeleteCancel: () => void;
  onDeleteConfirm: () => void;
}

const revealSaved = (element: HTMLElement | null) => { element?.scrollIntoView?.({ block: "nearest" }); };
const revealDeleted = (element: HTMLElement | null) => { element?.scrollIntoView?.({ block: "center" }); };

export function RuntimeConfigDetail({
  selection,
  selectionTitle,
  loading,
  ready,
  loadError,
  targetFields,
  currentDraft,
  newNodeId,
  pending,
  saved,
  canSave,
  conflict,
  error,
  nodeIdError,
  deleteArmed,
  selectedNodeExists,
  reloadRef,
  saveRef,
  formRef,
  onReload,
  onSave,
  onRememberFocus,
  onNodeIdChange,
  onValueChange,
  onSecretChange,
  onSecretRemove,
  onDeleteStart,
  onDeleteCancel,
  onDeleteConfirm,
}: RuntimeConfigDetailProps) {
  const { t } = useTranslation();
  const deleteRef = useRef<HTMLButtonElement>(null);
  const disabled = pending !== null || loading;

  const reloadButton = (
    <Button
      ref={reloadRef}
      type="button"
      size="sm"
      variant="outline"
      className={busyButtonClassName}
      aria-disabled={loading || pending !== null || undefined}
      onClick={onReload}
    >
      {t("jobs.common.reload")}
    </Button>
  );

  if (loading) return <FrameLoading inline label={t("jobs.common.loading")} />;

  if (!ready || !currentDraft) {
    return (
      <div className="space-y-4">
        <SettingsDetailHeader title={selectionTitle} />
        <SettingsAlert>{loadError ?? t("admin.runtimeConfig.loadError")}</SettingsAlert>
        <div className="flex justify-end">{reloadButton}</div>
      </div>
    );
  }

  const actionRow = (
    <>
      {conflict ? <SettingsAlert scrollIntoView>{t("jobs.common.conflict")}</SettingsAlert> : null}
      {error ? (
        <SettingsAlert scrollIntoView>
          <div>{error.message}</div>
          {error.detail ? <div className="mt-1">{error.detail}</div> : null}
        </SettingsAlert>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {saved === true ? <p ref={revealSaved} role="status" className="mr-auto text-sm text-foreground">{t("jobs.common.saved")}</p> : null}
        {reloadButton}
        <Button
          ref={saveRef}
          type="submit"
          size="sm"
          className={busyButtonClassName}
          disabled={pending === null && (!canSave || conflict || loading)}
          aria-disabled={pending !== null || undefined}
        >
          {pending === "save" ? t("jobs.common.saving") : t("jobs.common.save")}
        </Button>
      </div>
    </>
  );

  const deleteButton = selectedNodeExists ? (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className={busyButtonClassName}
      disabled={pending !== null || loading || conflict}
      aria-disabled={pending !== null || undefined}
      ref={deleteRef}
      onClick={onDeleteStart}
    >
      {t("admin.runtimeConfig.deleteNode")}
    </Button>
  ) : undefined;

  const nodeIdField: SettingField = {
    key: "__nodeId",
    field_name: "nodeId",
    label: t("admin.runtimeConfig.nodeId"),
    description: "",
    value: null,
    value_type: "str",
    sensitive: false,
    hot_reloadable: true,
    read_only: disabled,
  };
  const nodeIdRow = selection.kind === "new-node" ? (
    <SettingFieldWidget
      key="__nodeId"
      field={nodeIdField}
      value={newNodeId}
      onChange={onNodeIdChange}
      statusSlot={nodeIdError && <SettingsAlert>{nodeIdError}</SettingsAlert>}
    />
  ) : undefined;
  const fieldProps = {
    draft: currentDraft,
    disabled,
    onValueChange,
    onSecretChange,
    onSecretRemove,
  };

  return (
    <>
      <SettingsDetailHeader title={selectionTitle} selectableTitle={selection.kind !== "central"} actions={deleteButton} />
      {saved === "deleted" && <p role="status" ref={revealDeleted} className="text-sm text-foreground">{t("admin.runtimeConfig.deleted")}</p>}
      <form
        ref={formRef}
        className="space-y-4"
        aria-busy={loading || pending !== null || undefined}
        onFocusCapture={onRememberFocus}
        onSubmit={event => {
          event.preventDefault();
          onSave();
        }}
      >
        {deleteArmed ? (
          <SettingsAlert scrollIntoView>
            {t("admin.runtimeConfig.deleteConfirm", { nodeId: selectionTitle })}
            <div className="mt-2 flex flex-wrap justify-end gap-2">
              <Button type="button" size="sm" variant="outline" disabled={pending !== null} onClick={() => { onDeleteCancel(); deleteRef.current?.focus(); }}>
                {t("jobs.common.cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className={busyButtonClassName}
                aria-disabled={pending !== null || undefined}
                disabled={pending === "delete"}
                onClick={onDeleteConfirm}
              >
                {pending === "delete" ? t("admin.runtimeConfig.deleting") : t("jobs.common.delete")}
              </Button>
            </div>
          </SettingsAlert>
        ) : null}
        {selection.kind === "central" ? (
          <SettingsGroupBox>
            <RuntimeConfigFieldList fields={targetFields} {...fieldProps} />
            {actionRow}
          </SettingsGroupBox>
        ) : (
          <>
            <SettingsGroupBox title={t("admin.runtimeConfig.nodeFields")}>
              <RuntimeConfigFieldList fields={NODE_FIELDS} leading={nodeIdRow} {...fieldProps} />
            </SettingsGroupBox>
            <SettingsGroupBox title={t("admin.runtimeConfig.overridesSection")}>
              <RuntimeConfigFieldList fields={NODE_ATOM_OVERRIDE_FIELDS} {...fieldProps} />
              <p className="mt-3 mb-1 text-sm font-medium">{t("admin.runtimeConfig.overridesWorker")}</p>
              <RuntimeConfigFieldList fields={NODE_WORKER_OVERRIDE_FIELDS} {...fieldProps} />
              {actionRow}
            </SettingsGroupBox>
          </>
        )}
      </form>
    </>
  );
}
