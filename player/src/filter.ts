import { image, json } from "./data";

/**
 * The screen filter the game lays over dream images (xs_flt_1000yrdrm_00). Its interp group lists
 * Zoom, Add, Blur, Mod; the game's frames match that list run backwards (over a black screen the
 * Add smoke shows undimmed and radially smeared), so the passes are:
 *   1. shd_dream_mask_Mod: multiplies by one minus smoke and an edge mask (darkens the edges);
 *   2. blur (PostEffectBlur), mixed in at `blur.alpha`;
 *   3. shd_dream_mask_Add: adds drifting smoke and a brightened copy of the scene at the edges;
 *   4. zoom blur (PostEffectBlurZoom), mixed in at `zoom.alpha`.
 * Text and fades are drawn after it, as in the game.
 */
export interface FilterData {
  zoom: { scale: number; alpha: number };
  blur: { scale: number; alpha: number };
  add: MaterialParams;
  mod: MaterialParams;
}

interface MaterialParams {
  Scalar0: number; Scalar1: number; Scalar2: number; Scalar3: number; Scalar4: number; Scalar5?: number;
  Vector0: number[]; Vector1: number[];
  Texture0: string; Texture1: string; Texture2: string; Texture3: string;
}

const VERTEX = `#version 300 es
in vec2 pos;
out vec2 vUv;
void main() { vUv = pos * 0.5 + 0.5; gl_Position = vec4(pos, 0.0, 1.0); }`;

