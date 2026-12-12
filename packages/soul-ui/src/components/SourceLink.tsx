import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../lib/cn";
import { useInternalLinkClick } from "./InternalLinkProvider";
import { useWorkspaceFileHref } from "./link-session";

const sourceLinkClassName =
  "inline-block w-fit max-w-full rounded-floor text-accent-blue hover:underline outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

export function SourceLink({
  className,
  onClick,
  target = "_blank",
  rel = "noopener noreferrer",
  node,
  href,
  ...props
}: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
  void node;
  const handleInternalLinkClick = useInternalLinkClick();
  const fileHref = useWorkspaceFileHref(href);

  return (
    <a
      {...props}
      href={fileHref}
      className={cn(sourceLinkClassName, className)}
      target={target}
      rel={rel}
      onClick={(event) => {
        onClick?.(event);
        handleInternalLinkClick(event);
      }}
    />
  );
}
