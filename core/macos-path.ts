import fs from "node:fs";

// Finder and TMPDIR can use /var or /tmp for paths whose physical prefix is
// /private. Never resolve a component of the user-selected path below the alias.
export function resolveMacSystemAlias(file: string, host: NodeJS.Platform = process.platform): string {
  if (host !== "darwin") return file;
  const alias = /^\/(var|tmp)(?=\/|$)/.exec(file)?.[0];
  if (!alias) return file;
  try {
    const target = fs.readlinkSync(alias);
    if (target === "private" + alias || target === "/private" + alias) return "/private" + file;
  } catch (error) {
    if (!["EINVAL", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  return file;
}
