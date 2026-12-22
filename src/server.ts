/**
 * Downloads, starts and stops a local Whisper server so the user never has to touch a terminal.
 *
 * Server program, in order of preference:
 *  1. A path the user set in settings (advanced).
 *  2. macOS: an existing Homebrew whisper-server (brew install whisper-cpp).
 *  3. Windows: official whisper.cpp build (whisper-bin-x64.zip from GitHub releases).
 *     macOS / Linux: Mozilla's whisperfile (single portable executable from llamafile releases), see WHISPERFILE_TAG.
 * Models come from huggingface.co/ggerganov/whisper.cpp.
 */
import { requestUrl } from "obsidian";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as https from "https";
import * as http from "http";
import { spawn, execFileSync, ChildProcess } from "child_process";

export type ModelId = "base" | "large-v3-turbo";

export const MODELS: Record<ModelId, { file: string; label: string; sizeMB: number }> = {
  base: { file: "ggml-base.bin", label: "Base: fast, good accuracy (148 MB)", sizeMB: 148 },
  "large-v3-turbo": {
    file: "ggml-large-v3-turbo.bin",
    label: "Large v3 Turbo: best accuracy, slower, needs ~2 GB RAM (1.6 GB)",
    sizeMB: 1624,
  },
};

/** The last whisperfile that includes the HTTP server; from 0.10 on it only transcribes files. */
const WHISPERFILE_TAG = "0.9.3";

