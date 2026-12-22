import assert from "node:assert/strict";
import { test } from "node:test";
import { Segmenter } from "../.test-build/segmenter.mjs";

const RATE = 16000;
const options = { sampleRate: RATE, threshold: 0.005, pauseMs: 700, minMs: 2500, maxMs: 20000, prerollMs: 400 };

function run(parts) {
  const out = [];
  const seg = new Segmenter(options, (s) => out.push(s));
  for (const [seconds, level] of parts) {
    for (let i = 0; i < (seconds * RATE) / 1024; i++) {
      seg.push(Float32Array.from({ length: 1024 }, (_, k) => level * Math.sin(k / 5)));
    }
  }
  seg.flush();
  return out;
}

test("cuts at pauses and sends nothing for silence", () => {
  const out = run([[1, 0.0005], [4, 0.2], [2, 0.0005], [3, 0.2], [30, 0.0005]]);
  assert.equal(out.length, 2);
  const seconds = out.reduce((n, s) => n + s.samples.length / RATE, 0);
  assert.ok(seconds > 7 && seconds < 8.7, `${seconds} s sent`);
});

test("nonstop speech stays within the length the service accepts", () => {
  const out = run([[1, 0.0005], [50, 0.2]]);
  assert.ok(out.length >= 3);
  assert.ok(out.every((s) => s.samples.length / RATE < 21));
});
