/**
 * Embedded standalone TypeScript source for `src/lib/media-contract.ts` in
 * `backant export` output. Kept in sync with
 * `be-studio-backend/src/services/binary-producing/media/media-contract.ts`.
 */

export const MEDIA_CONTRACT_TS_SOURCE = `/**
 * Zero-dependency shared Media Service contract, validation matrix, and
 * safe FFmpeg/FFprobe argv builders.
 */

export const MEDIA_FORMATS = ["opus", "mp3", "wav", "aac", "ogg", "flac"] as const;
export type MediaFormat = (typeof MEDIA_FORMATS)[number];

export type MediaCodec =
  | "libopus"
  | "libmp3lame"
  | "pcm_s16le"
  | "aac"
  | "libvorbis"
  | "flac";

export interface FormatSpec {
  readonly defaultCodec: MediaCodec;
  readonly allowedCodecs: readonly MediaCodec[];
  readonly mimeType: string;
  readonly extension: string;
  readonly lossless: boolean;
}

export const CONTAINER_CODEC_MATRIX: Readonly<Record<MediaFormat, FormatSpec>> = Object.freeze({
  opus: {
    defaultCodec: "libopus",
    allowedCodecs: ["libopus"],
    mimeType: "audio/opus",
    extension: "opus",
    lossless: false,
  },
  ogg: {
    defaultCodec: "libopus",
    allowedCodecs: ["libopus", "libvorbis"],
    mimeType: "audio/ogg",
    extension: "ogg",
    lossless: false,
  },
  mp3: {
    defaultCodec: "libmp3lame",
    allowedCodecs: ["libmp3lame"],
    mimeType: "audio/mpeg",
    extension: "mp3",
    lossless: false,
  },
  wav: {
    defaultCodec: "pcm_s16le",
    allowedCodecs: ["pcm_s16le"],
    mimeType: "audio/wav",
    extension: "wav",
    lossless: true,
  },
  aac: {
    defaultCodec: "aac",
    allowedCodecs: ["aac"],
    mimeType: "audio/aac",
    extension: "aac",
    lossless: false,
  },
  flac: {
    defaultCodec: "flac",
    allowedCodecs: ["flac"],
    mimeType: "audio/flac",
    extension: "flac",
    lossless: true,
  },
});

export const ALLOWED_BITRATE_REGEX = /^(32|48|64|96|128|160|192|256|320)k$/;
export const ALLOWED_SAMPLE_RATES = new Set([8000, 16000, 22050, 24000, 44100, 48000]);
export const ALLOWED_CHANNELS = new Set([1, 2]);

export type MediaErrorCode =
  | "MEDIA_INVALID_INPUT"
  | "MEDIA_ASSET_NOT_FOUND"
  | "MEDIA_FORBIDDEN"
  | "MEDIA_UNSUPPORTED_FORMAT"
  | "MEDIA_LIMIT_EXCEEDED"
  | "MEDIA_NOT_CONFIGURED"
  | "MEDIA_BUSY"
  | "MEDIA_TIMEOUT"
  | "MEDIA_ABORTED"
  | "MEDIA_PROCESSING_FAILED";

export class MediaServiceError extends Error {
  readonly code: MediaErrorCode;
  readonly statusCode: number;

  constructor(code: MediaErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = "MediaServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface MediaOutputOptions {
  format: MediaFormat;
  codec?: MediaCodec;
  bitrate?: string;
  sampleRate?: number;
  channels?: 1 | 2;
  visibility?: "private" | "public" | "restricted";
  filename?: string;
}

export interface ValidatedMediaOutput {
  format: MediaFormat;
  codec: MediaCodec;
  bitrate?: string;
  sampleRate?: number;
  channels?: 1 | 2;
  extension: string;
  mimeType: string;
  lossless: boolean;
}

export function resolveOutputMimeType(format: MediaFormat, codec?: MediaCodec): string {
  const spec = CONTAINER_CODEC_MATRIX[format];
  if (!spec) {
    throw new MediaServiceError("MEDIA_UNSUPPORTED_FORMAT", \`Unsupported media format: \${format}\`, 400);
  }
  if (format === "ogg") {
    const resolvedCodec = codec || spec.defaultCodec;
    return resolvedCodec === "libopus" ? "audio/ogg; codecs=opus" : "audio/ogg; codecs=vorbis";
  }
  return spec.mimeType;
}

export function validateMediaOutputSpec(
  output: MediaOutputOptions,
  options: { requireSampleRate?: boolean; requireChannels?: boolean } = {}
): ValidatedMediaOutput {
  if (!output || typeof output !== "object") {
    throw new MediaServiceError("MEDIA_INVALID_INPUT", "output specification is required", 400);
  }
  const format = (typeof output.format === "string" ? output.format.trim().toLowerCase() : "") as MediaFormat;
  const spec = CONTAINER_CODEC_MATRIX[format];
  if (!spec) {
    throw new MediaServiceError(
      "MEDIA_UNSUPPORTED_FORMAT",
      \`Unsupported output format "\${output.format}". Allowed: \${MEDIA_FORMATS.join(", ")}\`,
      400
    );
  }

  let codec: MediaCodec = spec.defaultCodec;
  if (output.codec !== undefined) {
    if (typeof output.codec !== "string" || !spec.allowedCodecs.includes(output.codec as MediaCodec)) {
      throw new MediaServiceError(
        "MEDIA_INVALID_INPUT",
        \`Codec "\${output.codec}" is not compatible with container "\${format}". Allowed: \${spec.allowedCodecs.join(", ")}\`,
        400
      );
    }
    codec = output.codec;
  }

  let bitrate: string | undefined;
  if (output.bitrate !== undefined) {
    if (spec.lossless) {
      throw new MediaServiceError(
        "MEDIA_INVALID_INPUT",
        \`Bitrate is not applicable to lossless format "\${format}"\`,
        400
      );
    }
    if (typeof output.bitrate !== "string" || !ALLOWED_BITRATE_REGEX.test(output.bitrate)) {
      throw new MediaServiceError(
        "MEDIA_INVALID_INPUT",
        \`Invalid bitrate "\${output.bitrate}". Allowed: 32k, 48k, 64k, 96k, 128k, 160k, 192k, 256k, 320k\`,
        400
      );
    }
    bitrate = output.bitrate;
  }

  let sampleRate = options.requireSampleRate ? 48000 : undefined;
  if (output.sampleRate !== undefined) {
    if (!ALLOWED_SAMPLE_RATES.has(output.sampleRate)) {
      throw new MediaServiceError(
        "MEDIA_INVALID_INPUT",
        \`Invalid sampleRate "\${output.sampleRate}". Allowed: \${Array.from(ALLOWED_SAMPLE_RATES).join(", ")}\`,
        400
      );
    }
    sampleRate = output.sampleRate;
  }

  let channels: 1 | 2 | undefined = options.requireChannels ? 2 : undefined;
  if (output.channels !== undefined) {
    if (!ALLOWED_CHANNELS.has(output.channels)) {
      throw new MediaServiceError(
        "MEDIA_INVALID_INPUT",
        \`Invalid channels "\${output.channels}". Allowed: 1 or 2\`,
        400
      );
    }
    channels = output.channels;
  }

  return {
    format,
    codec,
    bitrate,
    sampleRate,
    channels,
    extension: spec.extension,
    mimeType: resolveOutputMimeType(format, codec),
    lossless: spec.lossless,
  };
}

function appendOutputEncodingArgs(argv: string[], validated: ValidatedMediaOutput): void {
  argv.push("-vn", "-c:a", validated.codec);
  if (validated.bitrate && !validated.lossless) {
    argv.push("-b:a", validated.bitrate);
  }
  if (validated.sampleRate !== undefined) {
    argv.push("-ar", String(validated.sampleRate));
  }
  if (validated.channels !== undefined) {
    argv.push("-ac", String(validated.channels));
  }
  if (validated.format === "opus") {
    argv.push("-f", "opus");
  } else if (validated.format === "ogg") {
    argv.push("-f", "ogg");
  } else if (validated.format === "aac") {
    argv.push("-f", "adts");
  } else {
    argv.push("-f", validated.format);
  }
}

export function buildTranscodeArgv(
  inputPath: string,
  outputPath: string,
  outputSpec: MediaOutputOptions
): { argv: string[]; validated: ValidatedMediaOutput } {
  const validated = validateMediaOutputSpec(outputSpec);
  const argv = ["-hide_banner", "-loglevel", "error", "-y", "-i", inputPath];
  appendOutputEncodingArgs(argv, validated);
  argv.push(outputPath);
  return { argv, validated };
}

export function buildConcatArgv(
  inputPaths: string[],
  outputPath: string,
  outputSpec: MediaOutputOptions
): { argv: string[]; validated: ValidatedMediaOutput } {
  if (!Array.isArray(inputPaths) || inputPaths.length === 0) {
    throw new MediaServiceError("MEDIA_INVALID_INPUT", "inputs must be a non-empty array", 400);
  }
  const validated = validateMediaOutputSpec(outputSpec, {
    requireSampleRate: true,
    requireChannels: true,
  });
  const targetSampleFmt = validated.lossless ? "s16" : "fltp";
  const targetLayout = validated.channels === 1 ? "mono" : "stereo";

  const argv = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const p of inputPaths) {
    argv.push("-i", p);
  }

  const filterChains: string[] = [];
  const concatInputs: string[] = [];
  for (let i = 0; i < inputPaths.length; i++) {
    filterChains.push(
      \`[\${i}:a]aresample=async=1:first_pts=0,aformat=sample_fmts=\${targetSampleFmt}:sample_rates=\${validated.sampleRate}:channel_layouts=\${targetLayout}[a\${i}]\`
    );
    concatInputs.push(\`[a\${i}]\`);
  }
  const filterComplex = \`\${filterChains.join(";")};\${concatInputs.join("")}concat=n=\${inputPaths.length}:v=0:a=1[outa]\`;

  argv.push("-filter_complex", filterComplex, "-map", "[outa]");
  appendOutputEncodingArgs(argv, validated);
  argv.push(outputPath);
  return { argv, validated };
}

export function buildProbeArgv(inputPath: string): string[] {
  return ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", inputPath];
}

function parseFrameRate(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !raw.includes("/")) return undefined;
  const [numStr, denStr] = raw.split("/");
  const num = Number(numStr);
  const den = Number(denStr);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return undefined;
  return Math.round((num / den) * 1000) / 1000;
}

export interface MediaProbeResult {
  durationSec: number;
  container: string;
  sizeBytes: number;
  bitrate?: number;
  audio?: {
    codec: string;
    sampleRate: number;
    channels: number;
    bitrate?: number;
  };
  video?: {
    codec: string;
    width: number;
    height: number;
    fps?: number;
  };
}

export function parseFfprobeOutput(rawJson: string | unknown, fallbackSizeBytes?: number): MediaProbeResult {
  let parsed: any;
  try {
    parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  } catch {
    throw new MediaServiceError("MEDIA_PROCESSING_FAILED", "Failed to parse ffprobe metadata JSON", 500);
  }
  const format = parsed?.format || {};
  const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
  const audioStream = streams.find((s: any) => s?.codec_type === "audio");
  const videoStream = streams.find((s: any) => s?.codec_type === "video");

  const durationSec = Number(format.duration ?? audioStream?.duration ?? videoStream?.duration ?? 0);
  const sizeBytes = Number(format.size ?? fallbackSizeBytes ?? 0);
  const bitrate = format.bit_rate ? Number(format.bit_rate) : undefined;

  return {
    durationSec: Number.isFinite(durationSec) ? Math.round(durationSec * 1000) / 1000 : 0,
    container: typeof format.format_name === "string" ? format.format_name : "unknown",
    sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
    ...(bitrate !== undefined && Number.isFinite(bitrate) ? { bitrate } : {}),
    ...(audioStream
      ? {
          audio: {
            codec: String(audioStream.codec_name || "unknown"),
            sampleRate: Number(audioStream.sample_rate || 0),
            channels: Number(audioStream.channels || 0),
            ...(audioStream.bit_rate && Number.isFinite(Number(audioStream.bit_rate))
              ? { bitrate: Number(audioStream.bit_rate) }
              : {}),
          },
        }
      : {}),
    ...(videoStream
      ? {
          video: {
            codec: String(videoStream.codec_name || "unknown"),
            width: Number(videoStream.width || 0),
            height: Number(videoStream.height || 0),
            ...(parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate) !== undefined
              ? { fps: parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate) }
              : {}),
          },
        }
      : {}),
  };
}
`;