const MODEL_URL = (file: string) => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${file}`;

export type Progress = (label: string, fraction: number | null) => void;

export interface ServerOptions {
  model: ModelId;
  port: number;
  customServerPath: string;
  idleMinutes: number;
  beamSearch: boolean;
}

export class WhisperServer {
  private proc: ChildProcess | null = null;
  private runningModel: ModelId | null = null;
  private ready: Promise<void> | null = null;
  private idleTimer: number | null = null;
  private log: string[] = [];
  private installing: Promise<void> | null = null;
  onStateChange: () => void = () => {};

  constructor(private getOpts: () => ServerOptions) {}

  // ---------- locations ----------

  get dataDir(): string {
    // Voice Scribe, this plugin's predecessor, kept the same files here; reuse them instead of downloading again.
    const old = this.dataDirNamed("Voice Scribe", "voice-scribe");
    return fs.existsSync(old) ? old : this.dataDirNamed("Obsidian Note Transcription", "obsidian-note-transcription");
  }
  private dataDirNamed(name: string, linuxName: string): string {
    const home = os.homedir();
    if (process.platform === "darwin") return path.join(home, "Library", "Application Support", name);
    if (process.platform === "win32") return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), name);
    return path.join(process.env.XDG_DATA_HOME || path.join(home, ".local", "share"), linuxName);
  }
  private get binDir(): string {
    return path.join(this.dataDir, "server");
  }
  private get modelsDir(): string {
    return path.join(this.dataDir, "models");
  }
  modelPath(id: ModelId): string {
    return path.join(this.modelsDir, MODELS[id].file);
  }
  isModelInstalled(id: ModelId): boolean {
    return fs.existsSync(this.modelPath(id));
  }

  get endpoint(): string {
    return `http://127.0.0.1:${this.getOpts().port}/inference`;
  }

  get isRunning(): boolean {
    return !!this.proc && this.proc.exitCode === null;
  }

  get recentLog(): string {
    return this.log.slice(-15).join("\n");
  }

  /** Path of the server program to run, or null if it still has to be downloaded. */
  serverProgram(): string | null {
    const custom = this.getOpts().customServerPath.trim();
    if (custom) return custom;
    if (process.platform === "darwin") {
      for (const p of ["/opt/homebrew/bin/whisper-server", "/usr/local/bin/whisper-server"]) {
        if (fs.existsSync(p)) return p;
      }
    }
    try {
      const info = JSON.parse(fs.readFileSync(path.join(this.binDir, "installed.json"), "utf8"));
      // Voice Scribe may have downloaded a whisperfile that can't run as a server.
      if (info.name === "whisperfile" && info.version !== WHISPERFILE_TAG) return null;
      if (info.path && fs.existsSync(info.path)) return info.path;
    } catch {
      /* not installed */
    }
    return null;
  }

  serverDescription(): string {
    const p = this.serverProgram();
    if (!p) return "Not installed yet";
    if (p === this.getOpts().customServerPath.trim()) return `Custom: ${p}`;
    if (p.includes("homebrew") || p.startsWith("/usr/local/bin")) return `Homebrew whisper-server (${p})`;
    try {
      const info = JSON.parse(fs.readFileSync(path.join(this.binDir, "installed.json"), "utf8"));
      return `${info.name} ${info.version} (downloaded)`;
    } catch {
      return p;
    }
  }

  // ---------- install ----------

  /** Download whatever is missing (server program and the selected model). Safe to call repeatedly. */
  ensureInstalled(progress: Progress): Promise<void> {
    if (this.installing) return this.installing;
    this.installing = (async () => {
      if (!this.serverProgram()) await this.installServer(progress);
      const model = this.getOpts().model;
      if (!this.isModelInstalled(model)) await this.installModel(model, progress);
    })().finally(() => {
      this.installing = null;
      this.onStateChange();
    });
    return this.installing;
  }

  get isInstalling(): boolean {
    return !!this.installing;
  }

  async installModel(id: ModelId, progress: Progress): Promise<void> {
    fs.mkdirSync(this.modelsDir, { recursive: true });
    const m = MODELS[id];
    await downloadFile(MODEL_URL(m.file), this.modelPath(id), (f) =>
      progress(`Downloading Whisper ${id} model`, f)
    );
  }

  private async installServer(progress: Progress): Promise<void> {
    fs.mkdirSync(this.binDir, { recursive: true });
    progress("Finding the Whisper server download", null);

    if (process.platform === "win32") {
      const rel = await findReleaseAsset("ggml-org/whisper.cpp", (n) => /^whisper-bin-x64\.zip$/i.test(n));
      const zip = path.join(this.binDir, rel.asset.name);
      await downloadFile(rel.asset.browser_download_url, zip, (f) => progress("Downloading Whisper server", f));
      progress("Unpacking Whisper server", null);
      const dest = path.join(this.binDir, "whisper.cpp");
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(dest, { recursive: true });
      const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
      await run(tar, ["-xf", zip, "-C", dest]);
      fs.rmSync(zip, { force: true });
      const exe = findFile(dest, "whisper-server.exe");
      if (!exe) throw new Error("whisper-server.exe was not found in the downloaded package.");
      this.writeInstalled({ name: "whisper.cpp", version: rel.tag, path: exe });
    } else {
      const rel = await findReleaseAsset(
        "mozilla-ai/llamafile",
        (n) => n === `whisperfile-${WHISPERFILE_TAG}`,
        WHISPERFILE_TAG
      );
      const bin = path.join(this.binDir, "whisperfile");
      await downloadFile(rel.asset.browser_download_url, bin, (f) => progress("Downloading Whisper server", f));
      fs.chmodSync(bin, 0o755);
      this.writeInstalled({ name: "whisperfile", version: rel.tag, path: bin });
    }
  }

  private writeInstalled(info: { name: string; version: string; path: string }): void {
    fs.writeFileSync(path.join(this.binDir, "installed.json"), JSON.stringify(info, null, 2));
  }

  /** Delete downloaded files (server and/or a model). */
  removeModel(id: ModelId): void {
    if (this.runningModel === id) this.stop();
    fs.rmSync(this.modelPath(id), { force: true });
    this.onStateChange();
  }

  // ---------- run ----------

  /** Start the server if needed (or restart it with a different model) and wait until it answers. */
  async ensureRunning(): Promise<string> {
    const opts = this.getOpts();
    this.touch();
    if (this.isRunning && this.runningModel === opts.model && this.ready) {
      await this.ready;
      return this.endpoint;
    }
    if (this.isRunning) this.stop();

    const program = this.serverProgram();
    if (!program) throw new Error("the Whisper server isn't downloaded yet.");
    if (!this.isModelInstalled(opts.model)) throw new Error(`the ${opts.model} model isn't downloaded yet.`);

    this.killStale();
    // Accuracy/speed tuning flags. If this particular build doesn't understand them (or needs --server),
    // fall back step by step rather than failing.
    const threads = Math.min(8, Math.max(4, Math.floor(os.cpus().length / 2)));
    const tuning = ["-t", String(threads), ...(opts.beamSearch ? ["-bs", "5", "-bo", "5"] : [])];
    const attempts = [tuning, [...tuning, "--server"], [], ["--server"]];
    this.ready = (async () => {
      let lastErr: unknown;
      for (const extra of attempts) {
        try {
          await this.launch(program, opts, extra);
          return;
        } catch (e) {
          lastErr = e;
          // Only retry when the server rejected its arguments; other failures won't be fixed by retrying.
          if (!/usage|unknown|invalid|unrecognized|no input file|--server|error: .*argument/i.test(this.recentLog)) throw e;
        }
      }
      throw lastErr;
    })();
    try {
      await this.ready;
    } catch (e) {
      this.ready = null;
      this.stop();
      throw e;
    }
    return this.endpoint;
  }

  private launch(program: string, opts: ServerOptions, extra: string[]): Promise<void> {
    this.log = [];
    const args = ["-m", this.modelPath(opts.model), "--host", "127.0.0.1", "--port", String(opts.port), ...extra];

    const isApe = path.basename(program) === "whisperfile";
    // whisperfile is an "actually portable executable": it must be started through sh on macOS/Linux.
    const cmd = isApe ? "/bin/sh" : program;
    const cmdArgs = isApe ? [program, ...args] : args;

    const proc = spawn(cmd, cmdArgs, {
      cwd: path.dirname(program),
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = proc;
    this.runningModel = opts.model;
    if (proc.pid) fs.writeFileSync(path.join(this.dataDir, "server.pid"), String(proc.pid));

    const collect = (d: Buffer) => {
      for (const line of d.toString().split(/\r?\n/)) if (line.trim()) this.log.push(line);
      if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
    };
    proc.stdout?.on("data", collect);
    proc.stderr?.on("data", collect);
    proc.on("exit", () => {
      if (this.proc === proc) {
        this.proc = null;
        this.runningModel = null;
        this.ready = null;
        this.onStateChange();
      }
    });
    this.onStateChange();

    return new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const timeoutMs = opts.model === "large-v3-turbo" ? 180_000 : 90_000;
      let done = false;
      const fail = (msg: string) => {
        if (done) return;
        done = true;
        reject(new Error(msg + (this.recentLog ? `\n\nServer output:\n${this.recentLog}` : "")));
      };
      proc.on("error", (e) => fail(`couldn't start the Whisper server (${e.message}).`));
      proc.on("exit", (code) => fail(`the Whisper server stopped right after starting (exit code ${code}).`));
      const poll = () => {
        if (done) return;
        const req = http.get({ host: "127.0.0.1", port: opts.port, path: "/", timeout: 2000 }, (res) => {
          res.resume();
          done = true;
          this.onStateChange();
          resolve();
        });
        req.on("error", () => {
          if (Date.now() - started > timeoutMs) fail("the Whisper server took too long to start.");
          else window.setTimeout(poll, 700);
        });
        req.on("timeout", () => req.destroy());
      };
      window.setTimeout(poll, 500);
    });
  }

  /** Reset the idle shutdown timer. */
  touch(): void {
    if (this.idleTimer !== null) window.clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const mins = this.getOpts().idleMinutes;
    if (mins > 0) this.idleTimer = window.setTimeout(() => this.stop(), mins * 60_000);
  }

  stop(): void {
    if (this.idleTimer !== null) window.clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const proc = this.proc;
    this.proc = null;
    this.runningModel = null;
    this.ready = null;
    if (proc && proc.exitCode === null && proc.pid) {
      try {
        // Kill the whole process group on macOS/Linux (sh + whisperfile).
        if (process.platform !== "win32") process.kill(-proc.pid, "SIGTERM");
        else proc.kill();
      } catch {
        try {
          proc.kill();
        } catch {
          /* already gone */
        }
      }
    }
    try {
      fs.rmSync(path.join(this.dataDir, "server.pid"), { force: true });
    } catch {
      /* ignore */
    }
    this.onStateChange();
  }

  /** If Obsidian crashed last time, a server may still be running; stop it so the port is free. */
  private killStale(): void {
    const pidFile = path.join(this.dataDir, "server.pid");
    try {
      const pid = parseInt(fs.readFileSync(pidFile, "utf8"), 10);
      if (pid > 0 && isOurServer(pid)) {
        try {
          if (process.platform !== "win32") process.kill(-pid, "SIGTERM");
          else process.kill(pid);
        } catch {
          /* not running */
        }
      }
      fs.rmSync(pidFile, { force: true });
    } catch {
      /* no pid file */
    }
  }
}

