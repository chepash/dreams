import { evalFloat, evalVec } from "./curve";
import type { Curve, Dream, Font, Layer, Preset, TextKey, Vec } from "./data";
import type { DreamFilter } from "./filter";

const CENTER: Vec = [640, 360, 0];
/** Centre of the "page is ready" prompt, in scene units. */
const PROMPT = [1208, 660];

export interface Assets {
  textures: Map<string, HTMLImageElement>;
  fonts: Map<string, Font>;
  fontPages: Map<string, HTMLImageElement>;
  presets: Record<string, Preset>;
}

/** Transform and look of one drawn item at a moment. */
interface Pose { alpha: number; offset: Vec; size: Vec; rotation: Vec; blur: number }

const REST: Pose = { alpha: 1, offset: [0, 0, 0], size: [1, 1, 1], rotation: [0, 0, 0], blur: 0 };

/** A laid-out character: top left relative to the box, size, atlas source, index in the text. */
interface Glyph { x: number; y: number; w: number; h: number; src: [number, number, number, number, number]; index: number }
/** A character ready to draw: its transform, own opacity, and place under the transform. */
interface PlacedGlyph { g: Glyph; m: DOMMatrix; alpha: number; x: number; y: number }
interface Laid { glyphs: Glyph[]; width: number; height: number }

const canFilter = typeof CanvasRenderingContext2D !== "undefined" && "filter" in CanvasRenderingContext2D.prototype;

export class Renderer {
  private layout = new Map<TextKey, Laid>();
  private shadedPages = new Map<string, HTMLCanvasElement>();
  /** Where drawing goes: the screen, or the image canvas while the filter is on. */
  private ctx: CanvasRenderingContext2D;
  private readonly screen: CanvasRenderingContext2D;
  private readonly images = document.createElement("canvas");
  /** Blurred text is drawn here sharp, then blurred in one go. */
  private readonly scratch = document.createElement("canvas").getContext("2d")!;
  debug = false;
  touchPrompt = false;
  private nudgedAt = -Infinity;
  /** The dream screen filter; null draws the images as they are. */
  filter: DreamFilter | null = null;

  constructor(readonly canvas: HTMLCanvasElement, private dream: Dream, private assets: Assets) {
    this.screen = this.ctx = canvas.getContext("2d")!;
  }

  /** Backing store size to use instead of the element's (frame captures at the game's 1280x720). */
  fixedSize: [number, number] | null = null;

