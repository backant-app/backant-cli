import fs from "fs";
import path from "path";

export interface JobDefinition {
  id: string; // Klasör ismi (jobs/<id>/)
  code: string; // job.ts dosyasının içeriği
  filePath: string; // Relative path (jobs/<id>/job.ts)
}

/**
 * Scan jobs directory and return all job definitions
 */
export function scanJobs(projectRoot: string): JobDefinition[] {
  const jobsDir = path.join(projectRoot, "jobs");
  const jobs: JobDefinition[] = [];

  if (!fs.existsSync(jobsDir)) {
    return jobs;
  }

  const jobDirs = fs.readdirSync(jobsDir, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  for (const jobDir of jobDirs) {
    const jobFilePath = path.join(jobsDir, jobDir, "job.ts");
    const relativePath = path.relative(projectRoot, jobFilePath).replace(/\\/g, "/");

    if (!fs.existsSync(jobFilePath)) {
      console.warn(`⚠ jobs/${jobDir}/\n  → job.ts not found, skipping`);
      continue;
    }

    try {
      const code = fs.readFileSync(jobFilePath, "utf-8");
      jobs.push({
        id: jobDir,
        code,
        filePath: relativePath,
      });
    } catch (error: any) {
      console.warn(`⚠ jobs/${jobDir}/job.ts\n  → Failed to read file: ${error.message}`);
    }
  }

  return jobs;
}

