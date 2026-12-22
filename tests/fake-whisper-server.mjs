#!/usr/bin/env node
/** Behaves like whisper-server on the outside; its "transcript" is a JSON report of what it was asked. */
import http from "node:http";

const args = process.argv.slice(2);
if (process.env.FAKE_REJECT_BEAM && args.includes("-bs")) {
  console.error("error: unknown argument: -bs");
  process.exit(1);
}
const port = Number(args[args.indexOf("--port") + 1]);
http
  .createServer(async (req, res) => {
    if (req.url !== "/inference") return res.end("ok");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const form = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData();
    const wav = Buffer.from(await form.get("file").arrayBuffer());
    const report = {
      args,
      riff: wav.subarray(0, 4).toString(),
      bytes: wav.length,
      language: form.get("language"),
      prompt: form.get("prompt"),
    };
    res.end(JSON.stringify({ text: JSON.stringify(report).replace(/\[/g, "<").replace(/\]/g, ">") }));
  })
  .listen(port, "127.0.0.1");
