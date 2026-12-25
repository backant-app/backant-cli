/** Source of the exported `src/lib/google-tts.ts` (Google Cloud Text-to-Speech for `ctx.services.ai.speech`). */
export const GOOGLE_TTS_LIB_SOURCE = `/** Google counts the request limit in UTF-8 bytes, not characters. */
const MAX_REQUEST_BYTES = 5000;
const VOICE_TYPES: Record<string, { label: string; defaultVoice: string }> = {
  "chirp3-hd": { label: "Chirp3-HD", defaultVoice: "Kore" },
  wavenet: { label: "Wavenet", defaultVoice: "A" },
  standard: { label: "Standard", defaultVoice: "A" },
  neural2: { label: "Neural2", defaultVoice: "A" },
  studio: { label: "Studio", defaultVoice: "O" },
};
const CHIRP_VOICES = new Set(["zephyr", "puck", "charon", "kore", "fenrir", "leda", "orus", "aoede", "callirrhoe", "autonoe", "enceladus", "iapetus", "umbriel", "algieba", "despina", "erinome", "algenib", "rasalgethi", "laomedeia", "achernar", "alnilam", "schedar", "gacrux", "pulcherrima", "achird", "zubenelgenubi", "vindemiatrix", "sadachbia", "sadaltager", "sulafat"]);

function toRegionalLanguageCode(language?: string): string | undefined {
  try {
    const locale = new Intl.Locale((language || "").trim().replace(/_/g, "-"));
    const region = locale.region || locale.maximize().region;
    return region ? \`\${locale.language}-\${region}\` : undefined;
  } catch {
    return undefined;
  }
}

/** Builds the full voice name Google expects, e.g. \`Kore\` + \`tr-TR\` -> \`tr-TR-Chirp3-HD-Kore\`. */
function resolveVoice(engine: string, rawVoice?: string, language?: string): { languageCode: string; name: string } {
  const type = VOICE_TYPES[engine];
  if (!type) throw new Error(\`Unknown Google Cloud TTS model "google-tts/\${engine}"\`);
  const voice = (rawVoice || "").trim();
  const full = /^([a-z]{2,3}-[a-z0-9]{2,3})-(.+)-([a-z0-9]+)$/i.exec(voice);
  if (full) {
    if (full[2].toLowerCase() !== type.label.toLowerCase()) {
      throw new Error(\`Voice "\${voice}" cannot be used with google-tts/\${engine}\`);
    }
    return { languageCode: full[1], name: voice };
  }
  const languageCode = toRegionalLanguageCode(language);
  if (!languageCode) {
    throw new Error(\`Google Cloud TTS needs a full voice name (e.g. "tr-TR-\${type.label}-\${type.defaultVoice}") or a language (e.g. "tr-TR")\`);
  }
  const fits = engine === "chirp3-hd" ? CHIRP_VOICES.has(voice.toLowerCase()) : /^[a-z]$/i.test(voice);
  const shortName = fits ? voice : type.defaultVoice;
  return {
    languageCode,
    name: \`\${languageCode}-\${type.label}-\${shortName.charAt(0).toUpperCase()}\${shortName.slice(1).toLowerCase()}\`,
  };
}

function splitText(text: string): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (Buffer.byteLength(rest, "utf8") > MAX_REQUEST_BYTES) {
    let fitting = Math.min(rest.length, MAX_REQUEST_BYTES);
    while (Buffer.byteLength(rest.slice(0, fitting), "utf8") > MAX_REQUEST_BYTES) {
      fitting = Math.min(fitting - 1, Math.floor((fitting * MAX_REQUEST_BYTES) / Buffer.byteLength(rest.slice(0, fitting), "utf8")));
    }
    const window = rest.slice(0, fitting);
    const sentenceEnds = [...window.matchAll(/[.!?…]+\\s+/g)].map((m) => m.index! + m[0].length);
    const end = sentenceEnds.pop() || window.lastIndexOf(" ") + 1 || fitting;
    chunks.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** LINEAR16 responses are WAV files; returns only the samples. */
function readWavSamples(wav: Buffer): Buffer {
  if (wav.toString("ascii", 0, 4) !== "RIFF") return wav;
  let offset = 12;
  while (offset + 8 <= wav.byteLength) {
    const size = wav.readUInt32LE(offset + 4);
    if (wav.toString("ascii", offset, offset + 4) === "data") return wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  return wav.subarray(44);
}

/** Synthesizes text with Google Cloud Text-to-Speech and returns 24 kHz mono PCM16. */
export async function synthesizeGoogleTts(input: {
  engine: string;
  text: string;
  voice?: string;
  language?: string;
  speed?: number;
  signal?: AbortSignal;
}): Promise<Buffer> {
  const apiKey = process.env.GOOGLE_TTS_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing Google Cloud TTS API key (expected GOOGLE_TTS_API_KEY)");
  const baseURL = (process.env.GOOGLE_TTS_BASE_URL?.trim() || "https://texttospeech.googleapis.com/v1").replace(/\\/+$/, "");
  const voice = resolveVoice(input.engine.toLowerCase(), input.voice, input.language);

  const parts: Buffer[] = [];
  for (const chunk of splitText(input.text)) {
    const res = await fetch(\`\${baseURL}/text:synthesize\`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        input: { text: chunk },
        voice,
        audioConfig: {
          audioEncoding: "LINEAR16",
          sampleRateHertz: 24000,
          ...(input.speed !== undefined ? { speakingRate: input.speed } : {}),
        },
      }),
      signal: input.signal,
    });
    if (!res.ok) throw new Error(\`Google Cloud TTS error (\${res.status}): \${(await res.text()).slice(0, 500)}\`);
    const { audioContent } = (await res.json()) as { audioContent?: string };
    if (!audioContent) throw new Error("Google Cloud TTS returned no audio");
    if (parts.length > 0) parts.push(Buffer.alloc(Math.round(0.08 * 24000) * 2));
    parts.push(readWavSamples(Buffer.from(audioContent, "base64")));
  }
  return Buffer.concat(parts);
}
`;
