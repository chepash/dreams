import { evalFloat } from "./curve";
import { type AudioInfo, type Dream, type SeBank } from "./data";

interface Voice { source: AudioBufferSourceNode; gain: GainNode; name: string }

/**
 * Music and sound effects driven by the timeline position. Music keeps looping while a page waits
 * (as in the game); the user pause suspends the whole context.
 */
export class AudioEngine {
  readonly ctx = new AudioContext();
  private master = this.ctx.createGain();
  private buffers = new Map<string, AudioBuffer>();
  private voices = new Map<number, Voice>();
  private lastPos = -1;
  private warned = new Set<string>();

  constructor(private dream: Dream, private bgm: Record<string, AudioInfo | null>,
              private se: Record<string, SeBank | null>) {
    this.master.connect(this.ctx.destination);
  }

  set volume(v: number) { this.master.gain.value = v; }

  /** Decodes the dream's downloaded sounds (audio/ paths; others are ignored). */
  async load(files: Map<string, Blob>): Promise<void> {
    await Promise.all([...files].filter(([path]) => path.startsWith("audio/")).map(async ([path, blob]) => {
      this.buffers.set(path, await this.ctx.decodeAudioData(await blob.arrayBuffer()));
    }));
  }

  /** Call every frame with the timeline position. */
  update(pos: number, seeking: boolean): void {
    this.dream.bgm.forEach((track, index) => {
      if (track.disabled) return;
      const key = track.keys.find((k) => pos >= k.start && pos < k.play);
      let voice = this.voices.get(index);
      if (voice && (!key || key.name !== voice.name || seeking)) {
        this.stop(index);
        voice = undefined;
      }
      if (key && !voice) voice = this.start(index, key.name, pos - key.start);
      if (voice) voice.gain.gain.value = Math.max(0, evalFloat(track.volume, pos, 1));
    });
    if (!seeking && pos > this.lastPos) {
      for (const track of this.dream.se) {
        if (track.disabled) continue;
        for (const e of track.events) if (e.time > this.lastPos && e.time <= pos) this.effect(track.bank, e.event);
      }
    }
    this.lastPos = pos;
  }

  stopAll(): void {
    for (const index of [...this.voices.keys()]) this.stop(index);
  }

  private start(index: number, name: string, offset: number): Voice | undefined {
    const info = this.bgm[name];
    const buffer = info && this.buffers.get(`audio/bgm/${info.file}`);
    if (!info || !buffer) return this.warn(`music ${name} missing`);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    if (info.loop) {
      source.loop = true;
      [source.loopStart, source.loopEnd] = info.loop;
      if (offset > info.loop[1]) offset = info.loop[0] + ((offset - info.loop[0]) % (info.loop[1] - info.loop[0]));
    } else if (offset >= buffer.duration) {
      return undefined;
    }
    const gain = this.ctx.createGain();
    source.connect(gain).connect(this.master);
    source.start(0, Math.max(0, offset));
    const voice = { source, gain, name };
    this.voices.set(index, voice);
    return voice;
  }

  private stop(index: number): void {
    const voice = this.voices.get(index);
    if (!voice) return;
    try { voice.source.stop(); } catch { /* already stopped */ }
    voice.source.disconnect();
    this.voices.delete(index);
  }

  /** An SE event plays the bank wave its FE/FT tables name (see extract/lodreams/audio.py). */
  private effect(bank: string, event: string): void {
    const info = this.se[bank];
    const wave = info?.events?.[event.toLowerCase()];
    if (wave === null) return; // the event plays nothing
    const stream = wave === undefined ? undefined : info!.streams[wave];
    const buffer = stream && this.buffers.get(`audio/se/${info!.folder}/${stream.file}`);
    if (!buffer) { this.warn(`sound ${bank} ${event} has no stream`); return; }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.master);
    source.start();
  }

  private warn(message: string): undefined {
    if (!this.warned.has(message)) { this.warned.add(message); console.warn(message); }
    return undefined;
  }
}
