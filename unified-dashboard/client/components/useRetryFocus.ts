import { useLayoutEffect, useRef, useState } from "react";

export function captureRetryFocus(button: HTMLButtonElement, errorRegion = button.closest('[role="alert"]')) {
  return (target: HTMLElement) => {
    const document = button.ownerDocument;
    const active = document.activeElement;
    if (active === document.body || active === button || (errorRegion && !errorRegion.isConnected && errorRegion.contains(active))) {
      target.focus();
    }
  };
}

export function useRetryFocus(ready: boolean) {
  const target = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState<{
    restore: ReturnType<typeof captureRetryFocus>;
    succeeded: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    if (!ready || !attempt?.succeeded || !target.current) return;
    attempt.restore(target.current);
    setAttempt(null);
  });

  async function run(button: HTMLButtonElement, request: () => Promise<boolean>, errorRegion?: Element | null) {
    if (attempt) return;
    const restore = captureRetryFocus(button, errorRegion);
    setAttempt({ restore, succeeded: false });
    let succeeded = false;
    try {
      succeeded = await request();
    } finally {
      setAttempt(succeeded ? { restore, succeeded: true } : null);
    }
  }

  return { target, pending: attempt !== null && !attempt.succeeded, run };
}
