/**
 * Turns short recordings into text with Whisper on Cloudflare Workers AI.
 * It runs inside the free daily allowance and needs no key. Nothing is stored.
 */
const MODEL = "@cf/openai/whisper-large-v3-turbo";
/** 35 s of 16 kHz 16-bit audio in base64; the plugin sends at most 30 s. */
const MAX_AUDIO_CHARS = 1_500_000;
const MAX_PROMPT_CHARS = 800;

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/") {
      return reply(200, { service: "Obsidian Note Transcription", model: MODEL });
    }
    if (request.method !== "POST" || pathname !== "/transcribe") return reply(404, { error: "not found." });

    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (env.LIMITER && !(await env.LIMITER.limit({ key: ip })).success) {
      return reply(429, { error: "too many requests." });
    }
    if (Number(request.headers.get("content-length")) > MAX_AUDIO_CHARS + 10_000) {
      return reply(413, { error: "the recording is too long." });
    }

    const body = await request.json().catch(() => null);
    const { audio, language = "auto", prompt = "" } = body ?? {};
    if (typeof audio !== "string" || !audio || typeof language !== "string" || typeof prompt !== "string") {
      return reply(400, { error: "bad request." });
    }
    if (audio.length > MAX_AUDIO_CHARS) return reply(413, { error: "the recording is too long." });
    if (language !== "auto" && !/^[a-z]{2}$/.test(language)) return reply(400, { error: "unsupported language." });

    const input = { audio, task: "transcribe" };
    if (language !== "auto") input.language = language;
    if (prompt) input.initial_prompt = prompt.slice(-MAX_PROMPT_CHARS);
    try {
      const result = await env.AI.run(MODEL, input);
      return reply(200, { text: result.text ?? "" });
    } catch (e) {
      const message = String(e?.message ?? e);
      console.error("Whisper failed:", message);
      // https://developers.cloudflare.com/workers-ai/platform/errors/
      if (/\b(3036|4006)\b|free allocation/i.test(message)) {
        return reply(429, { code: "daily_limit", error: "today's free transcription time is used up." });
      }
      return reply(502, { error: "the transcription service had a problem." });
    }
  },
};

function reply(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
