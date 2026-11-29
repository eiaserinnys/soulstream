"use client";

import { useTranslation } from "react-i18next";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import { cn } from "../../lib/cn";
import {
  LiquidGlassLayer,
  liquidGlassStyle,
  supportsLiquidGlassEnhancement,
} from "../LiquidGlassCard";
import { Button } from "./button";

const DialogCreateHandle = DialogPrimitive.createHandle;

const Dialog = DialogPrimitive.Root;

const DialogPortal = DialogPrimitive.Portal;

function DialogTrigger(props: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogBackdrop({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      className={cn(
        "fixed inset-0 z-[var(--v3-layer-modal,50)] bg-black/35 backdrop-blur-[6px] backdrop-saturate-[1.2] transition-all duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0",
        className,
      )}
      data-slot="dialog-backdrop"
      {...props}
    />
  );
}

function DialogViewport({
  className,
  ...props
}: DialogPrimitive.Viewport.Props) {
  return (
    <DialogPrimitive.Viewport
      className={cn(
        "fixed inset-0 z-[var(--v3-layer-modal,50)] grid place-items-center p-4",
        // 모바일: dvh 단위로 키보드가 올라와도 다이얼로그가 가려지지 않게 한다.
        // dvh(dynamic viewport height)는 가상 키보드를 제외한 가시 영역 높이다.
        "h-dvh max-sm:h-dvh",
        className,
      )}
      data-slot="dialog-viewport"
      {...props}
    />
  );
}

function FocusRestoringPopup({ finalFocus, ref, ...props }: DialogPrimitive.Popup.Props) {
  const [opener] = useState(() => typeof document === "undefined" ? null : document.activeElement);
  const popup = useRef<HTMLDivElement | null>(null);

  return <DialogPrimitive.Popup {...props} ref={(element) => {
    if (element) popup.current = element;
    if (typeof ref === "function") return ref(element);
    if (ref) ref.current = element;
  }} finalFocus={finalFocus ?? (() => {
    const document = popup.current?.ownerDocument;
    const active = document?.activeElement;
    if (active?.isConnected && active !== document?.body && !popup.current?.contains(active)) return false;
    if (!(opener instanceof HTMLElement) || !opener.isConnected || opener === document?.body
        || opener.matches(":disabled") || opener.closest("[hidden], [inert]")
        || (opener.tabIndex < 0 && !opener.hasAttribute("tabindex") && !opener.isContentEditable)
        || opener.checkVisibility?.({ visibilityProperty: true }) === false) {
      return true;
    }
    return opener;
  })} />;
}

function DialogPopup({
  className,
  children,
  showCloseButton = true,
  bottomStickOnMobile = false,
  closeProps,
  style,
  onKeyDown,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean;
  bottomStickOnMobile?: boolean;
  closeProps?: DialogPrimitive.Close.Props;
}) {
  const { t } = useTranslation();
  const enhanced = supportsLiquidGlassEnhancement();
  const popupStyle = liquidGlassStyle("root", style as CSSProperties | undefined);

  return (
    <DialogPortal>
      <DialogBackdrop />
      <DialogViewport
        className={cn(
          bottomStickOnMobile &&
            "max-sm:place-items-end max-sm:p-0 max-sm:pt-12",
        )}
        data-modal-placement={bottomStickOnMobile ? "mobile-bottom-sheet" : "center"}
      >
        <FocusRestoringPopup
          className={cn(
            "liquid-glass-card -translate-y-[calc(1.25rem*var(--nested-dialogs))] relative flex max-h-[calc(100dvh-2rem)] min-h-0 w-full min-w-0 max-w-lg scale-[calc(1-0.1*var(--nested-dialogs))] flex-col overflow-hidden rounded-root border border-glass-border glass-shadow-lg text-popover-foreground opacity-[calc(1-0.1*var(--nested-dialogs))] transition-[scale,opacity,translate] duration-200 ease-in-out will-change-transform data-nested:data-ending-style:translate-y-8 data-nested:data-starting-style:translate-y-8 data-nested-dialog-open:origin-top data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0",
            bottomStickOnMobile &&
              "max-sm:max-w-none max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-t max-sm:border-b-0 max-sm:opacity-[calc(1-min(var(--nested-dialogs),1))] max-sm:data-ending-style:translate-y-4 max-sm:data-starting-style:translate-y-4",
            className,
          )}
          data-liquid-glass-enhanced={enhanced ? "true" : "false"}
          data-slot="dialog-popup"
          style={popupStyle}
          {...props}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (event.defaultPrevented || event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
            const popup = event.currentTarget;
            if (!(event.target instanceof Node) || !popup.contains(event.target)) return;
            const tabbable = [...popup.querySelectorAll<HTMLElement>("*")].filter((element) =>
              element.tabIndex >= 0 && !element.matches(":disabled") && !element.closest("[inert], [hidden]")
              && getComputedStyle(element).visibility !== "hidden" && element.getClientRects().length > 0,
            );
            const first = tabbable[0];
            const last = tabbable[tabbable.length - 1];
            if (event.shiftKey && (event.target === first || event.target === popup) && last) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && event.target === last && first) {
              event.preventDefault();
              first.focus();
            }
          }}
        >
          {/* Overlay glass stays CSS/backdrop based: the shared WebGL canvas samples wallpaper only, not content behind modal z-layers. */}
          <LiquidGlassLayer enhanced={enhanced} />
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              aria-label={t("ui.common.close")}
              className="absolute end-2 top-2"
              render={<Button size="icon" variant="ghost" />}
              {...closeProps}
            >
              <XIcon />
            </DialogPrimitive.Close>
          )}
        </FocusRestoringPopup>
      </DialogViewport>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-2 p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-panel])]:pb-3 max-sm:pb-4",
        className,
      )}
      data-slot="dialog-header"
      {...props}
    />
  );
}

