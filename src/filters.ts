/** Clean-up of Whisper's well-known invented phrases (mostly learned from YouTube subtitles). */

const strip = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Sentences containing any of these are removed wherever they appear. */
const SPAM = [
  "nu uitati sa dati like",
  "sa lasati un comentariu",
  "sa distribuiti acest material",
  "abonati va",
  "va multumesc pentru vizionare",
  "multumesc pentru vizionare",
  "subtitrare realizata",
  "subtitrarea realizata",
  "traducerea si adaptarea",
  "thanks for watching",
  "thank you for watching",
  "please subscribe",
  "like and subscribe",
  "subtitles by",
  "amara org",
];

/** These are removed only when they are the whole chunk and the audio was quiet. */
const QUIET_ONLY = ["thank you", "you", "bye", "multumesc", "multumim", "va multumesc", "pa"];

export function cleanTranscript(text: string, quiet: boolean): string {
  // Non-speech markers: [BLANK_AUDIO], [Muzică], ♪ …
  let t = text.replace(/\[[^\]]*\]/g, " ").replace(/[♪♫]/g, " ");
  // A chunk that is only a parenthetical like "(muzică)" or "(râsete)".
  if (/^\s*\([^)]*\)\s*$/.test(t)) return "";

  const sentences = t.match(/[^.!?…]+[.!?…]*/g) ?? [t];
  t = sentences.filter((s) => !SPAM.some((p) => strip(s).includes(p))).join("");

  t = t.replace(/\s+/g, " ").trim();
  if (quiet && QUIET_ONLY.includes(strip(t))) return "";
  return t;
}
