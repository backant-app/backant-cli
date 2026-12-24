/** Source of the exported `src/lib/polly.ts` (Amazon Polly speech for `ctx.services.ai.speech`). */
export const POLLY_LIB_SOURCE = `import crypto from "node:crypto";

/** SynthesizeSpeech accepts at most 3000 billed characters per request. */
const MAX_REQUEST_CHARS = 3000;
const ENGINES = new Set(["standard", "neural", "long-form", "generative"]);
const DEFAULT_VOICES: Record<string, { standard: string; other: string }> = {
  tr: { standard: "Filiz", other: "Burcu" },
  en: { standard: "Joanna", other: "Joanna" },
};

/** AWS Signature Version 4 headers for a JSON POST without a query string. */
function signJsonPost(host: string, path: string, body: string, region: string, accessKeyId: string, secretAccessKey: string): Record<string, string> {
  const sha256 = (data: string) => crypto.createHash("sha256").update(data, "utf8").digest("hex");
  const hmac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data, "utf8").digest();
  const amzDate = new Date().toISOString().replace(/[-:]|\\.\\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const scope = \`\${day}/\${region}/polly/aws4_request\`;
  const signedHeaders = "content-type;host;x-amz-date";
  const canonicalRequest = ["POST", path, "", "content-type:application/json", \`host:\${host}\`, \`x-amz-date:\${amzDate}\`, "", signedHeaders, sha256(body)].join("\\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\\n");
  const signingKey = hmac(hmac(hmac(hmac(\`AWS4\${secretAccessKey}\`, day), region), "polly"), "aws4_request");
  const signature = hmac(signingKey, stringToSign).toString("hex");
  return {
    "Content-Type": "application/json",
    "X-Amz-Date": amzDate,
    Authorization: \`AWS4-HMAC-SHA256 Credential=\${accessKeyId}/\${scope}, SignedHeaders=\${signedHeaders}, Signature=\${signature}\`,
  };
}

/** Polly PCM tops out at 16 kHz; resample it to the 24 kHz the speech pipeline uses (Hann-windowed sinc). */
function resample16kTo24k(pcm: Buffer): Buffer {
  const inputSamples = Math.floor(pcm.byteLength / 2);
  const outputSamples = Math.floor((inputSamples * 3) / 2);
  const out = Buffer.alloc(outputSamples * 2);
  const radius = 16;
  const phases = [0, 1, 2].map((phase) => {
    const taps: number[] = [];
    for (let k = -radius + 1; k <= radius; k++) {
      const x = k - phase / 3;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      taps.push(sinc * 0.5 * (1 + Math.cos((Math.PI * x) / (radius + 1))));
    }
    const sum = taps.reduce((a, b) => a + b, 0);
    return taps.map((t) => t / sum);
  });
  for (let n = 0; n < outputSamples; n++) {
    const base = Math.floor((n * 2) / 3);
    const taps = phases[(n * 2) % 3];
    let acc = 0;
    for (let t = 0; t < taps.length; t++) {
      const idx = base + t - radius + 1;
      if (idx >= 0 && idx < inputSamples) acc += pcm.readInt16LE(idx * 2) * taps[t];
    }
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(acc))), n * 2);
  }
  return out;
}

function splitText(text: string): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_REQUEST_CHARS) {
    const window = rest.slice(0, MAX_REQUEST_CHARS);
    const sentenceEnds = [...window.matchAll(/[.!?…]+\\s+/g)].map((m) => m.index! + m[0].length);
    const end = sentenceEnds.pop() || window.lastIndexOf(" ") + 1 || MAX_REQUEST_CHARS;
    chunks.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function resolveVoice(engine: string, voice: string | undefined, language: string | undefined, isForeignVoice: boolean): string {
  if (voice?.trim() && !isForeignVoice) return voice.trim();
  const defaults = DEFAULT_VOICES[(language || "").trim().toLowerCase().split(/[-_]/)[0]];
  if (defaults && engine !== "long-form") return engine === "standard" ? defaults.standard : defaults.other;
  throw new Error('Amazon Polly needs a Polly voice (e.g. voice: "Burcu"), or language: "tr" | "en" for a default one');
}

/** Synthesizes text with Amazon Polly and returns 24 kHz mono PCM16. */
export async function synthesizePolly(input: {
  engine: string;
  text: string;
  voice?: string;
  /** True when \`voice\` names another provider's voice, as happens in a fallback chain. */
  isForeignVoice: boolean;
  language?: string;
  speed?: number;
  signal?: AbortSignal;
}): Promise<Buffer> {
  const engine = input.engine.toLowerCase();
  if (!ENGINES.has(engine)) throw new Error(\`Unknown Amazon Polly engine "\${input.engine}"\`);
  const accessKeyId = process.env.POLLY_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.POLLY_SECRET_ACCESS_KEY?.trim();
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("Missing Amazon Polly credentials (expected POLLY_ACCESS_KEY_ID and POLLY_SECRET_ACCESS_KEY)");
  }
  const region = process.env.POLLY_REGION?.trim().toLowerCase() || "eu-central-1";
  const voice = resolveVoice(engine, input.voice, input.language, input.isForeignVoice);
  const rate = Math.round((input.speed ?? 1) * 100);
  if (!(rate >= 20 && rate <= 200)) throw new Error("Amazon Polly supports speed between 0.2 and 2");

  const host = \`polly.\${region}.amazonaws.com\${region.startsWith("cn-") ? ".cn" : ""}\`;
  const parts: Buffer[] = [];
  for (const chunk of splitText(input.text)) {
    const escaped = chunk.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const body = JSON.stringify({
      Engine: engine,
      VoiceId: voice,
      ...(rate === 100
        ? { Text: chunk, TextType: "text" }
        : { Text: \`<speak><prosody rate="\${rate}%">\${escaped}</prosody></speak>\`, TextType: "ssml" }),
      OutputFormat: "pcm",
      SampleRate: "16000",
    });
    const res = await fetch(\`https://\${host}/v1/speech\`, {
      method: "POST",
      headers: signJsonPost(host, "/v1/speech", body, region, accessKeyId, secretAccessKey),
      body,
      signal: input.signal,
    });
    if (!res.ok) throw new Error(\`Amazon Polly error (\${res.status}): \${(await res.text()).slice(0, 500)}\`);
    if (parts.length > 0) parts.push(Buffer.alloc(Math.round(0.08 * 24000) * 2));
    parts.push(resample16kTo24k(Buffer.from(await res.arrayBuffer())));
  }
  return Buffer.concat(parts);
}
`;
