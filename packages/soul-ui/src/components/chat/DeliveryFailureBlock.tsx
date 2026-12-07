import { useTranslation } from "react-i18next";
import { memo } from "react";
import { Button } from "../ui/button";

export type DeliveryFailureActions = {
  onRetry?: () => void;
  onRestore?: () => void;
  onDismiss?: () => void;
};

export const DeliveryFailureBlock = memo(function DeliveryFailureBlock({
  text,
  manuscript = false,
  onRetry,
  onRestore,
  onDismiss,
}: DeliveryFailureActions & {
  text?: string;
  manuscript?: boolean;
}) {
  const { t } = useTranslation();
  if (!onRetry && !onRestore && !onDismiss) return null;
  return (
    <>
      <div
        className={manuscript ? "chat-message-selectable mt-1 text-right text-xs text-destructive" : "chat-message-selectable mt-1 text-right text-xs text-white/90"}
        role="status"
      >
        {text ?? t("ui.chat.deliveryUnconfirmed")}
      </div>
      <div className="mt-2 flex flex-wrap justify-end gap-2">
        {onRetry && (
          <Button variant={manuscript ? "outline" : "glass"} onClick={onRetry}>
            {t("ui.chat.resend")}
          </Button>
        )}
        {onRestore && (
          <Button variant={manuscript ? "outline" : "glass"} onClick={onRestore}>
            {t("ui.chat.restoreInput")}
          </Button>
        )}
        {onDismiss && (
          <Button variant={manuscript ? "outline" : "glass"} onClick={onDismiss}>
            {t("ui.common.close")}
          </Button>
        )}
      </div>
    </>
  );
});
