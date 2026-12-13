export interface FailureText {
  message: string;
  retry: string;
}

export class FailureNote {
  private readonly canvas: HTMLCanvasElement;
  private readonly text: FailureText;
  private readonly onRetry: () => void;
  private el: HTMLDivElement | null = null;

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

  dispose(): void {
    this.el?.remove();
    this.el = null;
  }
}