  /** Match the backing store to the element's size; the scene is always 1280x720 units. */
  resize(): void {
    const ratio = window.devicePixelRatio || 1;
    const [w, h] = this.fixedSize ??
      [Math.round(this.canvas.clientWidth * ratio), Math.round(this.canvas.clientHeight * ratio)];
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** `clock` is real time in seconds: the filter's smoke keeps drifting while a page waits. */
  draw(t: number, overlay: { waiting: boolean; page: number; pages: number }, clock = t): void {
    const { screen: ctx, canvas, dream } = this;
    this.resize();
    const scale = canvas.width / dream.canvas[0];
    const base = new DOMMatrix([scale, 0, 0, scale, 0, 0]);

    // The filter takes ~100 texture reads a pixel, so pictures go through it at the game's own 1280x720
    // at most and are then scaled up (they are 1024x512 textures: nothing is lost). Text stays full size.
    const imageScale = this.filter ? Math.min(1, scale) : scale;
    const imageBase = new DOMMatrix([imageScale, 0, 0, imageScale, 0, 0]);
    if (this.filter) {
      const w = Math.round(dream.canvas[0] * imageScale), h = Math.round(dream.canvas[1] * imageScale);
      if (this.images.width !== w || this.images.height !== h) {
        this.images.width = w;
        this.images.height = h;
      }
      this.ctx = this.images.getContext("2d")!;
    }
    const layers = this.ctx;
    layers.setTransform(1, 0, 0, 1, 0, 0);
    layers.globalAlpha = 1;
    layers.fillStyle = "#000";
    layers.fillRect(0, 0, layers.canvas.width, layers.canvas.height);
    layers.imageSmoothingQuality = "high";
    for (const layer of dream.layers) this.drawLayer(layer, t, imageBase);
    this.ctx = ctx;
    if (this.filter) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(this.filter.apply(this.images, this.images.width, this.images.height, clock),
                    0, 0, canvas.width, canvas.height);
    }
    ctx.imageSmoothingQuality = "high";

    for (const track of dream.texts) {
      const font = this.assets.fonts.get(track.font);
      if (!font) continue;
      // ReversWeight darkens the text: the "LOIR_FontRect_Black" tracks for light pictures (0.8 is a
      // dark grey, 1.0 black). Tracks without it ("..._White") stay white.
      const shade = 1 - (track.reversWeight ?? 0);
      for (const key of track.keys) if (t >= key.start && t < key.end) this.drawText(key, font, t, base, shade);
    }
    for (const fade of dream.fades) {
      const a = evalFloat(fade.curve, t, 0);
      if (a <= 0) continue;
      const [r, g, b] = fade.color;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = Math.min(1, a);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.globalAlpha = 1;
    if (overlay.waiting) this.drawPrompt(base);
    if (this.debug) this.drawDebug(t, overlay);
  }

  private drawLayer(layer: Layer, t: number, base: DOMMatrix): void {
    const img = layer.texture ? this.assets.textures.get(layer.texture) : undefined;
    // No texture but a crop: the game draws the rect plain white (dr_32 BG_White). Without a crop it
    // is an animation template, never drawn.
    const plain = !layer.texture && layer.uv[2] > 0 && layer.uv[3] > 0;
    if (!img && !plain) return;
    const tr = layer.tracks;
    const on = <T>(track: { curve: Curve<T> | null; disabled: boolean } | undefined) =>
      track && !track.disabled ? track.curve : null;
    // An alpha track without keys evaluates to 0 in the game (UE3 curves default to zero): such a
    // layer never shows (dr_13 BG_1 would otherwise cover Seth's portrait for the whole dream).
    if (tr.alpha && !tr.alpha.disabled && !tr.alpha.curve?.length) return;
    const alpha = evalFloat(on(tr.alpha), t, 1);
    if (alpha <= 0.001) return;
    const position = evalVec(on(tr.position), t, CENTER);
    const size = evalVec(on(tr.size), t, [1, 1, 1]);
    const rotation = evalVec(on(tr.rotation), t, [0, 0, 0]);
    const blur = evalFloat(on(tr.gauss), t, 0);
    const [u, v, su, sv] = layer.uv;
    const [w, h] = layer.rect;
    const m = this.poseMatrix(base, position[0], position[1], { alpha, offset: [0, 0, 0], size, rotation, blur });
    const { ctx } = this;
    ctx.setTransform(m);
    ctx.globalAlpha = Math.min(1, alpha);
    this.setBlur(blur, base.a);
    ctx.globalCompositeOperation = layer.blend === 1 ? "lighter" : "source-over";
    // A zero-size crop is one texel stretched over the rect: a flat colour (BG_White layers).
    const sw = su > 0 ? su : 1, sh = sv > 0 ? sv : 1;
    if (!img) { ctx.fillStyle = "#fff"; ctx.fillRect(-w / 2, -h / 2, w, h); }
    else ctx.drawImage(img, Math.min(u, img.width - sw), Math.min(v, img.height - sh), sw, sh, -w / 2, -h / 2, w, h);
    ctx.globalCompositeOperation = "source-over";
    this.setBlur(0, 1);
  }

  /** Translate to (cx, cy), then rotate/scale around it. X/Y rotation (3D flips) become a squash. */
  private poseMatrix(base: DOMMatrix, cx: number, cy: number, pose: Pose): DOMMatrix {
    const rad = Math.PI / 180;
    const sx = pose.size[0] * Math.cos(pose.rotation[1] * rad);
    const sy = pose.size[1] * Math.cos(pose.rotation[0] * rad);
    return base.translate(cx + pose.offset[0], cy + pose.offset[1]).rotate(pose.rotation[2]).scale(sx, sy);
  }

  private setBlur(units: number, scale: number): void {
    if (!canFilter) return;
    this.ctx.filter = units > 0.05 ? `blur(${(units * 0.5 * scale).toFixed(2)}px)` : "none";
  }

  /** A preset's tracks at time `at` (seconds into the preset, clamped to its curves). */
  private presetPose(preset: Preset, at: number): Pose {
    const pose: Pose = { ...REST, offset: [0, 0, 0] };
    for (const track of preset.tracks) {
      switch (track.target) {
        case "alpha": pose.alpha = evalFloat(track.curve as Curve<number>, at, 1); break;
        case "gauss": pose.blur = evalFloat(track.curve as Curve<number>, at, 0); break;
        case "position": {
          // Preset positions are around the screen centre; the game adds (value - centre) to the place.
          const p = evalVec(track.curve as Curve<Vec>, at, CENTER);
          pose.offset = [p[0] - CENTER[0], p[1] - CENTER[1], 0];
          break;
        }
        case "size": pose.size = evalVec(track.curve as Curve<Vec>, at, [1, 1, 1]); break;
        case "rotation": pose.rotation = evalVec(track.curve as Curve<Vec>, at, [0, 0, 0]); break;
      }
    }
    return pose;
  }

  /**
   * The key's current animation (sub_827FBC28 / sub_828092E8): the latest AnimInfo whose STime has passed.
   * Its clock is (t - StartTime - STime) / PlayScale. AnimMode on: the whole box moves around its centre.
   * AnimMode off: every character runs the preset on its own, character i (spaces count) TimePitch * i later.
   */
  private textAnim(key: TextKey, t: number): { preset: Preset; local: number; scale: number; pitch: number; block: boolean } | null {
    const local = t - key.start;
    let current: TextKey["anims"][number] | null = null;
    for (const anim of key.anims) if (anim.name && local >= anim.start) current = anim;
    if (!current) return null;
    const preset = this.assets.presets[current.name!];
    if (!preset) return null;
    return { preset, local: local - current.start, scale: current.playScale > 0 ? current.playScale : 1,
             pitch: current.timePitch, block: current.mode };
  }

  /**
   * Layout as sub_828088E0 does it: characters left to right from the box's top left, a new line as soon as
   * the next character would cross Width (wrapping happens inside words: the data drops a space where it
   * needs to), line step = the height of the space glyph.
   */
  private layoutText(key: TextKey, font: Font): Laid {
    let laid = this.layout.get(key);
    if (laid) return laid;
    const [scaleW, scaleH] = key.scale;
    const lineHeight = (font.glyphs[" "]?.[3] ?? 30) * scaleH;
    const kerning = font.kerning * scaleW;
    const glyphs: Glyph[] = [];
    let pen = 0, y = 0, width = 0, index = 0;
    for (const ch of key.text) {
      const g = font.glyphs[ch] ?? font.glyphs["?"];
      if (g) {
        const w = g[2] * scaleW;
        if (pen + w > key.w) { pen = 0; y += lineHeight; }
        if (ch !== " ") glyphs.push({ x: pen, y, w, h: g[3] * scaleH, src: g, index });
        pen += w + kerning;
        width = Math.max(width, pen);
      }
      index++;
    }
    laid = { glyphs, width, height: y + lineHeight };
    this.layout.set(key, laid);
    return laid;
  }

  /** A font page with its white glyphs turned to grey `shade` (0 black .. 1 white), cached. */
  private shadedPage(name: string, shade: number): CanvasImageSource | undefined {
    const page = this.assets.fontPages.get(name);
    if (!page || shade >= 0.999) return page;
    const id = `${name}|${shade.toFixed(3)}`;
    let canvas = this.shadedPages.get(id);
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.width = page.naturalWidth;
      canvas.height = page.naturalHeight;
      const c = canvas.getContext("2d")!;
      c.drawImage(page, 0, 0);
      c.globalCompositeOperation = "source-atop";
      const v = Math.round(Math.max(0, shade) * 255);
      c.fillStyle = `rgb(${v},${v},${v})`;
      c.fillRect(0, 0, canvas.width, canvas.height);
      this.shadedPages.set(id, canvas);
    }
    return canvas;
  }