// ---------- helpers ----------

interface Asset {
  name: string;
  browser_download_url: string;
}

/** The matching download from the newest release that has one, or from one particular release. */
async function findReleaseAsset(
  repo: string,
  match: (name: string) => boolean,
  tag?: string
): Promise<{ tag: string; asset: Asset }> {
  const res = await requestUrl({
    url: `https://api.github.com/repos/${repo}/releases` + (tag ? `/tags/${tag}` : "?per_page=40"),
    headers: { Accept: "application/vnd.github+json" },
    throw: false,
  });
  if (res.status >= 400) throw new Error(`couldn't look up ${repo} releases on GitHub (HTTP ${res.status}).`);
  const releases = [res.json].flat() as { tag_name: string; draft: boolean; prerelease: boolean; assets: Asset[] }[];
  // whisper.cpp attaches builds only to some releases, and lately to pre-releases, so those are the second choice.
  for (const prerelease of [false, true]) {
    for (const r of releases) {
      if (r.draft || r.prerelease !== prerelease) continue;
      const a = r.assets.find((x) => match(x.name));
      if (a) return { tag: r.tag_name, asset: a };
    }
  }
  throw new Error(`no suitable download found in ${repo} releases.`);
}

/** Stream a (possibly large) file to disk, following redirects, reporting progress 0..1. */
export function downloadFile(url: string, dest: string, onProgress: (f: number | null) => void, redirects = 0): Promise<void> {
  return new Promise((resolve, reject) => {
    if (redirects > 10) return reject(new Error("too many redirects"));
    const lib = url.startsWith("https:") ? https : http;
    const req = lib.get(url, { headers: { "User-Agent": "obsidian-note-transcription" } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        downloadFile(next, dest, onProgress, redirects + 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error(`download failed (HTTP ${status}) for ${url}`));
      }
      const total = parseInt(String(res.headers["content-length"] || "0"), 10);
      let got = 0;
      let lastReport = 0;
      const tmp = dest + ".part";
      const out = fs.createWriteStream(tmp);
      res.on("data", (chunk: Buffer) => {
        got += chunk.length;
        const now = Date.now();
        if (now - lastReport > 250) {
          lastReport = now;
          onProgress(total ? got / total : null);
        }
      });
      res.pipe(out);
      out.on("finish", () => {
        out.close();
        if (total && got !== total) {
          fs.rmSync(tmp, { force: true });
          return reject(new Error("download was interrupted, please try again."));
        }
        fs.renameSync(tmp, dest);
        onProgress(1);
        resolve();
      });
      const onErr = (e: Error) => {
        out.destroy();
        fs.rmSync(tmp, { force: true });
        reject(e);
      };
      res.on("error", onErr);
      out.on("error", onErr);
    });
    req.on("error", reject);
  });
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let err = "";
    p.stderr?.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} failed: ${err.trim()}`))));
  });
}

function findFile(dir: string, name: string): string | null {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(p, name);
      if (found) return found;
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return p;
    }
  }
  return null;
}

/** Make sure a pid from a previous run still belongs to a Whisper server before killing it. */
function isOurServer(pid: number): boolean {
  try {
    const out =
      process.platform === "win32"
        ? execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true }).toString()
        : execFileSync("ps", ["-p", String(pid), "-o", "command="]).toString();
    return /whisper/i.test(out);
  } catch {
    return false;
  }
}
