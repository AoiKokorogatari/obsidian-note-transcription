import assert from "node:assert/strict";
import { test } from "node:test";
import { DailyLimitError, RejectedError, Transcriber } from "../.test-build/transcriber.mjs";

const wav = new Uint8Array([82, 73, 70, 70, 255, 0]).buffer;
const options = { language: "ro", prompt: "" };

/** A transcriber whose waiting is instant but moves its clock. */
function make(post) {
  let clock = 0;
  const s = { waits: [] };
  s.transcriber = new Transcriber(
    post,
    async (ms) => {
      s.waits.push(ms);
      clock += ms;
    },
    () => clock
  );
  return s;
}

test("sends the audio as base64 and returns the text", async () => {
  let sent;
  const { transcriber } = make(async (b) => ((sent = b), { status: 200, body: { text: "gata" } }));
  assert.equal(await transcriber.transcribe(wav, options), "gata");
  assert.deepEqual(new Uint8Array(Buffer.from(sent.audio, "base64")), new Uint8Array(wav));
});

test("an outage loses no words: it retries until the connection is back", async () => {
  let n = 0;
  let retries = 0;
  const s = make(async () => {
    n++;
    if (n === 1) throw new Error("net::ERR_INTERNET_DISCONNECTED");
    if (n === 2) return { status: 502, body: {} };
    if (n === 3) return { status: 429, body: { error: "too many requests." } };
    return { status: 200, body: { text: "ok" } };
  });
  assert.equal(await s.transcriber.transcribe(wav, { ...options, onRetry: () => retries++ }), "ok");
  assert.equal(retries, 3);
  assert.deepEqual(s.waits, [1000, 2000, 4000]);
});

test("gives up after about ten minutes", async () => {
  const s = make(async () => {
    throw new Error("offline");
  });
  await assert.rejects(s.transcriber.transcribe(wav, options), /offline/);
  const total = s.waits.reduce((a, b) => a + b, 0);
  assert.ok(total > 9 * 60_000 && total <= 10 * 60_000);
});

test("doesn't retry when it can't help", async () => {
  const limit = make(async () => ({ status: 429, body: { code: "daily_limit", error: "used up" } }));
  await assert.rejects(limit.transcriber.transcribe(wav, options), DailyLimitError);
  const rejected = make(async () => ({ status: 413, body: { error: "too long" } }));
  await assert.rejects(rejected.transcriber.transcribe(wav, options), RejectedError);
  assert.equal(limit.waits.length + rejected.waits.length, 0);
});

test("stops retrying when the plugin unloads", async () => {
  const s = make(async () => {
    throw new Error("offline");
  });
  await assert.rejects(s.transcriber.transcribe(wav, { ...options, cancelled: () => true }));
  assert.equal(s.waits.length, 0);
});
