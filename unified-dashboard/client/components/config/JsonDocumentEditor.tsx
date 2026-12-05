import { useId, type Ref } from "react";
import { inputControlClassName, inputFieldClassName } from "../../../../packages/soul-ui/src/components/ui/input";

export function JsonDocumentEditor({ label, value, error, readOnly, textareaRef, onChange }: {
  label: string;
  value: string;
  error: string | null;
  readOnly: boolean;
  textareaRef: Ref<HTMLTextAreaElement>;
  onChange(value: string): void;
}) {
  const errorId = useId();
  return <div className="space-y-2">
    <span className={inputControlClassName} data-slot="input-control">
      <textarea
        ref={textareaRef}
        className={`${inputFieldClassName} block resize-none py-2 font-mono whitespace-pre [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-corner]:bg-transparent`}
        wrap="off"
        rows={20}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        readOnly={readOnly}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </span>
    {error ? <p id={errorId} role="alert" data-v3-selectable-content="true" className="text-destructive-foreground break-words">{error}</p> : null}
  </div>;
}
