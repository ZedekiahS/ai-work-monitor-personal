import { execFileSync } from "node:child_process";
import path from "node:path";

// Windows ships the .NET Framework compiler and the desktop accessibility assemblies.
if (process.platform === "win32") {
  const framework = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319");
  execFileSync(path.join(framework, "csc.exe"), [
    "/nologo", "/codepage:65001", "/target:exe", "/optimize+", "/out:" + path.resolve("dist/collector/claude-meter.exe"),
    ...["UIAutomationClient", "UIAutomationTypes", "WindowsBase"].map(name => "/reference:" + path.join(framework, "WPF", name + ".dll")),
    path.resolve("collector/ClaudeMeter.cs"),
  ], { windowsHide: true, stdio: "inherit" });
}
