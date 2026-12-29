export type SpaceActivity = { provider: "codex" | "claude-code"; sessions: number; lastActive: string };
export type SpaceProject = { folder: string; name: string; activity: SpaceActivity[] };
export type SpaceDirectory = { projects: SpaceProject[]; warning?: string };
export const spaceKinds = {
  cache: "构建缓存", report: "测试报告", log: "运行日志", capture: "测试截图",
  package: "安装包与归档", database: "数据库", dependencies: "项目依赖", other: "其他文件",
};
export type SpaceKind = keyof typeof spaceKinds;
export const spaceReasons = {
  duplicate: "与保留件的 SHA-256 一致。核对保留路径，确认无需从当前路径重跑验收。",
  reference: "校验副本时使用的保留件，或归档的发行版本。",
  cache: "Git 已忽略的构建缓存，超过 7 天未更新，通常可以重新生成。",
  report: "测试工具的输出，可能包含失败记录。确认不再需要复查。",
  capture: "测试目录中的图片，确认无需保留截图证据。",
  log: "工作目录中的日志，确认没有待排查的问题。",
  package: "发布或验收目录中的包，确认已有副本且无需回退。",
  recent: "近期仍有更新，确认没有构建或测试正在使用。",
  database: "可能包含真实会话、业务数据或备份。",
  dependencies: "依赖项可能仍在使用。",
  unverified: "未确认被 Git 忽略，保护版本库文件和未提交的工作。",
  other: "源码、配置和无法可靠识别的文件默认保留。",
  linked: "多个文件名指向同一文件，已按文件标识去重。",
  limit: "超过预览明细上限，暂不列为候选。",
};
export type SpaceReason = keyof typeof spaceReasons;
export type SpaceItem = {
  path: string;
  bytes: number;
  modified: number;
  kind: SpaceKind;
  reason: SpaceReason;
  origin: string;
  batch?: string;
  keep?: string;
  writer?: SpaceActivity["provider"];
};
export type SpaceProtected = { kind: SpaceKind; reason: SpaceReason; bytes: number; count: number; examples: SpaceItem[]; written?: SpaceItem[]; modified?: number };
export type SpaceAnomaly = {
  path: string; origin: string; bytes: number; count: number; modified: number; examples: SpaceItem[];
  children?: { path: string; count: number; bytes: number }[];
};
export type SpaceResult = SpaceProject & {
  bytes: number;
  files: number;
  items: SpaceItem[];
  anomalies?: SpaceAnomaly[];
  protected: SpaceProtected[];
  skipped: { links: number; projects: number; private: number; errors: number; duplicates: number };
  warnings: string[];
  checkedWrites: boolean;
  error?: string;
};
export type SpaceScan = {
  id: string;
  state: "running" | "done" | "cancelled" | "failed";
  completed: number;
  total: number;
  current?: string;
  files: number;
  started: number;
  finished?: number;
  error?: string;
  results: SpaceResult[];
};
export const spaceProjectLimit = 160;
export const spaceMoveLimit = 50000;
export type SpaceBatch = {
  id: string; created: number; count: number; bytes: number;
  moved: number; restored: number; conflicts: number;
  state: "quarantined" | "partial" | "restored" | "deleted";
  deleted?: number; deletedBytes?: number; canPurge?: boolean;
  projects: string[]; errors: string[]; samples: string[]; locations: string[];
};
export type SpaceHistoryEntry = SpaceBatch | { id: string; state: "unavailable"; error: string };
export type SpaceSelection = { project: number; files: number[] };
export type SpaceQuarantineRequest = { scanId: string; selection: SpaceSelection[]; confirm: true };
export type SpaceRestoreRequest = { id: string; confirm: true };
export type SpacePurgePreview = {
  id: string; token: string; expires: number; challenge: string;
  count: number; bytes: number; samples: string[];
};
export type SpacePurgeRequest = { id: string; token: string; phrase: string; confirm: true };
export type SpaceImageBatch = {
  project: string; folder: string; name: string; path: string; keep: string;
  count: number; bytes: number; extra: number; skipped: number;
  inbox: number; archive: number; samples: string[];
  quarantineId?: string;
  deleted?: boolean;
};
export type SpaceImageScan = {
  id: string; started: number; finished?: number;
  state: "running" | "done" | "cancelled" | "failed";
  current?: string; completed: number; total: number;
  batches: SpaceImageBatch[]; warnings: string[]; error?: string;
};
export type SpaceImageRequest = { imageScanId: string; batch: number; confirm: true };
