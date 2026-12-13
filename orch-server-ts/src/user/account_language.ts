import { normalizeUserPreferences, type UserPreferencesRepository } from "./user_preferences_routes.js";

export async function resolveAccountLanguage(repository: UserPreferencesRepository, email: string) {
  const preferences = await repository.get(email.toLowerCase());
  return normalizeUserPreferences(preferences?.prefs).language;
}
