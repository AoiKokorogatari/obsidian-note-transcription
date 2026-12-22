import { requestUrl } from "obsidian";

/** Build a multipart/form-data body by hand so we can use Obsidian's requestUrl (no CORS limits, works with local servers). */
function buildMultipart(
  fields: Record<string, string>,
  file: { name: string; mime: string; data: ArrayBuffer }
): { body: ArrayBuffer; contentType: string } {
  const boundary = "----NoteTranscription" + Math.random().toString(16).slice(2);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.mime}\r\n\r\n`
    )
  );
  parts.push(new Uint8Array(file.data));
  parts.push(enc.encode(`\r\n--${boundary}--\r\n`));

  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return { body: out.buffer, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** whisper.cpp's native server uses /inference; everything else is treated as OpenAI-compatible (/v1/audio/transcriptions). */
function isWhisperCpp(url: string): boolean {
  return /\/inference\/?$/.test(url);
}

export interface TranscribeOptions {
  endpoint: string;
  /** Model name to send (only for OpenAI-compatible servers); empty = server default. */
  model: string;
  language: string;
}

export async function transcribe(wav: ArrayBuffer, settings: TranscribeOptions, prompt: string): Promise<string> {
  const lang = settings.language.trim().toLowerCase();
  const fields: Record<string, string> = { response_format: "json" };
  if (settings.model) fields.model = settings.model;
  if (isWhisperCpp(settings.endpoint)) {
    // whisper.cpp defaults to English unless told otherwise.
    fields.language = lang || "auto";
    fields.temperature = "0.0";
  } else if (lang && lang !== "auto") {
    fields.language = lang;
  }
  if (prompt) fields.prompt = prompt;

  const { body, contentType } = buildMultipart(fields, {
    name: "chunk.wav",
    mime: "audio/wav",
    data: wav,
  });

  let res;
  try {
    res = await requestUrl({ url: settings.endpoint, method: "POST", contentType, body, throw: false });
  } catch (e) {
    throw new Error(
      `can't reach the Whisper server at ${settings.endpoint}. Is it running? (${(e as Error)?.message ?? e})`
    );
  }

  if (res.status >= 400) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = res.json;
      msg += `: ${j?.error?.message ?? j?.error ?? JSON.stringify(j)}`;
    } catch {
      msg += `: ${res.text?.slice(0, 200)}`;
    }
    throw new Error(msg);
  }

  let text = "";
  try {
    text = res.json?.text ?? "";
  } catch {
    text = res.text ?? "";
  }
  // whisper.cpp marks non-speech like [BLANK_AUDIO], [Music], (wind blowing)
  return text.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
}
