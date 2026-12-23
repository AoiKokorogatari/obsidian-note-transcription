import { App, ButtonComponent, Notice, PluginSettingTab, Setting } from "obsidian";
import type NoteTranscriptionPlugin from "./main";
import { MODELS, ModelId } from "./server";
import { transcribe } from "./transcriber";
import { encodeWav } from "./wav";

export interface NoteTranscriptionSettings {
  /** managed = the plugin downloads and runs Whisper itself; external = use a server you run. */
  serverMode: "managed" | "external";
  whisperModel: ModelId;
  port: number;
  idleMinutes: number;
  customServerPath: string;
  endpoint: string;
  model: string;
  beamSearch: boolean;
  language: string;
  deviceId: string;
  chunkSeconds: number;
  silenceThreshold: number;
  vocabulary: string;
  autoUpdate: boolean;
  calloutType: string;
  calloutTitle: string;
  startCollapsed: boolean;
  browserProcessing: boolean;
  defaultMode: "dictation" | "lecture";
  lectureTitle: string;
  lectureSaveAudio: boolean;
  lectureTimestamps: boolean;
  recordingsFolder: string;
}

export const DEFAULT_SETTINGS: NoteTranscriptionSettings = {
  serverMode: "managed",
  whisperModel: "base",
  port: 8178,
  idleMinutes: 15,
  customServerPath: "",
  endpoint: "http://127.0.0.1:8080/inference",
  model: "",
  beamSearch: true,
  language: "auto",
  deviceId: "",
  chunkSeconds: 20,
  silenceThreshold: 0.005,
  vocabulary: "",
  autoUpdate: true,
  calloutType: "quote",
  calloutTitle: "Transcript {{date}} {{time}}",
  startCollapsed: false,
  browserProcessing: false,
  defaultMode: "dictation",
  lectureTitle: "Lecture {{date}} {{time}}",
  lectureSaveAudio: true,
  lectureTimestamps: true,
  recordingsFolder: "Recordings",
};

const LANGUAGES: Record<string, string> = {
  auto: "Detect automatically (less reliable)",
  ro: "Romanian",
  en: "English",
  fr: "French",
  de: "German",
  it: "Italian",
  es: "Spanish",
  hu: "Hungarian",
  ru: "Russian",
  uk: "Ukrainian",
  pt: "Portuguese",
  nl: "Dutch",
  pl: "Polish",
};

export class NoteTranscriptionSettingTab extends PluginSettingTab {
  plugin: NoteTranscriptionPlugin;
  private refreshTimer: number | null = null;

