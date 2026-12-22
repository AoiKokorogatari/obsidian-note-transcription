import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";

/** manifest.json goes last: it is what marks the new version as installed. */
const FILES = ["main.js", "styles.css", "manifest.json"];

export interface Release {
  tag_name: string;
  assets: { name: string; browser_download_url: string; digest?: string | null }[];
}

/** True if version a is newer than b (plain x.y.z versions). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

export function installedVersion(dir: string): string {
  return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).version;
}

/**
 * Download a release into the plugin folder. Everything is fetched and checked before any file is
 * replaced, so a failed download leaves the working version untouched.
 */
export async function installRelease(
  dir: string,
  pluginId: string,
  release: Release,
  download: (url: string) => Promise<ArrayBuffer>,
  supportsApp: (minAppVersion: string) => boolean
): Promise<void> {
  const files: { name: string; data: Buffer }[] = [];
  for (const name of FILES) {
    const asset = release.assets.find((a) => a.name === name);
    if (!asset) throw new Error(`release ${release.tag_name} has no ${name}`);
    const data = Buffer.from(await download(asset.browser_download_url));
    if (!asset.digest) throw new Error(`release ${release.tag_name} has no checksum for ${name}`);
    const actual = "sha256:" + createHash("sha256").update(data).digest("hex");
    if (asset.digest !== actual) throw new Error(`${name} was damaged during download`);
    files.push({ name, data });
  }

  const manifest = JSON.parse(files[files.length - 1].data.toString("utf8"));
  if (manifest.id !== pluginId || manifest.version !== release.tag_name) {
    throw new Error(`release ${release.tag_name} doesn't match its manifest`);
  }
  if (!supportsApp(manifest.minAppVersion)) {
    throw new Error(`version ${manifest.version} needs Obsidian ${manifest.minAppVersion} or newer`);
  }

  for (const f of files) fs.writeFileSync(path.join(dir, f.name + ".new"), f.data);
  for (const f of files) fs.renameSync(path.join(dir, f.name + ".new"), path.join(dir, f.name));
}
