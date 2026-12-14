export interface FailureText {
  message: string;
  retry: string;
}

export class FailureNote {
  private readonly canvas: HTMLCanvasElement;
  private text: FailureText;
  private readonly onRetry: () => void;
  private el: HTMLDivElement | null = null;
  private messageEl: HTMLParagraphElement | null = null;
  private buttonEl: HTMLButtonElement | null = null;

  constructor(canvas: HTMLCanvasElement, text: FailureText, onRetry: () => void) {
    this.canvas = canvas;
    this.text = text;
    this.onRetry = onRetry;
  }

  show(): void {
    if (!this.el) {
      const host = this.canvas.parentElement;
      if (!host) return;
      this.el = document.createElement("div");
      this.el.className = "constellation-failure";
      const message = document.createElement("p");
      message.textContent = this.text.message;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = this.text.retry;
      button.onclick = () => this.onRetry();
      this.messageEl = message;
      this.buttonEl = button;
      this.el.append(message, button);
      host.append(this.el);
    }
    this.el.hidden = false;
    this.canvas.hidden = true;
  }

  hide(): void {
    if (this.el) this.el.hidden = true;
    this.canvas.hidden = false;
  }

  setText(text: FailureText): void {
    this.text = text;
    if (this.messageEl) this.messageEl.textContent = text.message;
    if (this.buttonEl) this.buttonEl.textContent = text.retry;
  }

  dispose(): void {
    this.el?.remove();
    this.el = null;
    this.messageEl = null;
    this.buttonEl = null;
  }
}