function DialogFooter({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & {
  variant?: "default" | "bare";
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col-reverse gap-2 px-6 sm:flex-row sm:justify-end",
        variant === "default" && "border-t border-[var(--lg-line)] bg-transparent py-4",
        variant === "bare" &&
          "in-[[data-slot=dialog-popup]:has([data-slot=dialog-panel])]:pt-3 pt-4 pb-6",
        className,
      )}
      data-slot="dialog-footer"
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      className={cn(
        "font-heading font-semibold text-xl leading-none",
        className,
      )}
      data-slot="dialog-title"
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      className={cn("text-muted-foreground text-sm", className)}
      data-slot="dialog-description"
      {...props}
    />
  );
}

function DialogPanel({
  className,
  scrollFade = true,
  scrollable = true,
  ...props
}: React.ComponentProps<"div"> & { scrollFade?: boolean; scrollable?: boolean }) {
  const syncScrollFade = (element: HTMLDivElement) => {
    if (!scrollFade) return;
    const fadeSize = Number.parseFloat(
      getComputedStyle(element).getPropertyValue("--fade-size"),
    ) || 24;
    const remaining = Math.max(
      0,
      element.scrollHeight - element.clientHeight - element.scrollTop,
    );
    element.style.setProperty(
      "--scroll-area-overflow-y-start",
      `${Math.min(fadeSize, element.scrollTop)}px`,
    );
    element.style.setProperty(
      "--scroll-area-overflow-y-end",
      `${Math.min(fadeSize, remaining)}px`,
    );
  };

  return (
    <div
      className={cn(
        "min-h-0 flex-auto overscroll-contain rounded-[inherit] outline-none",
        scrollable ? "overflow-y-auto" : "overflow-hidden",
        scrollFade &&
          "mask-t-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-y-start)))] mask-b-from-[calc(100%-min(var(--fade-size),var(--scroll-area-overflow-y-end)))] [--fade-size:1.5rem] [--scroll-area-overflow-y-start:0px] [--scroll-area-overflow-y-end:0px]",
      )}
      data-slot="dialog-panel-scroll"
      onScroll={(event) => syncScrollFade(event.currentTarget)}
      ref={(element) => {
        if (element) syncScrollFade(element);
      }}
    >
      <div
        className={cn(
          "p-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-header])]:pt-1 in-[[data-slot=dialog-popup]:has([data-slot=dialog-footer]:not(.border-t))]:pb-1",
          className,
        )}
        data-slot="dialog-panel"
        {...props}
      />
    </div>
  );
}

export {
  DialogCreateHandle,
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogBackdrop,
  DialogPopup,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogViewport,
};
