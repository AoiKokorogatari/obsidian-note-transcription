import {
  FileSystemAdapter,
  MarkdownView,
  Notice,
  Plugin,
  TFile,
  moment,
  normalizePath,
  requestUrl,
  requireApiVersion,
  setIcon,
} from "obsidian";
import * as nodeFs from "fs";
import { EditorView, ViewUpdate } from "@codemirror/view";
import { GITHUB_REPO } from "./config";
import { cleanTranscript } from "./filters";
import { Chunk, ChunkedRecorder } from "./recorder";
import { MODELS, WhisperServer } from "./server";
import { DEFAULT_SETTINGS, NoteTranscriptionSettings, NoteTranscriptionSettingTab } from "./settings";
import { transcribe, TranscribeOptions } from "./transcriber";
import { installRelease, installedVersion, isNewer, Release } from "./updater";

const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** One listening run: a callout inserted where the cursor was, and the spot inside it where new text goes. */
interface Session {
  view: MarkdownView;
  cm: EditorView;
  file: TFile;
  /** Offset where the inserted block begins (tracked through edits). */
  start: number;
  /** Offset inside the callout where the next words are inserted (tracked through edits). */
  pos: number;
  /** The exact text inserted at start, so an empty callout can be cleaned up. */
  inserted: string;
  /** Length of the text after pos that belongs to our inserted block. */
  suffixLen: number;
  hasText: boolean;
  transcript: string;
  /** Serial, so text is inserted in the order it was spoken. */
  queue: Promise<void>;
  pending: number;
  mode: Mode;
  /** End (ms from start) of the last transcribed utterance, to detect long gaps → new paragraph. */
  lastEndMs: number;
  paraChars: number;
  startedAt: number;
  /** Vault path of the audio backup (lecture mode), if any. */
  audioPath: string | null;
}

type Mode = "dictation" | "lecture";

export default class NoteTranscriptionPlugin extends Plugin {
  settings: NoteTranscriptionSettings;
  server: WhisperServer;
  /** Human-readable progress of a running download / startup, shown in the status bar and settings. */
  setupProgress = "";
  private unloaded = false;
  private recorder: ChunkedRecorder | null = null;
  private starting = false;
  private current: Session | null = null;
  private sessions = new Set<Session>();
  private statusEl: HTMLElement | null = null;
  private iconEl: HTMLElement | null = null;
  private labelEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.server = new WhisperServer(() => ({
      model: this.settings.whisperModel,
      port: this.settings.port,
      customServerPath: this.settings.customServerPath,
      idleMinutes: this.settings.idleMinutes,
      beamSearch: this.settings.beamSearch,
    }));
    this.server.onStateChange = () => this.updateStatus();
    // Make sure Whisper doesn't outlive Obsidian.
    this.registerDomEvent(window, "beforeunload", () => this.server.stop());

    // Microphone button lives in the status bar (bottom right).
    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("note-transcription-status", "mod-clickable");
    this.iconEl = this.statusEl.createSpan({ cls: "note-transcription-icon" });
    this.labelEl = this.statusEl.createSpan({ cls: "note-transcription-label" });
    this.statusEl.onClickEvent(() => this.toggle());
    this.updateStatus();

    // Keep our insertion point correct while the user (or anything else) edits the note.
    this.registerEditorExtension(
      EditorView.updateListener.of((u: ViewUpdate) => {
        if (!u.docChanged) return;
        for (const s of this.sessions) {
          if (s.cm !== u.view) continue;
          s.start = u.changes.mapPos(s.start, -1);
          s.pos = u.changes.mapPos(s.pos, 1);
        }
      })
    );

    this.addCommand({
      id: "toggle-listening",
      name: "Start/stop listening",
      icon: "mic",
      callback: () => this.toggle(),
    });
    this.addCommand({
      id: "toggle-dictation",
      name: "Start/stop dictation",
      icon: "mic",
      callback: () => this.toggle("dictation"),
    });
    this.addCommand({
      id: "toggle-lecture",
      name: "Start/stop lecture recording",
      icon: "graduation-cap",
      callback: () => this.toggle("lecture"),
    });

