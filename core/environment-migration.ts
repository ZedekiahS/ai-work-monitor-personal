export type MigrationScope = "project" | "user";
export type MigrationKind = "instruction" | "skill";

export interface MigrationEntry {
  kind: MigrationKind;
  scope: MigrationScope;
  root: string;
  name: string;
  files: { path: string; data: string }[];
}

export interface MigrationItem extends Omit<MigrationEntry, "files"> {
  id: string;
  agents: string[];
  fileCount: number;
  bytes: number;
}

export interface MigrationMcp {
  id: string;
  client: string;
  scope: MigrationScope;
  name: string;
  transport: "stdio" | "http" | "sse" | "unknown";
  requiresAuth: boolean;
  checkPaths: boolean;
}

export interface MigrationBundle {
  format: "ai-work-environment";
  version: 1;
  items: MigrationEntry[];
  mcp: MigrationMcp[];
  sha256: string;
}

export const migrationLimits = {
  bytes: 16 * 1024 * 1024, files: 512, items: 256, requestBytes: 24 * 1024 * 1024,
};

export function migrationId(entry: Pick<MigrationEntry, "kind" | "scope" | "root" | "name">) {
  return JSON.stringify([entry.kind, entry.scope, entry.root, entry.name]);
}
