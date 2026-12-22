/** Sends utterances to the transcription service. No Obsidian dependencies, so it can be tested on its own. */

export interface ServiceReply {
  status: number;
  body: { text?: string; error?: string; code?: string };
}

export type Post = (body: { audio: string; language: string; prompt: string }) => Promise<ServiceReply>;

/** The free allowance is used up; it renews at midnight UTC. */
export class DailyLimitError extends Error {}
/** The service rejected this request, so sending it again won't help. */
export class RejectedError extends Error {}

export interface TranscribeOptions {
  language: string;
  prompt: string;
  /** Called before each retry, so the user can see the connection is down. */
  onRetry?: () => void;
  /** Stop retrying, e.g. because the plugin is being unloaded. */
  cancelled?: () => boolean;
}

/** Keep trying this long when the network or service is down, so a short outage loses no words. */
const RETRY_FOR_MS = 10 * 60_000;

export class Transcriber {
  constructor(
    private post: Post,
    private sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    private now = () => Date.now()
  ) {}

  async transcribe(wav: ArrayBuffer, o: TranscribeOptions): Promise<string> {
    const audio = toBase64(wav);
    const giveUpAt = this.now() + RETRY_FOR_MS;
    for (let attempt = 0; ; attempt++) {
      let problem: string;
      try {
        const { status, body } = await this.post({ audio, language: o.language, prompt: o.prompt });
        if (status === 200 && typeof body.text === "string") return body.text;
        problem = body.error || `the transcription service answered with status ${status}.`;
        if (body.code === "daily_limit") throw new DailyLimitError(problem);
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) throw new RejectedError(problem);
      } catch (e) {
        if (e instanceof DailyLimitError || e instanceof RejectedError) throw e;
        problem = String((e as Error)?.message ?? e);
      }
      const delay = Math.min(15_000, 1000 * 2 ** attempt);
      if (o.cancelled?.() || this.now() + delay > giveUpAt) throw new Error(problem);
      o.onRetry?.();
      await this.sleep(delay);
      if (o.cancelled?.()) throw new Error(problem);
    }
  }
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...Array.from(bytes.subarray(i, i + 8192)));
  }
  return btoa(bin);
}
