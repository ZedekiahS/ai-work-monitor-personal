/**
 * Recognize the common top-level frontmatter name without interpreting YAML.
 * Undefined means absent; null means a malformed header or unsupported name.
 */
export function skillManifestName(text: string): string | null | undefined {
  text = text.replace(/^\uFEFF/, "");
  if (!/^---[ \t]*\r?\n/.test(text)) return undefined;
  const header = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(text);
  if (!header) return null;
  const keys = [...header[1].matchAll(/^(?:name|"name"|'name')[ \t]*:[ \t]*([^\r\n]*)/gm)];
  if (keys.length === 0) return undefined;
  if (keys.length !== 1) return null;
  const scalar = /^(["']?)([A-Za-z0-9][A-Za-z0-9._-]{0,127})\1(?:[ \t]+#.*)?[ \t]*$/.exec(keys[0][1]);
  return scalar?.[2] ?? null;
}
