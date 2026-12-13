import { createProgram, createTarget, screenQuad, target, type Program, type RenderTarget, type UniformFrame } from "../gl";
import { BLUR_FRAGMENT, FINISH_FRAGMENT } from "../glsl";
import type { SceneFrame } from "../scene";

export interface Post {
  scene: RenderTarget | null;
  lensed: RenderTarget | null;
  resize(cssWidth: number, cssHeight: number): number;
  draw(frame: SceneFrame, uniforms: UniformFrame): void;
  dispose(): void;
}

export function createPost(gl: WebGL2RenderingContext): Post {
  const blur: Program = createProgram(gl, BLUR_FRAGMENT);
  const finish: Program = createProgram(gl, FINISH_FRAGMENT);
  let glow: RenderTarget[] = [];
  let hdr = !!gl.getExtension("EXT_color_buffer_float");

  const allocate = (k: number): RenderTarget => {
    const width = Math.ceil(gl.drawingBufferWidth / k);
    const height = Math.ceil(gl.drawingBufferHeight / k);
    for (;;) {
      const target = createTarget(gl, width, height, hdr);
      if (target) return target;
      if (!hdr) throw new Error("Framebuffer incomplete");
      hdr = false;
    }
  };

  const self: Post = {
    scene: null,
    lensed: null,
    resize(cssWidth, cssHeight) {
      for (const item of [self.scene, self.lensed, ...glow]) {
        if (!item) continue;
        gl.deleteTexture(item.tex);
        gl.deleteFramebuffer(item.fbo);
      }
      const dpr = Math.min(window.devicePixelRatio, 2, Math.sqrt(2200000 / (cssWidth * cssHeight)));
      gl.canvas.width = Math.round(cssWidth * dpr);
      gl.canvas.height = Math.round(cssHeight * dpr);
      self.scene = allocate(1);
      self.lensed = allocate(1);
      glow = [2, 4, 8].map(allocate);
      return dpr;
    },
    draw(frame, uniforms) {
      if (!self.scene || !self.lensed || !glow.length) return;
      gl.disable(gl.BLEND);
      const l = blur.use(uniforms);
      for (let i = 0; i < 5; i++) {
        if (i === 3) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE);
        }
        target(gl, glow[i < 3 ? i : 4 - i]!, i === 0 ? self.lensed : glow[i < 3 ? i - 1 : 5 - i]!);
        gl.uniform1f(l.threshold!, i === 0 ? 0.22 : -1);
        gl.uniform1f(l.gain!, i >= 3 ? 0.88 : 1);
        screenQuad(gl);
      }
      gl.disable(gl.BLEND);
      target(gl, null, self.lensed);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, glow[0]!.tex);
      gl.activeTexture(gl.TEXTURE0);
      const pass = finish.use(uniforms);
      gl.uniform1i(pass.bloom!, 2);
      gl.uniform1f(pass.pulse!, frame.hudPulse);
      screenQuad(gl);
    },
    dispose() {
      for (const item of [self.scene, self.lensed, ...glow]) {
        if (!item) continue;
        gl.deleteTexture(item.tex);
        gl.deleteFramebuffer(item.fbo);
      }
      self.scene = null;
      self.lensed = null;
      glow = [];
      blur.dispose();
      finish.dispose();
    },
  };
  return self;
}
