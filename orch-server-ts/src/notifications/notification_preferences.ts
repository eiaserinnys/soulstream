import { isRecord } from "@soulstream/wire-schema/json-record";

const defaults = {
  need_to_intervene: true,
  ready_for_review: true,
  errors_and_auth: true,
  session_complete: false,
  activity_updates: false,
};

export type NotificationCategory = keyof typeof defaults;
export type NotificationPreferences = { categories: typeof defaults; mutedFolderIds: string[] };
export type NotificationPreferencesPatch = {
  categories?: Partial<typeof defaults>;
  mutedFolderIds?: string[];
};

function isFolderId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function parseNotificationPreferencesPatch(value: unknown): NotificationPreferencesPatch | null {
  if (!isRecord(value)) return null;
  const patch: NotificationPreferencesPatch = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "mutedFolderIds" && Array.isArray(entry) && entry.every(isFolderId)) {
      patch.mutedFolderIds = [...new Set(entry)];
    } else if (key === "categories" && isRecord(entry)) {
      const categories: Partial<typeof defaults> = {};
      for (const [category, enabled] of Object.entries(entry)) {
        if (!Object.hasOwn(defaults, category) || typeof enabled !== "boolean") return null;
        categories[category as NotificationCategory] = enabled;
      }
      patch.categories = categories;
    } else {
      return null;
    }
  }
  return patch;
}

export function normalizeNotificationPreferences(value: unknown): NotificationPreferences {
  const categories = { ...defaults };
  const source = isRecord(value) ? value : {};
  if (isRecord(source.categories)) {
    for (const key of Object.keys(defaults) as NotificationCategory[]) {
      const entry = source.categories[key];
      if (typeof entry === "boolean") categories[key] = entry;
    }
  }
  const mutedFolderIds = Array.isArray(source.mutedFolderIds)
    ? [...new Set(source.mutedFolderIds.filter(isFolderId))]
    : [];
  return { categories, mutedFolderIds };
}
