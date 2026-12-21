export interface ExportDiagnostic {
  code: string;
  path: string;
  message: string;
}

export interface ProjectCapabilities {
  usesJobs: boolean;
  usesAssets: boolean;
  usesPdf: boolean;
  usesPdfParser: boolean;
  usesArchive: boolean;
  usesXml: boolean;
  usesOffice: boolean;
  usesMedia: boolean;
  usesStt: boolean;
  usesLlm: boolean;
  usesAi: boolean;
  usesStreams: boolean;
  usesEmail: boolean;
  usesTts: boolean;
  usesImage: boolean;
  usesImageTransform: boolean;
  usesCsv: boolean;
  usesJson: boolean;
  usesAlignment: boolean;
  usesVideo: boolean;
  usesDynamicService: boolean;
  usesFlowExpressions: boolean;
  usesHumanApprovals: boolean;
  usesApplicationAuth: boolean;
  usesLiveQuery: boolean;
  secretKeys: string[];
  flowNodeTypes: string[];
}

export interface ProjectAnalysis {
  projectName: string;
  packageName: string;
  schemaVersion: number;
  counts: {
    models: number;
    routes: number;
    actions: number;
    flows: number;
    jobs: number;
  };
  capabilities: ProjectCapabilities;
  blockers: ExportDiagnostic[];
  warnings: ExportDiagnostic[];
}

export interface ExportArchitecture {
  runtime: "express-typescript";
  database: "mongodb-zod";
  queue: "bullmq-redis" | "none";
  storage: "s3-r2" | "none";
  pdf: "gotenberg" | "none";
  stt: "whisper-http" | "none";
  video: "chromium-ffmpeg-worker" | "none";
  auth: "standalone-jwt-rbac-mfa-org" | "none";
  liveQuery: "sse-broadcaster" | "none";
  services: string[];
  structure: "modular";
}

export interface GeneratedFile {
  /** POSIX relative path inside the target output directory */
  path: string;
  content: string;
}

export type CheckStatus = "passed" | "failed" | "skipped";

export interface VerificationCheck {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface VerificationReport {
  verified: boolean;
  repairAttempted: boolean;
  repairApplied: boolean;
  backantDependencies: number;
  buildErrors: number;
  checks: VerificationCheck[];
}

export interface ExportResult {
  success: boolean;
  outDir: string;
  analysis: ProjectAnalysis;
  architecture: ExportArchitecture;
  generatedFiles: string[];
  verification: VerificationReport;
}