// Textures are uploaded flipped, so GL coordinates have v = 0 at the bottom. The materials use
// screen UVs from the top left: mat() converts.
const COMMON = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 color;
uniform sampler2D scene;
uniform vec2 texel;
vec4 mat(sampler2D t, vec2 m) { return texture(t, vec2(m.x, 1.0 - m.y)); }
`;

/**
 * Zoom blur, then the grade. The smear runs all the way to the screen centre: game frames fit that
 * far better than a short one. The grade (gain, haze) is not in the filter's data: it is fitted
 * from game frames of dr_01 (brown and red pages), where the images show lifted and slightly
 * flattened against this chain, by about the same amount whatever their colour.
 */
const ZOOM = COMMON + `
uniform float alpha;
uniform float gain;
uniform vec3 haze;
void main() {
  vec2 center = vec2(0.5);
  vec3 sum = vec3(0.0);
  const int N = 48;
  // Per-pixel jitter of the taps hides banding along the long smear.
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  for (int i = 0; i < N; i++) {
    float k = 1.0 - (float(i) + jitter) / float(N);
    sum += texture(scene, center + (vUv - center) * k).rgb;
  }
  vec3 c = mix(texture(scene, vUv).rgb, sum / float(N), alpha);
  color = vec4(c * gain + haze, 1.0);
}`;

const GRADE = { gain: 0.96, haze: [23 / 255, 20 / 255, 20 / 255] };

/** The material graph both mask shaders share: smoke UVs wobbled by panning noise, times a mask. */
const MATERIAL = `
uniform sampler2D tex0, tex1, tex2, tex3;
uniform float s0, s1, s2, s3, s4;
uniform vec4 v0, v1;
uniform float time;
uniform float fade;
vec3 smokeTerm(vec2 uv) {
  vec2 noiseUv = uv * v0.zw + vec2(-0.15, -0.05) * time;
  vec2 noise = mat(tex1, noiseUv).rg;
  vec2 smokeUv = noise * s2 + vec2(s0 * time, s1 * time) + uv * v0.xy;
  vec3 smoke = mat(tex0, smokeUv).rgb * v1.rgb * v1.a;
  vec4 mask = mat(tex2, uv);
  return smoke * mask.rgb * mask.a + s3 * mat(tex3, uv).rgb;
}
`;

const MOD = COMMON + MATERIAL + `
void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec3 modulate = mix(vec3(1.0), 1.0 - smokeTerm(uv), fade);
  color = vec4(texture(scene, vUv).rgb * modulate, 1.0);
}`;

const BLUR_ADD = COMMON + MATERIAL + `
uniform float sigma;
uniform float alpha;
void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
    vec2 d = vec2(float(x), float(y)) * sigma * 0.75;
    float w = exp(-dot(d, d) / (2.0 * sigma * sigma));
    sum += texture(scene, vUv + d * texel).rgb * w;
    weight += w;
  }
  vec3 base = mix(texture(scene, vUv).rgb, sum / weight, alpha);
  vec3 emissive = smokeTerm(uv) + mat(tex2, uv).r * base * s4;
  color = vec4(base + fade * emissive, 1.0);
}`;

type Uniforms = Record<string, WebGLUniformLocation | null>;
interface Program { program: WebGLProgram; uniforms: Uniforms }
interface Target { fbo: WebGLFramebuffer; tex: WebGLTexture }

export class DreamFilter {
  readonly canvas = document.createElement("canvas");
  private gl: WebGL2RenderingContext;
  private zoom: Program;
  private mod: Program;
  private blurAdd: Program;
  private scene: WebGLTexture;
  private textures = new Map<string, WebGLTexture>();
  private targets: Target[] = [];
  private size: [number, number] = [0, 0];
  /** 720p pixels per unit of the blur's Scale (UE3 blurs a reduced copy of the screen). */
  blurUnit = 4;

  /** Null when WebGL2 or the extracted filter data is missing: dreams then play unfiltered. */
  static async create(): Promise<DreamFilter | null> {
    const data = await json<FilterData>("filter.json").catch(() => null);
    if (!data) return null;
    const names = new Set<string>();
    for (const m of [data.add, data.mod]) for (const t of [m.Texture0, m.Texture1, m.Texture2, m.Texture3]) names.add(t);
    const images = new Map<string, HTMLImageElement>();
    try {
      await Promise.all([...names].map(async (n) => images.set(n, await image(`filter/${n}.webp`))));
      return new DreamFilter(data, images);
    } catch (e) {
      console.warn("dream filter disabled:", e);
      return null;
    }
  }

  private constructor(private data: FilterData, images: Map<string, HTMLImageElement>) {
    const gl = this.canvas.getContext("webgl2", { preserveDrawingBuffer: true, alpha: false, antialias: false });
    if (!gl) throw new Error("no WebGL2");
    this.gl = gl;
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.zoom = this.program(ZOOM);
    this.mod = this.program(MOD);
    this.blurAdd = this.program(BLUR_ADD);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    for (const [name, img] of images) this.textures.set(name, this.texture(img, gl.REPEAT));
    this.scene = this.texture(null, gl.CLAMP_TO_EDGE);
  }

  private program(fragment: string): Program {
    const { gl } = this;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(program, 0, "pos");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
    const uniforms: Uniforms = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const name = gl.getActiveUniform(program, i)!.name;
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  private texture(source: TexImageSource | null, wrap: number): WebGLTexture {
    const { gl } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return tex;
  }

  private resize(w: number, h: number): void {
    if (this.size[0] === w && this.size[1] === h) return;
    const { gl } = this;
    this.size = [w, h];
    this.canvas.width = w;
    this.canvas.height = h;
    for (const t of this.targets) { gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); }
    this.targets = [0, 1].map(() => {
      const tex = this.texture(null, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fbo, tex };
    });
  }

  private pass(p: Program, input: WebGLTexture, output: Target | null, set: (u: Uniforms) => void): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, output ? output.fbo : null);
    gl.viewport(0, 0, this.size[0], this.size[1]);
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(p.uniforms.scene, 0);
    gl.uniform2f(p.uniforms.texel, 1 / this.size[0], 1 / this.size[1]);
    set(p.uniforms);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private material(u: Uniforms, m: MaterialParams, time: number, fade: number): void {
    const { gl } = this;
    [m.Texture0, m.Texture1, m.Texture2, m.Texture3].forEach((name, i) => {
      gl.activeTexture(gl.TEXTURE1 + i);
      gl.bindTexture(gl.TEXTURE_2D, this.textures.get(name)!);
      gl.uniform1i(u[`tex${i}`], 1 + i);
    });
    gl.uniform1f(u.s0, m.Scalar0);
    gl.uniform1f(u.s1, m.Scalar1);
    gl.uniform1f(u.s2, m.Scalar2);
    gl.uniform1f(u.s3, m.Scalar3);
    gl.uniform1f(u.s4, m.Scalar4);
    gl.uniform4fv(u.v0, m.Vector0);
    gl.uniform4fv(u.v1, m.Vector1);
    gl.uniform1f(u.time, time);
    gl.uniform1f(u.fade, fade);
  }

  /** Filter `source` (the dream images, without text) into this.canvas. `time` drives the smoke drift. */
  apply(source: TexImageSource, w: number, h: number, time: number, fade = 1): HTMLCanvasElement {
    const { gl, data } = this;
    this.resize(w, h);
    gl.bindTexture(gl.TEXTURE_2D, this.scene);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const [a, b] = this.targets;
    this.pass(this.mod, this.scene, a, (u) => this.material(u, data.mod, time, fade));
    this.pass(this.blurAdd, a.tex, b, (u) => {
      this.material(u, data.add, time, fade);
      gl.uniform1f(u.sigma, data.blur.scale * this.blurUnit * h / 720);
      gl.uniform1f(u.alpha, data.blur.alpha);
    });
    this.pass(this.zoom, b.tex, null, (u) => {
      gl.uniform1f(u.alpha, data.zoom.alpha);
      gl.uniform1f(u.gain, GRADE.gain);
      gl.uniform3fv(u.haze, GRADE.haze);
    });
    return this.canvas;
  }
}