  private drawText(key: TextKey, font: Font, t: number, base: DOMMatrix, shade = 1): void {
    const anim = this.textAnim(key, t);
    const laid = this.layoutText(key, font);
    const { ctx } = this;
    const glyph = (c: CanvasRenderingContext2D, g: Glyph, dx: number, dy: number) => {
      const page = this.shadedPage(font.pages[g.src[4]], shade);
      if (page) c.drawImage(page, g.src[0], g.src[1], g.src[2], g.src[3], dx, dy, g.w, g.h);
    };
    if (!anim || anim.block) {
      const pose = anim ? this.presetPose(anim.preset, Math.min(anim.local / anim.scale, anim.preset.length)) : REST;
      if (pose.alpha <= 0.001) return;
      const m = this.poseMatrix(base, key.x + key.w / 2, key.y + key.h / 2, pose);
      this.drawGlyphs(laid.glyphs.map((g) => ({ g, m, alpha: 1, x: g.x - key.w / 2, y: g.y - key.h / 2 })),
                      this.blurRadius(pose.blur, base.a), Math.min(1, pose.alpha), glyph);
    } else {
      // Each character has its own pose; those blurred alike (to half a pixel) share one blur.
      const groups = new Map<number, PlacedGlyph[]>();
      for (const g of laid.glyphs) {
        const at = Math.min((anim.local - anim.pitch * g.index) / anim.scale, anim.preset.length);
        const pose = this.presetPose(anim.preset, at);
        if (pose.alpha <= 0.001) continue;
        const exact = this.blurRadius(pose.blur, base.a);
        const radius = exact > 0 ? Math.max(0.5, Math.round(exact * 2) / 2) : 0;
        const m = this.poseMatrix(base, key.x + g.x + g.w / 2, key.y + g.y + g.h / 2, pose);
        const placed = { g, m, alpha: Math.min(1, pose.alpha), x: -g.w / 2, y: -g.h / 2 };
        const group = groups.get(radius);
        if (group) group.push(placed); else groups.set(radius, [placed]);
      }
      for (const [radius, group] of groups) this.drawGlyphs(group, radius, 1, glyph);
    }
    ctx.globalAlpha = 1;
  }

