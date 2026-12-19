// Shapes of the JSON written by extract/extract.py.

export type Vec = number[];
/** [in, out, arriveTangent, leaveTangent, mode]; out and tangents are numbers or vectors. */
export type CurvePoint<T> = [number, T, T, T, number];
export type Curve<T> = CurvePoint<T>[];

export interface Track<T> { curve: Curve<T> | null; disabled: boolean }

export interface Layer {
  name: string;
  order: number;
  texture: string | null;
  rect: [number, number];
  uv: [number, number, number, number];
  blend: number;
  endAnim: boolean;
  tracks: {
    alpha?: Track<number>; position?: Track<Vec>; rotation?: Track<Vec>; size?: Track<Vec>;
    gauss?: Track<number>; hsv?: Track<Vec>; revers?: Track<number>; pivot?: Track<Vec>;
  };
}

export interface AnimInfo {
  name: string | null; start: number; end: number; playScale: number; length: number;
  timePitch: number; snap: number; mode: boolean;
}

export interface TextKey {
  text: string; start: number; end: number; x: number; y: number; w: number; h: number;
  scale: [number, number]; anims: AnimInfo[];
}

export interface TextTrack { track: string; title: string | null; font: string; reversWeight: number | null; keys: TextKey[] }
export interface PageKey { key: number; page: number; release: number }
export interface BgmTrack {
  keys: { name: string; start: number; play: number; preload: number }[];
  volume: Curve<number> | null; disabled: boolean;
}
export interface SeTrack { bank: string; disabled: boolean; events: { time: number; event: string; value: string }[] }
export interface FadeTrack { color: [number, number, number, number]; blend: number; curve: Curve<number> | null }

export interface Dream {
  id: string; length: number; canvas: [number, number];
  layers: Layer[]; texts: TextTrack[]; pages: PageKey[]; bgm: BgmTrack[]; se: SeTrack[];
  fades: FadeTrack[]; movies: { name: string; start: number; play: number }[];
  textures: Record<string, { w: number; h: number }>;
  /** Every picture and sound the dream uses: path under data/ -> size in bytes. */
  files: Record<string, number>;
}

export interface Preset {
  length: number; endAnim: boolean;
  tracks: { target: string; curve: Curve<number | Vec> | null }[];
}

export interface Font {
  name: string; kerning: number; pages: string[]; pageSizes: [number, number][];
  glyphs: Record<string, [number, number, number, number, number]>;
}

export interface AudioInfo { file: string; rate: number; channels: number; duration: number; loop: [number, number] | null }
/** A sound bank: its waves and which wave each event plays (null: none).
 *  Waves no dream plays are null. */
export interface SeBank { folder: string; streams: (AudioInfo | null)[]; events?: Record<string, number | null> }
export interface DreamSummary {
  id: string; length: number; texts: number; layers: number; pages: number;
  number?: number | null;
  /** The name the game's dream menu shows. */
  title?: string;
  cover?: boolean;
}

export const DATA = `${import.meta.env.BASE_URL}data`;

export async function json<T>(path: string): Promise<T> {
  const response = await fetch(`${DATA}/${path}`);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json() as Promise<T>;
}

/** Loads a picture by its path under data/, or from a downloaded blob. */
export function image(path: string, blob?: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = blob ? URL.createObjectURL(blob) : `${DATA}/${path}`;
    const release = () => { if (blob) URL.revokeObjectURL(url); };
    img.onload = () => { release(); resolve(img); };
    img.onerror = () => { release(); reject(new Error(`image ${path}`)); };
    img.src = url;
  });
}
