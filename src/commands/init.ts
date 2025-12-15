import { Command } from "commander";
import fs from "fs";
import path from "path";

export const initCommand = new Command("init")
  .argument("<name>", "project name")
  .action((name: string) => {
    const target = path.resolve(process.cwd(), name);

    if (fs.existsSync(target)) {
      console.error("Folder already exists");
      process.exit(1);
    }

    fs.mkdirSync(target, { recursive: true });

    fs.writeFileSync(
      path.join(target, "bestudio.config.json"),
      JSON.stringify(
        {
          name,
          version: "0.1.0",
          schemaVersion: 1,
        },
        null,
        2
      )
    );

    // Create default route scaffold
    const helloRouteDir = path.join(target, "routes", "hello");
    fs.mkdirSync(helloRouteDir, { recursive: true });

    // Create route.json
    fs.writeFileSync(
      path.join(helloRouteDir, "route.json"),
      JSON.stringify(
        {
          method: "GET",
          path: "/hello",
          action: "./action.ts",
          canvas: {
            position: { x: 100, y: 100 },
          },
          actionCanvas: {
            position: { x: 400, y: 100 },
          },
        },
        null,
        2
      )
    );

    // Create action.ts
    fs.writeFileSync(
      path.join(helloRouteDir, "action.ts"),
      `export default async function (req, res) {
  res.json({ hello: "world" });
}
`
    );

    // Create optional directories
    const optionalDirs = ["jobs", "services", "assets", "models"];
    for (const dir of optionalDirs) {
      const dirPath = path.join(target, dir);
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
    }

    console.log(`✔ BE Studio project initialized`);
    console.log(`✔ Default route created: GET /hello`);
  });