  /** Blur radius in pixels, 0 for none (or when the browser has no canvas filters). */
  private blurRadius(units: number, scale: number): number {
    return canFilter && units > 0.05 ? units * 0.5 * scale : 0;
  }

  /**
   * Draws characters of one text. A canvas filter runs once per drawImage, so blurring a paragraph
   * character by character took up to seconds a frame: blurred ones go sharp to `scratch` first.
   */
  private drawGlyphs(glyphs: PlacedGlyph[], radius: number, alpha: number,
                     draw: (c: CanvasRenderingContext2D, g: Glyph, x: number, y: number) => void): void {
    if (!glyphs.length) return;
    const { ctx, scratch, canvas } = this;
    const target = radius > 0 ? scratch : ctx;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    if (radius > 0) {
      if (scratch.canvas.width !== canvas.width || scratch.canvas.height !== canvas.height) {
        scratch.canvas.width = canvas.width;
        scratch.canvas.height = canvas.height;
      }
      for (const { g, m, x, y } of glyphs) {
        for (const [px, py] of [[x, y], [x + g.w, y], [x, y + g.h], [x + g.w, y + g.h]]) {
          const dx = m.a * px + m.c * py + m.e, dy = m.b * px + m.d * py + m.f;
          left = Math.min(left, dx); right = Math.max(right, dx);
          top = Math.min(top, dy); bottom = Math.max(bottom, dy);
        }
      }
      const margin = Math.ceil(radius * 3) + 1;
      left = Math.max(0, Math.floor(left) - margin);
      top = Math.max(0, Math.floor(top) - margin);
      right = Math.min(canvas.width, Math.ceil(right) + margin);
      bottom = Math.min(canvas.height, Math.ceil(bottom) + margin);
      if (right <= left || bottom <= top) return;
      scratch.setTransform(1, 0, 0, 1, 0, 0);
      scratch.clearRect(left, top, right - left, bottom - top);
      scratch.imageSmoothingQuality = "high";
    }
    for (const { g, m, alpha: own, x, y } of glyphs) {
      target.setTransform(m);
      target.globalAlpha = radius > 0 ? own : own * alpha;
      draw(target, g, x, y);
    }
    if (radius > 0) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = alpha;
      ctx.filter = `blur(${radius.toFixed(2)}px)`;
      ctx.drawImage(scratch.canvas, left, top, right - left, bottom - top, left, top, right - left, bottom - top);
      ctx.filter = "none";
    }
  }

  /** Placeholder for the game's button prompt while a page waits. On phones it is a button to tap. */
  private drawPrompt(base: DOMMatrix): void {
    const { ctx } = this;
    const now = performance.now();
    const [x, y] = PROMPT;
    const nudge = Math.max(0, 1 - (now - this.nudgedAt) / 600);
    ctx.setTransform(base);
    ctx.globalAlpha = Math.min(1, 0.35 + 0.25 * Math.sin(now / 400) + 0.5 * nudge);
    if (!this.touchPrompt) {
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      ctx.moveTo(x - 8, y - 10); ctx.lineTo(x + 8, y); ctx.lineTo(x - 8, y + 10); ctx.closePath();
      ctx.fill();
    } else {
      const radius = 36 * (1 + 0.15 * nudge);
      // Quiet, so it does not pull the eyes off the text: 0.1 to 0.3, brighter only after a missed tap.
      ctx.globalAlpha = Math.min(1, 0.2 + 0.1 * Math.sin(now / 700) + 0.5 * nudge);
      ctx.fillStyle = "rgba(0,0,0,0.6)"; // keeps it readable on light pages
      ctx.strokeStyle = "#e6d3b3";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e6d3b3";
      ctx.beginPath();
      ctx.moveTo(x - 9, y - 15); ctx.lineTo(x + 16, y); ctx.lineTo(x - 9, y + 15); ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** Makes the prompt flare up: the answer to a tap that missed it. */
  nudgePrompt(): void { this.nudgedAt = performance.now(); }

  /** Whether a point of the window is on the prompt: a thumb-sized area reaching the screen's edge. */
  onPrompt(clientX: number, clientY: number): boolean {
    const box = this.canvas.getBoundingClientRect();
    const scale = box.width / this.dream.canvas[0];
    const reach = Math.max(60, 80 * scale);
    const dx = clientX - (box.left + PROMPT[0] * scale), dy = clientY - (box.top + PROMPT[1] * scale);
    return dx > -reach && Math.abs(dy) < reach;
  }

  private drawDebug(t: number, overlay: { waiting: boolean; page: number; pages: number }): void {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.font = `${Math.round(canvas.height / 40)}px monospace`;
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.fillRect(0, 0, canvas.width * 0.42, canvas.height / 40 * 3.4);
    ctx.fillStyle = "#7f7";
    const active = this.dream.texts.flatMap((tr) => tr.keys.filter((k) => t >= k.start && t < k.end)).length;
    ctx.fillText(`t=${t.toFixed(2)} / ${this.dream.length.toFixed(1)}  page ${overlay.page + 1}/${overlay.pages + 1}` +
      `${overlay.waiting ? " [wait]" : ""}`, 8, canvas.height / 40 * 1.2);
    ctx.fillText(`texts ${active}`, 8, canvas.height / 40 * 2.6);
  }
}
