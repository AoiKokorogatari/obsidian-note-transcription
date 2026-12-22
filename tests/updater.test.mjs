import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { installRelease, installedVersion, isNewer } from "../.test-build/updater.mjs";

const ID = "obsidian-note-transcription";

function fixture(t, { version = "2.1.0", damage, id = ID } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ id: ID, version: "2.0.0" }));
  fs.writeFileSync(path.join(dir, "main.js"), "old");
  fs.writeFileSync(path.join(dir, "data.json"), "settings");
  const files = {
    "main.js": "new",
    "styles.css": "css",
    "manifest.json": JSON.stringify({ id, version, minAppVersion: "1.4.0" }),
  };
  const assets = Object.entries(files).map(([name, data]) => ({
    name,
    browser_download_url: name,
    digest: "sha256:" + createHash("sha256").update(data).digest("hex"),
  }));
  const download = async (name) => new TextEncoder().encode(files[name] + (damage === name ? "x" : "")).buffer;
  const install = (supports = () => true) => installRelease(dir, ID, { tag_name: "2.1.0", assets }, download, supports);
  const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
  return { dir, install, read };
}

test("compares versions by number", () => {
  assert.ok(isNewer("2.10.0", "2.9.9"));
  assert.ok(!isNewer("2.0.0", "2.0.0"));
  assert.ok(!isNewer("1.9.9", "2.0.0"));
});

test("installs a release and keeps the settings", async (t) => {
  const f = fixture(t);
  await f.install();
  assert.equal(installedVersion(f.dir), "2.1.0");
  assert.equal(f.read("main.js"), "new");
  assert.equal(f.read("data.json"), "settings");
  assert.deepEqual(fs.readdirSync(f.dir).sort(), ["data.json", "main.js", "manifest.json", "styles.css"]);
});

for (const [name, options, supports] of [
  ["damaged", { damage: "styles.css" }],
  ["mislabelled", { version: "2.0.5" }],
  ["foreign", { id: "something-else" }],
  ["unsupported", {}, () => false],
]) {
  test(`leaves the installed version alone when the release is ${name}`, async (t) => {
    const f = fixture(t, options);
    await assert.rejects(f.install(supports));
    assert.equal(installedVersion(f.dir), "2.0.0");
    assert.equal(f.read("main.js"), "old");
  });
}

test("package.json and manifest.json have the same version", () => {
  const v = (f) => JSON.parse(fs.readFileSync(f, "utf8")).version;
  assert.equal(v("package.json"), v("manifest.json"));
});
