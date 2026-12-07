import type { useTranslation } from "react-i18next";
import type { ButtonVariant } from "../ui/button";

export interface ChatInputModeInput {
  isFinished: boolean;
}

export interface ChatInputModeView {
  placeholder: string;
  buttonLabel: string;
  modeIcon: string;
  modeLabel: string;
  borderColor: string;
  buttonVariant: Extract<ButtonVariant, "default" | "warning">;
}

export function resolveChatInputMode(input: ChatInputModeInput, t: ReturnType<typeof useTranslation>["t"]): ChatInputModeView {
  const { isFinished } = input;

  const placeholder = isFinished ? t("ui.chat.continuePlaceholder") : t("ui.chat.messagePlaceholder");
  const buttonLabel = isFinished ? t("ui.chat.send") : t("ui.chat.intervention");
  const modeIcon = isFinished ? "\u{1F4AC}" : "\u270B";
  const modeLabel = isFinished ? t("ui.chat.continue") : t("ui.chat.intervention");

  // 색상 의미는 유지하되 Button variant 정본만 호출한다.
  const borderColor = isFinished ? "focus:border-accent-blue/40" : "chat-focus-warning";
  const buttonVariant = isFinished ? "default" : "warning";

  return { placeholder, buttonLabel, modeIcon, modeLabel, borderColor, buttonVariant };
}
