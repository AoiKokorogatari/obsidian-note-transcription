import { Segmenter } from "./segmenter";
import { encodeWav } from "./wav";

/** A finished utterance, ready to transcribe. */
export interface Chunk {
  wav: ArrayBuffer;
  /** Loudest frame RMS, 0..1. */
  level: number;
  speechMs: number;
  startMs: number;
  endMs: number;
}

export interface RecorderOptions {
  deviceId?: string;
  maxSeconds: number;
  threshold: number;
  /** Let the browser apply noise suppression / echo cancellation / auto gain. Off = raw audio (better for Whisper). */
  browserProcessing: boolean;
  /** Lecture mode: distant speaker, so boost quiet audio and allow longer pauses. */
  lecture: boolean;
  /** Called with compressed audio pieces (webm/opus) for an audio backup; omit to not record. */
  onAudioData?: (data: Blob) => void;
}

const RATE = 16000;

/**
 * Captures raw microphone audio at 16 kHz and emits one WAV per utterance,
 * cutting at natural pauses instead of on a fixed timer. Audio is never dropped between chunks.
 */
export class ChunkedRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: ScriptProcessorNode | null = null;
  private segmenter: Segmenter | null = null;
  private media: MediaRecorder | null = null;

  constructor(private opts: RecorderOptions, private onChunk: (c: Chunk) => void) {}

  async start(): Promise<void> {
    const p = this.opts.browserProcessing;
    const audio: MediaTrackConstraints = {
      channelCount: 1,
      echoCancellation: p,
      noiseSuppression: p,
      // A lecturer across the room is quiet; automatic gain brings the voice up to a level Whisper likes.
      autoGainControl: p || this.opts.lecture,
    };
    if (this.opts.deviceId) audio.deviceId = { exact: this.opts.deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio });

    // Chromium resamples the microphone to the context's rate for us.
    this.ctx = new AudioContext({ sampleRate: RATE });
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.segmenter = new Segmenter(
      {
        sampleRate: RATE,
        threshold: this.opts.lecture ? Math.min(this.opts.threshold, 0.003) : this.opts.threshold,
        pauseMs: this.opts.lecture ? 1000 : 700,
        minMs: this.opts.lecture ? 4000 : 2500,
        maxMs: this.opts.maxSeconds * 1000,
        prerollMs: 400,
      },
      (seg) =>
        this.onChunk({
          wav: encodeWav(seg.samples, RATE),
          level: seg.peak,
          speechMs: seg.speechMs,
          startMs: seg.startMs,
          endMs: seg.endMs,
        })
    );

    // ScriptProcessorNode is deprecated but universally available in Electron and needs no extra module file.
    this.node = this.ctx.createScriptProcessor(1024, 1, 1);
    this.node.onaudioprocess = (e) => {
      this.segmenter?.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    src.connect(this.node);
    this.node.connect(mute);
    mute.connect(this.ctx.destination);

    if (this.opts.onAudioData) {
      // Compressed backup of everything (about 15 MB per hour), written out every 5 s.
      const mime = ["audio/webm;codecs=opus", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t));
      this.media = new MediaRecorder(this.stream, { mimeType: mime, audioBitsPerSecond: 32000 });
      const cb = this.opts.onAudioData;
      this.media.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) cb(e.data);
      };
      this.media.start(5000);
    }
  }

  /** Stop listening. Whatever was said last is still emitted. */
  async stop(): Promise<void> {
    const media = this.media;
    this.media = null;
    if (media && media.state !== "inactive") {
      await new Promise<void>((resolve) => {
        media.addEventListener("stop", () => resolve(), { once: true });
        media.stop();
      });
    }
    if (this.node) this.node.onaudioprocess = null;
    this.segmenter?.flush();
    this.segmenter = null;
    this.node?.disconnect();
    this.node = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
