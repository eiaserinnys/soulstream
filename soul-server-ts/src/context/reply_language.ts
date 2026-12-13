import type { ContextItem } from "@soulstream/wire-schema";
import type { InterventionMessage, Task } from "../task/task_models.js";

const names = { ko: "Korean", en: "English", ja: "Japanese", "zh-Hans": "Simplified Chinese" } as const;

export function updateReplyLanguage(task: Task, interventions: InterventionMessage[]): void {
  const language = [...interventions].reverse().find(message => message.callerInfo?.language)?.callerInfo?.language;
  if (language) task.replyLanguage = language;
}

export function replyLanguageItem(task: Task): ContextItem | undefined {
  const language = task.replyLanguage;
  if (!language) return undefined;
  const name = names[language];
  return { key: "reply_language", content: `This user's language setting is ${name} (${language}). If the user explicitly requests a language, reply in that language. Otherwise, reply in the language the user writes in. Use ${name} when the message's language is unclear and for text the user reads that is not a reply to their message, such as card results, questions, and reports on cards started without a human message. Code, commit messages, file paths, identifiers, internal agent notes, and artifacts with their own language format keep their existing or required language.` };
}
