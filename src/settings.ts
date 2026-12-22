import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type NoteTranscriptionPlugin from "./main";

export interface NoteTranscriptionSettings {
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

  constructor(app: App, plugin: NoteTranscriptionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  async display(): Promise<void> {
    const { containerEl } = this;
    const s = this.plugin.settings;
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
      .setDesc("Turn on in a very noisy room, or if the microphone picks up your speakers.")
      .addToggle((t) =>
        t.setValue(s.browserProcessing).onChange(async (v) => {
          s.browserProcessing = v;
          await this.plugin.saveSettings();
        })
      );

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
