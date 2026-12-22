import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WhisperServer } from "../.test-build/server.mjs";
import { transcribe } from "../.test-build/transcriber.mjs";

globalThis.window = globalThis;
const FAKE = fileURLToPath(new URL("./fake-whisper-server.mjs", import.meta.url));
const wav = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0]).buffer;

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** A server manager whose files live in a throwaway home folder. */
async function make(t, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "whisper-"));
  const before = { HOME: process.env.HOME, XDG_DATA_HOME: process.env.XDG_DATA_HOME };
  process.env.HOME = home;
  process.env.XDG_DATA_HOME = path.join(home, "data");
  const opts = { model: "base", port: await freePort(), customServerPath: FAKE, idleMinutes: 0, beamSearch: true, ...options };
  const server = new WhisperServer(() => opts);
  t.after(() => {
    server.stop();
    delete globalThis.fakeRequest;
    for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    fs.rmSync(home, { recursive: true, force: true });
  });
  const addModel = () => {
    fs.mkdirSync(path.dirname(server.modelPath("base")), { recursive: true });
    fs.writeFileSync(server.modelPath("base"), "model");
  };
  return { server, home, opts, addModel };
}
const report = (text) => JSON.parse(text.replace(/</g, "[").replace(/>/g, "]"));

test("starts Whisper, sends it audio with language and full prompt, and stops it", async (t) => {
  const { server, addModel } = await make(t);
  addModel();
  const endpoint = await server.ensureRunning();
  const prompt = "Cluj-Napoca, " + "vocabular ".repeat(40).trim();
  const r = report(await transcribe(wav, { endpoint, model: "", language: "ro" }, prompt));
  assert.deepEqual([r.riff, r.bytes, r.language, r.prompt], ["RIFF", 8, "ro", prompt]);
  assert.equal(r.args[r.args.indexOf("-m") + 1], server.modelPath("base"));
  assert.ok(r.args.includes("-bs"));
  server.stop();
  await new Promise((done) => setTimeout(done, 300));
  await assert.rejects(fetch(endpoint));
});

test("starts without the tuning flags when a build doesn't know them", async (t) => {
  process.env.FAKE_REJECT_BEAM = "1";
  t.after(() => delete process.env.FAKE_REJECT_BEAM);
  const { server, addModel } = await make(t);
  addModel();
  const endpoint = await server.ensureRunning();
  const r = report(await transcribe(wav, { endpoint, model: "", language: "auto" }, ""));
  assert.equal(r.args.includes("-bs"), false);
});

test("reuses Voice Scribe's downloads", async (t) => {
  const { server, home } = await make(t);
  assert.match(server.dataDir, /note.transcription$/i);
  const old = process.platform === "darwin" ? "Library/Application Support/Voice Scribe" : "data/voice-scribe";
  fs.mkdirSync(path.join(home, old, "models"), { recursive: true });
  fs.writeFileSync(path.join(home, old, "models", "ggml-base.bin"), "model");
  assert.equal(server.isModelInstalled("base"), true);
});

test("downloads the whisperfile that has a server, replacing a newer one that doesn't", { skip: process.platform !== "linux" }, async (t) => {
  const { server, addModel } = await make(t, { customServerPath: "" });
  addModel();
  const bin = path.join(server.dataDir, "server");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "whisperfile"), "cli only");
  fs.writeFileSync(
    path.join(bin, "installed.json"),
    JSON.stringify({ name: "whisperfile", version: "0.10.7", path: path.join(bin, "whisperfile") })
  );
  assert.equal(server.serverProgram(), null);

  const files = http.createServer((_req, res) => res.end("with server")).listen(0, "127.0.0.1");
  await new Promise((r) => files.once("listening", r));
  t.after(() => files.close());
  const asked = [];
  globalThis.fakeRequest = async ({ url }) => {
    asked.push(url);
    const link = `http://127.0.0.1:${files.address().port}/whisperfile`;
    return {
      status: 200,
      json: { tag_name: "0.9.3", draft: false, prerelease: false, assets: [{ name: "whisperfile-0.9.3", browser_download_url: link }] },
    };
  };
  await server.ensureInstalled(() => {});
  assert.deepEqual(asked, ["https://api.github.com/repos/mozilla-ai/llamafile/releases/tags/0.9.3"]);
  assert.equal(fs.readFileSync(server.serverProgram(), "utf8"), "with server");
});
