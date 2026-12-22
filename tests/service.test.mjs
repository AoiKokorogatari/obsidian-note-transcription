import assert from "node:assert/strict";
import { test } from "node:test";
import service from "../service/src/index.js";

const post = (body) =>
  new Request("https://service.example/transcribe", { method: "POST", body: JSON.stringify(body) });
const fakeAI = (run) => {
  const calls = [];
  return { calls, AI: { run: async (model, input) => (calls.push({ model, input }), run()) } };
};

test("transcribes with the chosen language and prompt", async () => {
  const env = fakeAI(() => ({ text: "Bună ziua.", word_count: 2 }));
  const res = await service.fetch(post({ audio: "AAAA", language: "ro", prompt: "Cluj" }), env);
  assert.deepEqual(await res.json(), { text: "Bună ziua." });
  assert.deepEqual(env.calls[0], {
    model: "@cf/openai/whisper-large-v3-turbo",
    input: { audio: "AAAA", task: "transcribe", language: "ro", initial_prompt: "Cluj" },
  });
});

test("lets Whisper detect the language on auto", async () => {
  const env = fakeAI(() => ({ text: "" }));
  assert.equal((await service.fetch(post({ audio: "AAAA", language: "auto" }), env)).status, 200);
  assert.equal("language" in env.calls[0].input, false);
});

test("reports the used-up free allowance separately from other failures", async (t) => {
  t.mock.method(console, "error", () => {});
  const failing = (message) =>
    fakeAI(() => {
      throw new Error(message);
    });
  const limit = await service.fetch(post({ audio: "AAAA" }), failing("3036: daily free allocation of 10,000 neurons"));
  assert.equal((await limit.json()).code, "daily_limit");
  const busy = await service.fetch(post({ audio: "AAAA" }), failing("3040: out of capacity"));
  assert.equal(busy.status, 502);
  assert.equal((await busy.json()).code, undefined);
});

test("refuses bad, oversized and excessive requests without spending the allowance", async () => {
  const env = fakeAI(() => ({ text: "x" }));
  const status = async (body, e = env) => (await service.fetch(post(body), e)).status;
  assert.equal(await status(null), 400);
  assert.equal(await status({ audio: "AAAA", language: "ro; drop" }), 400);
  assert.equal(await status({ audio: "A".repeat(1_500_001) }), 413);
  assert.equal(await status({ audio: "AAAA" }, { ...env, LIMITER: { limit: async () => ({ success: false }) } }), 429);
  assert.equal(env.calls.length, 0);
});
