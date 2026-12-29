export type WidgetPreferences = {
  visible: boolean;
  pinned: boolean;
  collapsed: boolean;
  scale: number;
  quotaKey: string;
};
export type PetPreferences = {
  visible: boolean;
  pinned: boolean;
  /** Small things to do while there is no work. */
  lively: boolean;
  /** Strolls along the ground while there is no work, */
  walk: boolean;
  /** and on to the screens beside it, on foot or through the air. */
  cross: boolean;
  /** Stays exactly where it was put, neither falling nor walking. */
  fixed: boolean;
  /** How often they speak. */
  talk: "off" | "some" | "often";
  opacity: number;
  codex: boolean;
  claude: boolean;
  codexScale: number;
  claudeScale: number;
  /** A skin id from /api/pet/skins; empty means the built-in drawing. */
  codexSkin: string;
  claudeSkin: string;
  /** Not a choice: where each pet stays at the moment. */
  levels?: Record<"codex" | "claude", PetLevel>;
};
/** Where the speech bubble stands: under its pet or over it, and the tail's distance from the left. */
export type PetTalkPlace = { below: boolean; tail: number };
/** Which third of its screen a pet stays in: standing on the taskbar, or up in the air. */
export type PetLevel = "ground" | "middle" | "high";
/** Where the other pet is, and whether one of them came over by itself. */
export type PetMeeting = { side: "left" | "right"; visit: boolean };
/** Which way a pet is walking or flying, or that it is falling to the ground. */
export type PetMotion = "left" | "right" | "fall";
export type PetCommandValue = string | boolean | number | { id: string; label: string }[] | { id: string; gap: number };
export type LoginItemState = { enabled: boolean; silent?: boolean; note?: string };
export type AppStorageSummary = { items: { label: string; bytes: number; note?: string }[]; cacheBytes: number };
export type DesktopUpdate = {
  phase: "idle" | "downloading" | "verifying" | "installing" | "failed";
  version?: string;
  received?: number;
  total?: number;
  error?: string;
};
export type AppPreferences = {
  closeAction: "tray" | "quit" | "ask";
  startPage: "home" | "overview" | "last";
  rememberWindow: boolean;
  restorePet: boolean;
  restoreWidget: boolean;
  zoom: number;
  toolOrder: string[];
  hiddenTools: string[];
  presentation: boolean;
};
declare global {
  interface Window {
    aiwmDesktop?: {
      pickDirectory?(): Promise<string | null>;
      loginItem?(enabled?: boolean, silent?: boolean): Promise<LoginItemState | null>;
      preferences?(patch?: Partial<AppPreferences>): Promise<AppPreferences>;
      onPreferencesChange?(callback: (prefs: AppPreferences) => void): () => void;
      storage?(action: "summary" | "open" | "clearCache"): Promise<AppStorageSummary>;
      update?(action: "status" | "start" | "cancel", version?: string): Promise<DesktopUpdate>;
      onLoginItemChange?(callback: () => void): () => void;
      widget(
        action: string,
        value?: string | boolean | number,
      ): Promise<WidgetPreferences>;
      /** Missing in desktop builds older than the pets. */
      pet?(action: string, value?: PetCommandValue): Promise<PetPreferences>;
      onPetState?(callback: (state: PetPreferences) => void): () => void;
      onPetTalk?(callback: (place: PetTalkPlace) => void): () => void;
      /** Null once the pet stands again. */
      onPetMotion?(callback: (motion: PetMotion | null) => void): () => void;
      /** The two pets have just come next to each other. */
      onPetGreet?(callback: (meeting: PetMeeting) => void): () => void;
      onWidgetError(callback: (message: string) => void): () => void;
    };
  }
}
export const desktopBridge = () =>
  typeof window === "undefined" ? undefined : window.aiwmDesktop;
