/**
 * Splits a continuous 16 kHz audio stream into utterances at natural pauses.
 * Pure logic (no browser APIs) so it can be unit-tested.
 */
export interface SegmenterOptions {
  sampleRate: number;
  /** Minimum RMS for a frame to count as speech (the noise floor can raise this). */
  threshold: number;
  /** How long a pause ends an utterance. */
  pauseMs: number;
  /** Utterances shorter than this keep going even after a pause (unless the pause gets long). */
  minMs: number;
  /** Hard limit: cut at the quietest moment of the last few seconds. */
  maxMs: number;
  /** Audio kept from before speech starts, so first syllables aren't clipped. */
  prerollMs: number;
}

export interface Segment {
  samples: Float32Array;
  /** Loudest frame RMS. */
  peak: number;
  /** Milliseconds judged to be speech. */
  speechMs: number;
  /** Position of the segment in the recording, in ms from the start. */
  startMs: number;
  endMs: number;
}

interface Frame {
  data: Float32Array;
  /** Sample index (from start of recording) of the first sample. */
  at: number;
  rms: number;
  speech: boolean;
}

export class Segmenter {
  private frames: Frame[] = [];
  private preroll: Frame[] = [];
  private inSegment = false;
  private silenceMs = 0;
  private noiseFloor = 0;
  private total = 0;

  constructor(private o: SegmenterOptions, private emit: (s: Segment) => void) {}

  private frameMs(f: Frame): number {
    return (f.data.length / this.o.sampleRate) * 1000;
  }
  private durationMs(frames: Frame[]): number {
    return frames.reduce((n, f) => n + this.frameMs(f), 0);
  }

  push(data: Float32Array): void {
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / data.length);

    const speech = rms > Math.max(this.o.threshold, this.noiseFloor * 2.5);

    // Track background noise: falls quickly, rises slowly between words, and only very slowly
    // during speech (so a long monologue doesn't get mistaken for background noise).
    if (this.noiseFloor === 0) this.noiseFloor = rms;
    else if (rms < this.noiseFloor) this.noiseFloor = 0.8 * this.noiseFloor + 0.2 * rms;
    else if (!speech) this.noiseFloor = 0.98 * this.noiseFloor + 0.02 * rms;
    else this.noiseFloor = 0.9995 * this.noiseFloor + 0.0005 * rms;
    const frame: Frame = { data, rms, speech, at: this.total };
    this.total += data.length;
    const ms = this.frameMs(frame);

    if (!this.inSegment) {
      this.preroll.push(frame);
      while (this.durationMs(this.preroll) > this.o.prerollMs && this.preroll.length > 1) this.preroll.shift();
      if (speech) {
        this.inSegment = true;
        this.frames = this.preroll;
        this.preroll = [];
        this.silenceMs = 0;
      }
      return;
    }

    this.frames.push(frame);
    this.silenceMs = speech ? 0 : this.silenceMs + ms;
    const dur = this.durationMs(this.frames);

    if (this.silenceMs >= this.o.pauseMs && (dur >= this.o.minMs || this.silenceMs >= this.o.pauseMs * 2)) {
      this.finishSegment();
    } else if (dur >= this.o.maxMs) {
      this.cutAtQuietest();
    }
  }

  /** Emit whatever is buffered (used when stopping). */
  flush(): void {
    if (this.inSegment) this.finishSegment();
  }

  private finishSegment(): void {
    // Keep ~250 ms of the trailing silence, drop the rest.
    let trailing = this.silenceMs;
    while (trailing > 250 && this.frames.length > 1 && !this.frames[this.frames.length - 1].speech) {
      trailing -= this.frameMs(this.frames.pop() as Frame);
    }
    this.output(this.frames);
    this.frames = [];
    this.inSegment = false;
    this.silenceMs = 0;
  }

  /** Utterance is too long: split at the quietest frame in its last 3 s and carry the rest over. */
  private cutAtQuietest(): void {
    let acc = 0;
    let best = this.frames.length - 1;
    for (let i = this.frames.length - 1; i > 0 && acc < 3000; i--) {
      acc += this.frameMs(this.frames[i]);
      if (this.frames[i].rms < this.frames[best].rms) best = i;
    }
    const head = this.frames.slice(0, best + 1);
    const tail = this.frames.slice(best + 1);
    this.output(head);
    this.frames = tail;
    this.silenceMs = 0;
  }

  private output(frames: Frame[]): void {
    let speechMs = 0;
    let peak = 0;
    let len = 0;
    for (const f of frames) {
      if (f.speech) speechMs += this.frameMs(f);
      if (f.rms > peak) peak = f.rms;
      len += f.data.length;
    }
    // Ignore clicks, coughs and other blips.
    if (speechMs < 300) return;
    const samples = new Float32Array(len);
    let off = 0;
    for (const f of frames) {
      samples.set(f.data, off);
      off += f.data.length;
    }
    const startMs = (frames[0].at / this.o.sampleRate) * 1000;
    this.emit({ samples, peak, speechMs, startMs, endMs: startMs + (len / this.o.sampleRate) * 1000 });
  }
}