    // Re-acquire the screen wake lock if the window was hidden and shown again during a lecture.
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible" && this.current?.mode === "lecture") this.acquireWakeLock();
    });
    this.registerInterval(window.setInterval(() => this.tick(), 1000));

    this.app.workspace.onLayoutReady(() => this.autoUpdate());
    this.registerInterval(window.setInterval(() => this.autoUpdate(), UPDATE_INTERVAL_MS));

    this.addSettingTab(new NoteTranscriptionSettingTab(this.app, this));
  }

  onunload(): void {
    this.unloaded = true;
    this.recorder?.stop();
    this.recorder = null;
    this.releaseWakeLock();
    this.server?.stop();
  }

  private get managed(): boolean {
    return this.settings.serverMode === "managed";
  }

  /** Whether the Whisper program or the chosen model still has to be downloaded. */
  needsSetup(): boolean {
    return this.managed && (!this.server.serverProgram() || !this.server.isModelInstalled(this.settings.whisperModel));
  }

  /** Download whatever is missing, showing progress. Throws on failure (after telling the user). */
  async runSetup(): Promise<void> {
    if (!this.needsSetup()) return;
    const notice = new Notice("Note Transcription: setting up Whisper (one-time download)…", 0);
    try {
      await this.server.ensureInstalled((label, f) => {
        this.setupProgress = f === null ? `${label}…` : `${label} ${Math.round(f * 100)}%`;
        notice.setMessage("Note Transcription: " + this.setupProgress);
        this.updateStatus();
      });
      notice.hide();
      new Notice("Note Transcription: Whisper is ready. Click the microphone to start dictating.", 8000);
    } catch (e) {
      notice.hide();
      new Notice("Note Transcription: setup failed. " + String((e as Error)?.message ?? e), 15000);
      throw e;
    } finally {
      this.setupProgress = "";
      this.updateStatus();
    }
  }

  /** Where and how to send audio; starts the managed server if needed. */
  async transcribeOptions(): Promise<TranscribeOptions> {
    if (this.managed) {
      const endpoint = await this.server.ensureRunning();
      return { endpoint, model: "", language: this.settings.language };
    }
    return { endpoint: this.settings.endpoint, model: this.settings.model, language: this.settings.language };
  }

  /** Start Whisper in the background so it's warm by the time the first chunk arrives. */
  private warmUp(): void {
    if (!this.managed || this.server.isRunning) return;
    this.setupProgress = `Starting Whisper (${this.settings.whisperModel})…`;
    this.updateStatus();
    this.server
      .ensureRunning()
      .catch((e) => {
        console.error("Note Transcription: server start failed", e);
        new Notice("Note Transcription: couldn't start Whisper. " + String((e as Error)?.message ?? e), 15000);
      })
      .finally(() => {
        this.setupProgress = "";
        this.updateStatus();
      });
  }

  private tick(): void {
    if (this.waitingVersion && !this.isBusy) {
      const version = this.waitingVersion;
      this.waitingVersion = null;
      void this.reload(version);
      return;
    }
    if (this.current?.mode === "lecture") this.updateStatus();
  }

  private autoUpdate(): void {
    if (this.settings.autoUpdate) {
      this.checkForUpdate().catch((e) => console.warn("Note Transcription: update check failed", e));
    }
  }

  private updating = false;
  /** A downloaded version that will be loaded once nothing is being recorded or transcribed. */
  private waitingVersion: string | null = null;
  /** Install the latest GitHub release if it is newer, then reload the plugin. Returns what happened. */
  async checkForUpdate(): Promise<string> {
    const adapter = this.app.vault.adapter;
    if (this.updating || !(adapter instanceof FileSystemAdapter) || !this.manifest.dir) return "Can't update right now.";
    this.updating = true;
    try {
      const res = await requestUrl({
        url: `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`,
        headers: { Accept: "application/vnd.github+json" },
      });
      const release = res.json as Release;
      const dir = adapter.getFullPath(this.manifest.dir);
      const newVersion = release.tag_name;
      if (isNewer(newVersion, installedVersion(dir))) {
        await installRelease(
          dir,
          this.manifest.id,
          release,
          async (url) => (await requestUrl({ url })).arrayBuffer,
          requireApiVersion
        );
      } else if (!isNewer(newVersion, this.manifest.version)) {
        return `You have the latest version (${this.manifest.version}).`;
      }
      if (this.isBusy) {
        this.waitingVersion = newVersion;
        return `Version ${newVersion} is downloaded and starts when the plugin is idle.`;
      }
      await this.reload(newVersion);
      return `Updated to version ${newVersion}.`;
    } finally {
      this.updating = false;
    }
  }

  private get isBusy(): boolean {
    return this.starting || !!this.recorder || this.sessions.size > 0 || this.server.isInstalling;
  }

  private async reload(version: string): Promise<void> {
    // Not part of the public API, but it's what Obsidian's own plugin updates use.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plugins = (this.app as any).plugins;
    const id = this.manifest.id;
    await plugins.disablePlugin(id);
    await plugins.loadManifests();
    await plugins.enablePlugin(id);
    new Notice(`Note Transcription was updated to version ${version}.`, 8000);
  }

  async loadSettings(): Promise<void> {
    const own = await this.loadData();
    // Settings this plugin has never saved come from its predecessor, Voice Scribe, if that was installed.
    const data = { ...(await this.loadVoiceScribeSettings()), ...own };
    this.settings = Object.assign({}, DEFAULT_SETTINGS);
    let imported = false;
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof NoteTranscriptionSettings)[]) {
      if (typeof data[key] !== typeof DEFAULT_SETTINGS[key]) continue;
      Object.assign(this.settings, { [key]: data[key] });
      imported = imported || own?.[key] === undefined;
    }
    // Keep the imported values even after Voice Scribe is deleted.
    if (imported) await this.saveSettings();
  }

  private async loadVoiceScribeSettings(): Promise<Record<string, unknown>> {
    try {
      const file = normalizePath(`${this.app.vault.configDir}/plugins/voice-scribe/data.json`);
      const data = JSON.parse(await this.app.vault.adapter.read(file));
      if ((data.settingsVersion ?? 1) < 2) {
        // Before Voice Scribe 1.3 these had other meanings.
        delete data.chunkSeconds;
        delete data.silenceThreshold;
      }
      return data;
    } catch {
      return {};
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private toggle(mode?: Mode): void {
    if (this.starting) return;
    if (this.recorder) {
      this.stop();
      return;
    }
    this.starting = true;
    this.start(mode ?? this.settings.defaultMode).finally(() => (this.starting = false));
  }

  private wakeLock: { release: () => Promise<void> } | null = null;
  private async acquireWakeLock(): Promise<void> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const wl = (navigator as any).wakeLock;
      if (wl && !this.wakeLock) {
        this.wakeLock = await wl.request("screen");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (this.wakeLock as any).addEventListener?.("release", () => (this.wakeLock = null));
      }
    } catch (e) {
      console.warn("Note Transcription: wake lock unavailable", e);
    }
  }
  private releaseWakeLock(): void {
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }

  /** Create the audio backup file in the vault and return a writer that appends to it in order. */
  private async createAudioBackup(): Promise<{ path: string; write: (b: Blob) => void; done: () => Promise<void> } | null> {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return null;
    const folder = normalizePath(this.settings.recordingsFolder || "Recordings");
    if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder).catch(() => {});
    let path = normalizePath(`${folder}/Lecture ${moment().format("YYYY-MM-DD HHmm")}.webm`);
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) {
      path = normalizePath(`${folder}/Lecture ${moment().format("YYYY-MM-DD HHmm")} (${i}).webm`);
    }
    await this.app.vault.createBinary(path, new ArrayBuffer(0));
    const full = adapter.getFullPath(path);
    let chain = Promise.resolve();
    return {
      path,
      write: (b: Blob) => {
        chain = chain.then(async () => {
          try {
            nodeFs.appendFileSync(full, Buffer.from(await b.arrayBuffer()));
          } catch (e) {
            console.error("Note Transcription: audio backup write failed", e);
          }
        });
      },
      done: () => chain,
    };
  }

  private audioBackup: { path: string; write: (b: Blob) => void; done: () => Promise<void> } | null = null;

  private async start(mode: Mode = "dictation"): Promise<void> {
    if (this.server.isInstalling) {
      new Notice("Note Transcription: still downloading Whisper. " + this.setupProgress);
      return;
    }
    if (this.needsSetup()) {
      const size = MODELS[this.settings.whisperModel].sizeMB;
      new Notice(`Note Transcription: first, Whisper needs a one-time download (about ${size} MB).`);
      try {
        await this.runSetup();
      } catch {
        /* already reported */
      }
      return;
    }
    const view = this.app.workspace.getActiveViewOfType(MarkdownView) ?? this.findMarkdownView();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cm = (view?.editor as any)?.cm as EditorView | undefined;
    if (!view || !view.file || !cm) {
      new Notice("Note Transcription: open a note and place your cursor first.");
      return;
    }

    const lecture = mode === "lecture";
    let backup: Awaited<ReturnType<typeof this.createAudioBackup>> = null;
    if (lecture && this.settings.lectureSaveAudio) {
      try {
        backup = await this.createAudioBackup();
      } catch (e) {
        new Notice("Note Transcription: couldn't create the audio file; continuing without an audio backup. " + String(e));
      }
    }

    const rec = new ChunkedRecorder(
      {
        deviceId: this.settings.deviceId || undefined,
        maxSeconds: lecture ? Math.max(this.settings.chunkSeconds, 25) : this.settings.chunkSeconds,
        threshold: this.settings.silenceThreshold,
        browserProcessing: this.settings.browserProcessing,
        lecture,
        onAudioData: backup ? backup.write : undefined,
      },
      (c) => this.enqueue(session, c)
    );
    const session = this.insertCallout(view, cm, view.file, mode, backup?.path ?? null);
    try {
      await rec.start();
    } catch (e) {
      console.error("Note Transcription: microphone error", e);
      this.removeIfEmpty(session, true);
      if (backup) await this.app.vault.adapter.remove(backup.path).catch(() => {});
      new Notice(
        "Note Transcription: could not access the microphone. On macOS allow Obsidian in System Settings → Privacy & Security → Microphone.\n" +
          String((e as Error)?.message ?? e)
      );
      return;
    }
    this.recorder = rec;
    this.current = session;
    this.audioBackup = backup;
    if (lecture) this.acquireWakeLock();
    this.updateStatus();
    this.warmUp();
  }

  private stop(): void {
    const session = this.current;
    const rec = this.recorder;
    const backup = this.audioBackup;
    this.recorder = null;
    this.current = null;
    this.audioBackup = null;
    this.releaseWakeLock();
    this.updateStatus();
    void (async () => {
      await rec?.stop();
      if (backup) {
        await backup.done();
        new Notice(`Note Transcription: lecture audio saved to ${backup.path}`, 8000);
      }
      if (!session) return;
      // The recorder emitted its final utterance before stop() resolved.
      await session.queue;
      this.finish(session);
    })();
  }

  /** Insert an empty foldable callout at the cursor and start a session pointing inside it. */
  private insertCallout(view: MarkdownView, cm: EditorView, file: TFile, mode: Mode, audioPath: string | null): Session {
    const editor = view.editor;
    const cursor = editor.getCursor("head");
    const offset = editor.posToOffset(cursor);
    const line = editor.getLine(cursor.line);
    const beforeOnLine = line.slice(0, cursor.ch);
    const afterOnLine = line.slice(cursor.ch);
    const prevLine = cursor.line > 0 ? editor.getLine(cursor.line - 1) : "";
    const nextLine = cursor.line < editor.lineCount() - 1 ? editor.getLine(cursor.line + 1) : "";

    // A callout must start on its own line and be separated from surrounding text by blank lines,
    // otherwise Markdown would merge neighbouring paragraphs into it.
    let before = "";
    if (beforeOnLine.trim()) before = "\n\n";
    else if (cursor.ch === 0 && prevLine.trim()) before = "\n";
    let suffix = "";
    if (afterOnLine.trim()) suffix = "\n\n";
    else if (nextLine.trim()) suffix = "\n";

    const now = moment();
    const titleTemplate = mode === "lecture" ? this.settings.lectureTitle : this.settings.calloutTitle;
    const title = (titleTemplate || "")
      .replace(/\{\{date\}\}/g, now.format("YYYY-MM-DD"))
      .replace(/\{\{time\}\}/g, now.format("HH:mm"))
      .trim();
    const fold = this.settings.startCollapsed ? "-" : "+";
    let header = `> [!${this.settings.calloutType || "quote"}]${fold}${title ? " " + title : ""}\n`;
    if (audioPath) header += `> ![[${audioPath}]]\n>\n`;
    header += "> ";
    const inserted = before + header + suffix;
    const pos = offset + before.length + header.length;

    cm.dispatch({
      changes: { from: offset, insert: inserted },
      selection: { anchor: pos },
      scrollIntoView: true,
    });

    const session: Session = {
      view,
      cm,
      file,
      start: offset,
      pos,
      inserted,
      suffixLen: suffix.length,
      hasText: false,
      transcript: "",
      queue: Promise.resolve(),
      pending: 0,
      mode,
      lastEndMs: 0,
      paraChars: 0,
      startedAt: Date.now(),
      audioPath,
    };
    this.sessions.add(session);
    return session;
  }

  private enqueue(session: Session, chunk: Chunk): void {
    if (this.managed && this.server.isRunning) this.server.touch(); // don't idle-stop mid-dictation
    session.pending++;
    this.updateStatus();
    session.queue = session.queue.then(async () => {
      try {
        if (this.unloaded) return;
        const raw = await this.transcribeChunk(chunk, this.buildPrompt(session));
        const quiet = chunk.level < Math.max(this.settings.silenceThreshold, 0.01) * 3 || chunk.speechMs < 800;
        const text = cleanTranscript(raw, quiet);
        if (text) {
          await this.insertText(session, text, chunk);
          session.transcript += " " + text;
          session.lastEndMs = chunk.endMs;
        }
      } catch (e) {
        if (this.unloaded) return;
        console.error("Note Transcription: transcription failed", e);
        this.notifyOnce("Note Transcription: transcription failed. " + String((e as Error)?.message ?? e));
      } finally {
        session.pending--;
        this.updateStatus();
      }
    });
  }

  private async transcribeChunk(chunk: Chunk, prompt: string): Promise<string> {
    const options = await this.transcribeOptions();
    try {
      return await transcribe(chunk.wav, options, prompt);
    } catch (e) {
      // If Whisper crashed on the way, start it again and give these words a second chance.
      // The connection breaks slightly before the crash itself is noticed.
      await sleep(500);
      if (!this.managed || this.server.isRunning || this.unloaded) throw e;
      return transcribe(chunk.wav, await this.transcribeOptions(), prompt);
    }
  }

  /**
   * Whisper's "prompt" steers spelling, language and style. We give it the user's vocabulary,
   * a Romanian sentence with diacritics when dictating in Romanian, and the end of what was already said.
   */
  private buildPrompt(s: Session): string {
    const parts: string[] = [];
    const vocab = this.settings.vocabulary.replace(/\s+/g, " ").trim();
    if (vocab) parts.push(vocab.slice(0, 300));
    const tail = s.transcript.trim().slice(-250);
    if (tail) parts.push(tail);
    else if (this.settings.language === "ro") parts.push(RO_HINT);
    return parts.join(" ");
  }

  private lastError = { msg: "", at: 0 };
  /** Show an error, but not the same one over and over for every chunk. */
  private notifyOnce(msg: string): void {
    const now = Date.now();
    if (msg === this.lastError.msg && now - this.lastError.at < 30_000) return;
    this.lastError = { msg, at: now };
    new Notice(msg, 10000);
  }

  private isAlive(s: Session): boolean {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return s.view.file?.path === s.file.path && (s.view.editor as any)?.cm === s.cm && s.cm.dom.isConnected;
  }

  private async insertText(s: Session, text: string, chunk: Chunk): Promise<void> {
    // Lectures: start a new paragraph after a long pause or when the paragraph gets long,
    // and put a timestamp (matching the audio recording) at the start of each paragraph.
    let newPara = false;
    let stamp = "";
    if (s.mode === "lecture") {
      newPara = s.hasText && (chunk.startMs - s.lastEndMs > 4000 || s.paraChars > 600);
      if ((newPara || !s.hasText) && this.settings.lectureTimestamps) stamp = `\`${formatClock(chunk.startMs)}\` `;
      s.paraChars = newPara ? text.length : s.paraChars + text.length;
    }
    if (stamp) text = stamp + text;
    if (newPara) text = "\n>\n> " + text;

    if (!this.isAlive(s)) {
      // The note was closed or the tab switched to another file: don't lose the words.
      await this.app.vault.process(s.file, (data) => data.replace(/\s*$/, "") + "\n> " + text + "\n");
      s.hasText = true;
      return;
    }
    const doc = s.cm.state.doc;
    const pos = Math.min(s.pos, doc.length);
    const prev = pos > 0 ? doc.sliceString(pos - 1, pos) : "";
    const insert = (prev && !/\s/.test(prev) && !newPara ? " " : "") + text;
    const sel = s.cm.state.selection.main;
    const cursorFollows = sel.empty && sel.head === pos;
    s.cm.dispatch({
      changes: { from: pos, insert },
      // If the user's cursor was sitting at the insertion point, keep it after the new words.
      ...(cursorFollows ? { selection: { anchor: pos + insert.length } } : {}),
    });
    s.hasText = true;
  }

  /** After stopping: remove the callout if nothing was transcribed. */
  private finish(s: Session): void {
    this.sessions.delete(s);
    if (!s.hasText) this.removeIfEmpty(s);
    this.updateStatus();
  }

  private removeIfEmpty(s: Session, force = false): void {
    this.sessions.delete(s);
    // A lecture callout holds the audio recording, so keep it even without text.
    if (s.audioPath && !force) return;
    if (!this.isAlive(s)) return;
    const end = s.pos + s.suffixLen;
    const doc = s.cm.state.doc;
    if (end <= doc.length && doc.sliceString(s.start, end) === s.inserted) {
      s.cm.dispatch({ changes: { from: s.start, to: end, insert: "" } });
    }
  }

  private findMarkdownView(): MarkdownView | null {
    const leaf = this.app.workspace.getMostRecentLeaf();
    return leaf?.view instanceof MarkdownView ? leaf.view : null;
  }

  private updateStatus(): void {
    if (!this.statusEl || !this.iconEl || !this.labelEl) return;
    const recording = !!this.recorder;
    this.statusEl.toggleClass("is-recording", recording);
    setIcon(this.iconEl, "mic");
    const cur = this.current;
    let label = recording
      ? cur?.mode === "lecture"
        ? `Lecture ${formatClock(Date.now() - cur.startedAt)}`
        : "Listening"
      : "";
    let pending = 0;
    for (const s of this.sessions) pending += s.pending;
    if (this.setupProgress) label += (label ? " · " : "") + this.setupProgress;
    else if (pending > 0) label += (label ? " · " : "") + `transcribing ${pending}`;
    this.labelEl.setText(label);
    this.statusEl.setAttr("aria-label", recording ? "Stop listening" : "Start listening (Note Transcription)");
    this.statusEl.setAttr("data-tooltip-position", "top");
  }
}

const RO_HINT = "Bună ziua. Aceasta este o notiță dictată în limba română, cu diacritice corecte: ă, â, î, ș, ț.";

function formatClock(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${h}:${pad(m)}:${pad(sec)}`;
}
