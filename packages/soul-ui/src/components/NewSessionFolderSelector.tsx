import { useTranslation } from "react-i18next";
import { useMemo } from "react";

import { cn } from "../lib/cn";
import { buildFolderTreeOptions } from "../lib/folder-tree-options";
import type { CatalogFolder } from "../shared/types";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "./ui/select";

export interface NewSessionFolderSelectorProps {
  folders: readonly CatalogFolder[];
  selectedFolderId: string | null;
  onFolderChange: (folderId: string | null) => void;
  label?: string;
  placeholder?: string;
  triggerId?: string;
}

export function NewSessionFolderSelector({
  folders,
  selectedFolderId,
  onFolderChange,
  label,
  placeholder,
  triggerId,
}: NewSessionFolderSelectorProps) {
  const { t } = useTranslation();
  const options = useMemo(() => buildFolderTreeOptions(folders), [folders]);
  const selectedFolder = selectedFolderId
    ? folders.find((folder) => folder.id === selectedFolderId)
    : null;

  return (
    <div className="flex flex-col gap-1.5">
      {triggerId ? null : <label className="text-xs font-medium text-muted-foreground">{label ?? t("ui.folder.label")}</label>}
      <Select
        value={selectedFolderId ?? ""}
        onValueChange={(value) => onFolderChange(value || null)}
      >
        <SelectTrigger id={triggerId}>
          <span className={cn("flex-1 truncate", !selectedFolder && "text-muted-foreground/72")}>
            {selectedFolder?.name ?? placeholder ?? t("ui.folder.select")}
          </span>
        </SelectTrigger>
        <SelectPopup>
          {options.map(({ folder, depth }) => (
            <SelectItem key={folder.id} value={folder.id}>
              <span
                className="block truncate"
                data-testid={`new-session-folder-option-${folder.id}`}
                style={{ paddingLeft: depth > 0 ? `${depth * 1}rem` : undefined }}
              >
                {folder.name}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