  constructor(app: App, plugin: NoteTranscriptionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  hide(): void {
    if (this.refreshTimer !== null) window.clearInterval(this.refreshTimer);
    this.refreshTimer = null;
  }

  async display(): Promise<void> {
    const { containerEl } = this;
    const s = this.plugin.settings;
    const server = this.plugin.server;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Microphone button starts")
      .setDesc(
        "Dictation: you speaking close to the computer. Lecture: a speaker across the room, with paragraphs, timestamps and an audio backup. " +
          "Both are also available as separate commands."
      )
      .addDropdown((d) =>
        d
          .addOption("dictation", "Dictation")
          .addOption("lecture", "Lecture")
          .setValue(s.defaultMode)
          .onChange(async (v) => {
            s.defaultMode = v as "dictation" | "lecture";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName("Whisper").setHeading();

    new Setting(containerEl)
      .setName("Run Whisper for me")
      .setDesc(
        "On: The plugin downloads Whisper and the model, starts it when you click the mic and stops it when Obsidian closes. " +
          "Off: use a Whisper server you run yourself."
      )
      .addToggle((t) =>
        t.setValue(s.serverMode === "managed").onChange(async (v) => {
          s.serverMode = v ? "managed" : "external";
          if (!v) server.stop();
          await this.plugin.saveSettings();
          this.display();
        })
      );

    if (s.serverMode === "managed") {
      new Setting(containerEl)
        .setName("Model")
        .setDesc("Downloaded automatically the first time you use it. Switching restarts Whisper.")
        .addDropdown((d) => {
          (Object.keys(MODELS) as ModelId[]).forEach((id) => d.addOption(id, MODELS[id].label));
          d.setValue(s.whisperModel).onChange(async (v) => {
            s.whisperModel = v as ModelId;
            server.stop();
            await this.plugin.saveSettings();
            this.display();
          });
        });

      // Status + actions
      const status = new Setting(containerEl).setName("Status");
      let download: ButtonComponent | null = null;
      const renderStatus = () => {
        const parts = [
          `Whisper program: ${server.serverDescription()}`,
          ...(Object.keys(MODELS) as ModelId[]).map(
            (id) => `${MODELS[id].file}: ${server.isModelInstalled(id) ? "downloaded" : "not downloaded"}`
          ),
          `Running: ${server.isRunning ? "yes" : "no"}`,
        ];
        if (this.plugin.setupProgress) parts.push(this.plugin.setupProgress);
        status.descEl.empty();
        parts.forEach((p) => status.descEl.createDiv({ text: p }));

        const downloaded = !this.plugin.needsSetup();
        download?.setButtonText(downloaded ? "Downloaded" : "Download now").setDisabled(downloaded || server.isInstalling);
        download?.buttonEl.toggleClass("mod-cta", !downloaded);
        download?.buttonEl.toggleClass("note-transcription-downloaded", downloaded);
      };
      status.addButton((b) => {
        download = b.onClick(async () => {
          b.setDisabled(true);
          try {
            await this.plugin.runSetup();
          } catch {
            /* already reported */
          }
          this.display();
        });
      });
      renderStatus();
      status.addExtraButton((b) =>
        b
          .setIcon("folder-open")
          .setTooltip("Show downloaded files")
          .onClick(() => {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { shell } = require("electron");
            require("fs").mkdirSync(server.dataDir, { recursive: true });
            shell.openPath(server.dataDir);
          })
      );
      if (server.isModelInstalled(s.whisperModel === "base" ? "large-v3-turbo" : "base")) {
        const other: ModelId = s.whisperModel === "base" ? "large-v3-turbo" : "base";
        status.addExtraButton((b) =>
          b
            .setIcon("trash")
            .setTooltip(`Delete the unused ${MODELS[other].file} to free disk space`)
            .onClick(() => {
              server.removeModel(other);
              this.display();
            })
        );
      }
      this.hide();
      this.refreshTimer = window.setInterval(renderStatus, 1000);

      new Setting(containerEl)
        .setName("Stop Whisper when idle (minutes)")
        .setDesc("Frees memory when you're not dictating. 0 = keep it running until Obsidian closes.")
        .addText((t) =>
          t.setValue(String(s.idleMinutes)).onChange(async (v) => {
            const n = parseInt(v, 10);
            s.idleMinutes = isNaN(n) || n < 0 ? DEFAULT_SETTINGS.idleMinutes : n;
            await this.plugin.saveSettings();
          })
        );

      new Setting(containerEl).setName("Advanced").setHeading();
      new Setting(containerEl)
        .setName("Port")
        .setDesc("Local port Whisper listens on. Change only if something else uses it.")
        .addText((t) =>
          t.setValue(String(s.port)).onChange(async (v) => {
            const n = parseInt(v, 10);
            s.port = n > 0 && n < 65536 ? n : DEFAULT_SETTINGS.port;
            server.stop();
            await this.plugin.saveSettings();
          })
        );
      new Setting(containerEl)
        .setName("Whisper server program")
        .setDesc("Optional. Full path to a whisper-server you already have; leave empty to download one automatically.")
        .addText((t) =>
          t
            .setPlaceholder("(automatic)")
            .setValue(s.customServerPath)
            .onChange(async (v) => {
              s.customServerPath = v.trim();
              server.stop();
              await this.plugin.saveSettings();
            })
        );
    } else {
      new Setting(containerEl)
        .setName("Whisper server URL")
        .setDesc(
          "whisper.cpp: http://127.0.0.1:8080/inference. OpenAI-compatible servers such as speaches: http://localhost:8000/v1/audio/transcriptions"
        )
        .addText((t) =>
          t
            .setPlaceholder(DEFAULT_SETTINGS.endpoint)
            .setValue(s.endpoint)
            .onChange(async (v) => {
              s.endpoint = v.trim() || DEFAULT_SETTINGS.endpoint;
              await this.plugin.saveSettings();
            })
        );
      new Setting(containerEl)
        .setName("Model name")
        .setDesc("Leave empty for whisper.cpp. For speaches, e.g. Systran/faster-whisper-small.")
        .addText((t) =>
          t
            .setPlaceholder("(server default)")
            .setValue(s.model)
            .onChange(async (v) => {
              s.model = v.trim();
              await this.plugin.saveSettings();
            })
        );
    }

    new Setting(containerEl)
      .setName("Test Whisper")
      .setDesc(s.serverMode === "managed" ? "Starts Whisper (downloading first if needed) and checks it answers." : "Checks the server answers.")
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          b.setDisabled(true).setButtonText("Testing…");
          try {
            if (s.serverMode === "managed") await this.plugin.runSetup();
            const opts = await this.plugin.transcribeOptions();
            await transcribe(encodeWav(new Float32Array(16000), 16000), opts, "");
            new Notice("Note Transcription: Whisper is running and answering. ✔");
          } catch (e) {
            new Notice("Note Transcription: test failed. " + String((e as Error)?.message ?? e), 15000);
          } finally {
            b.setDisabled(false).setButtonText("Test");
          }
        })
      );

    new Setting(containerEl)
      .setName("Language")
      .setDesc("The language being spoken. Choosing it (instead of detecting) is the most important setting for accuracy.")
      .addDropdown((d) => {
        Object.entries(LANGUAGES).forEach(([k, v]) => d.addOption(k, v));
        d.setValue(s.language).onChange(async (v) => {
          s.language = v;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Vocabulary")
      .setDesc(
        "Names, places and terms you use often, separated by commas. Whisper will prefer these spellings. Example: Radu Nedescu, Obsidian, Cluj-Napoca"
      )
      .addTextArea((t) => {
        t.setValue(s.vocabulary).onChange(async (v) => {
          s.vocabulary = v;
          await this.plugin.saveSettings();
        });
        t.inputEl.rows = 3;
      });

    new Setting(containerEl).setName("Recording").setHeading();

    const deviceSetting = new Setting(containerEl).setName("Microphone").setDesc("Which input device to listen to.");
    let devices: MediaDeviceInfo[] = [];
    try {
      devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
    } catch {
      /* ignore */
    }
    deviceSetting.addDropdown((d) => {
      d.addOption("", "System default");
      devices.forEach((dev, i) => {
        if (dev.deviceId && dev.deviceId !== "default") d.addOption(dev.deviceId, dev.label || `Microphone ${i + 1}`);
      });
      d.setValue(s.deviceId).onChange(async (v) => {
        s.deviceId = v;
        await this.plugin.saveSettings();
      });
    });

    new Setting(containerEl)
      .setName("Longest chunk (seconds)")
      .setDesc("Audio is sent when you pause. If you talk without pausing, it is cut at the quietest moment after this many seconds.")
      .addSlider((sl) =>
        sl
          .setLimits(8, 30, 1)
          .setDynamicTooltip()
          .setValue(s.chunkSeconds)
          .onChange(async (v) => {
            s.chunkSeconds = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Speech sensitivity")
      .setDesc("Minimum loudness counted as speech (background noise is measured automatically too). Lower it if soft speech gets dropped, raise it if noise gets transcribed.")
      .addSlider((sl) =>
        sl
          .setLimits(0.001, 0.03, 0.001)
          .setDynamicTooltip()
          .setValue(s.silenceThreshold)
          .onChange(async (v) => {
            s.silenceThreshold = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Browser noise suppression")
      .setDesc("Off (recommended): Whisper gets the raw microphone sound, which it understands best. Turn on only in a very noisy room or if you hear echo from speakers.")
      .addToggle((t) =>
        t.setValue(s.browserProcessing).onChange(async (v) => {
          s.browserProcessing = v;
          await this.plugin.saveSettings();
        })
      );

    if (s.serverMode === "managed") {
      new Setting(containerEl)
        .setName("Careful decoding (beam search)")
        .setDesc("Whisper considers several candidate transcriptions and keeps the best. More accurate, somewhat slower. Restarts Whisper when changed.")
        .addToggle((t) =>
          t.setValue(s.beamSearch).onChange(async (v) => {
            s.beamSearch = v;
            server.stop();
            await this.plugin.saveSettings();
          })
        );
    }

    new Setting(containerEl).setName("Lectures").setHeading();

    new Setting(containerEl)
      .setName("Save the lecture audio")
      .setDesc("Keeps a compressed recording (about 15 MB per hour) in your vault and embeds it in the transcript, so you can re-listen to any part.")
      .addToggle((t) =>
        t.setValue(s.lectureSaveAudio).onChange(async (v) => {
          s.lectureSaveAudio = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Recordings folder")
      .setDesc("Vault folder for lecture audio.")
      .addText((t) =>
        t
          .setPlaceholder("Recordings")
          .setValue(s.recordingsFolder)
          .onChange(async (v) => {
            s.recordingsFolder = v.trim() || "Recordings";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Timestamps")
      .setDesc("Start each paragraph with the time into the lecture (e.g. 0:12:34), matching the audio recording.")
      .addToggle((t) =>
        t.setValue(s.lectureTimestamps).onChange(async (v) => {
          s.lectureTimestamps = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Lecture callout title")
      .setDesc("{{date}} and {{time}} are replaced with when the lecture started.")
      .addText((t) =>
        t
          .setPlaceholder(DEFAULT_SETTINGS.lectureTitle)
          .setValue(s.lectureTitle)
          .onChange(async (v) => {
            s.lectureTitle = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName("Callout").setHeading();

    new Setting(containerEl)
      .setName("Callout type")
      .setDesc("quote, note, info, abstract, example… (any Obsidian callout type)")
      .addText((t) =>
        t
          .setPlaceholder("quote")
          .setValue(s.calloutType)
          .onChange(async (v) => {
            s.calloutType = v.trim() || "quote";
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Callout title")
      .setDesc("{{date}} and {{time}} are replaced with when you started listening.")
      .addText((t) =>
        t
          .setPlaceholder(DEFAULT_SETTINGS.calloutTitle)
          .setValue(s.calloutTitle)
          .onChange(async (v) => {
            s.calloutTitle = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Start collapsed")
      .setDesc("Off: the callout is open and can be folded (+). On: it starts folded (-).")
      .addToggle((t) =>
        t.setValue(s.startCollapsed).onChange(async (v) => {
          s.startCollapsed = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl).setName("Updates").setHeading();

    new Setting(containerEl)
      .setName("Update automatically")
      .setDesc(`Installed: ${this.plugin.manifest.version}. New versions are downloaded from GitHub when Obsidian starts and every 6 hours.`)
      .addToggle((t) =>
        t.setValue(s.autoUpdate).onChange(async (v) => {
          s.autoUpdate = v;
          await this.plugin.saveSettings();
        })
      )
      .addButton((b) =>
        b.setButtonText("Check now").onClick(async () => {
          b.setDisabled(true);
          try {
            new Notice("Note Transcription: " + (await this.plugin.checkForUpdate()), 8000);
          } catch (e) {
            new Notice("Note Transcription: update failed. " + String((e as Error)?.message ?? e), 10000);
          } finally {
            b.setDisabled(false);
          }
        })
      );
  }
}
