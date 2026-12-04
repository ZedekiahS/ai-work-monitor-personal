import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

type DesktopPackage = { PackageFamilyName: string; InstallLocation: string; Version: string };
const codexFamily = "OpenAI.Codex_2p2nqsd0c76g0";

// The WindowsApps parent normally denies directory listing even though this
// user's registered package and its executable are accessible by exact path.
async function registeredPackages(env: NodeJS.ProcessEnv): Promise<DesktopPackage[]> {
  if (!env.SystemRoot) return [];
  const powershell = path.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$packages = @(Appx\\Get-AppxPackage -Name OpenAI.Codex -PackageTypeFilter Main -ErrorAction Stop | " +
      "Select-Object PackageFamilyName,InstallLocation,@{Name='Version';Expression={$_.Version.ToString()}})",
    "ConvertTo-Json -Compress -InputObject $packages",
  ].join("\n");
  const stdout = await new Promise<string>(resolve => {
    const child = execFile(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8", timeout: 5000, maxBuffer: 128 * 1024, windowsHide: true,
    }, (error, output) => resolve(error ? "" : output));
    child.stdin?.end();
  });
  if (!stdout) return [];
  try {
    const rows: unknown = JSON.parse(stdout);
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

function fileExists(file: string) {
  try { return statSync(file).isFile(); }
  catch { return false; }
}

function desktopBinary(packages: DesktopPackage[]) {
  const candidates = packages.filter(pkg => pkg?.PackageFamilyName === codexFamily &&
    typeof pkg.InstallLocation === "string" && path.isAbsolute(pkg.InstallLocation) &&
    /^\d+\.\d+\.\d+\.\d+$/.test(pkg.Version));
  candidates.sort((a, b) => b.Version.localeCompare(a.Version, "en", { numeric: true }) ||
    a.InstallLocation.localeCompare(b.InstallLocation, "en"));
  for (const pkg of candidates) {
    // app/Codex.exe is the graphical launcher, not the CLI speaking app-server.
    const cli = path.join(pkg.InstallLocation, "app", "resources", "codex.exe");
    if (fileExists(cli)) return cli;
  }
}

function macCodexBinary(env: NodeJS.ProcessEnv) {
  const paths: string[] = [];
  let guiSibling: string | undefined;
  for (const dir of (env.PATH || "").split(path.delimiter).filter(dir => path.isAbsolute(dir))) {
    // Case-insensitive volumes can match the graphical "Codex" launcher.
    if (/[\\/](?:Codex|ChatGPT)\.app[\\/]Contents[\\/]MacOS[\\/]?$/i.test(dir)) {
      guiSibling ??= path.join(dir, "..", "Resources", "codex");
    } else {
      paths.push(path.join(dir, "codex"));
    }
  }
  if (guiSibling) paths.push(guiSibling);
  // Finder can launch Monitor without a shell CLI on PATH. The app bundle's
  // Resources/codex speaks app-server; Contents/MacOS is the GUI launcher.
  for (const folder of [path.join(env.HOME || os.homedir(), "Applications"), "/Applications"]) {
    for (const bundle of ["ChatGPT.app", "Codex.app"])
      paths.push(path.join(folder, bundle, "Contents", "Resources", "codex"));
  }
  for (const file of paths) {
    if (!fileExists(file)) continue;
    try { accessSync(file, constants.X_OK); return file; }
    catch { /* A non-executable file cannot serve the CLI. */ }
  }
  return guiSibling || "codex";
}

export async function resolveCliCommand(
  platform: "codex" | "claude-code" = "codex",
  { host = process.platform, env = process.env, packages = registeredPackages }: {
    host?: NodeJS.Platform; env?: NodeJS.ProcessEnv; packages?: (env: NodeJS.ProcessEnv) => Promise<DesktopPackage[]>;
  } = {},
): Promise<[string, ...string[]]> {
  const name = platform === "codex" ? "codex" : "claude";
  const configured = platform === "codex" ? env.CODEX_CLI_PATH : env.CLAUDE_CLI_PATH;
  if (host !== "win32") {
    if (!configured && host === "darwin" && platform === "codex") return [macCodexBinary(env)];
    return [configured || name];
  }
  if (configured && (!/\.(cmd|ps1)$/i.test(configured) || !fileExists(configured))) return [configured];
  const directories = configured ? [path.dirname(configured)] : (env.PATH || "").split(";");
  let guiSibling: string | undefined;
  for (const entry of directories.filter(Boolean)) {
    const dir = path.resolve(entry.replace(/^"|"$/g, ""));
    const exe = path.join(dir, name + ".exe");
    // Some desktop versions also ship an app/Codex.exe with the same basename.
    const isDesktopGui = platform === "codex" && path.basename(dir).toLowerCase() === "app" &&
      /^OpenAI\.Codex_[^/\\]+__2p2nqsd0c76g0$/i.test(path.basename(path.dirname(dir)));
    if (!configured && fileExists(exe)) {
      if (!isDesktopGui) return [exe];
      guiSibling ??= path.join(dir, "resources", "codex.exe");
    }
    const npmEntry = platform === "codex" ? ["@openai", "codex", "bin", "codex.js"] :
      ["@anthropic-ai", "claude-code", "cli.js"];
    const script = path.join(dir, "node_modules", ...npmEntry);
    if (fileExists(script)) return [process.execPath, script];
  }
  if (configured) return [configured];
  const bundled = platform === "codex" ? desktopBinary(await packages(env)) : undefined;
  return [bundled || guiSibling || name + ".exe"];
}
