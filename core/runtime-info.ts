/** Recorded at service startup. The port comes from the bound loopback socket. */
export type RuntimeInfo = {
  kind: "source" | "installed";
  version: string;
  root: string;
  startedAt: string;
  port: number;
  commit: string | null;
  branch: string | null;
  buildCommit: string | null;
  buildDirty: boolean | null;
};
