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
};
/** Where the speech bubble stands: under its pet or over it, and the tail's distance from the left. */
export type PetTalkPlace = { below: boolean; tail: number };
export type PetCommandValue = string | boolean | number | { id: string; label: string }[] | { id: string; gap: number };
declare global {
  interface Window {
    aiwmDesktop?: {
      pickDirectory?(): Promise<string | null>;
      widget(
        action: string,
        value?: string | boolean | number,
      ): Promise<WidgetPreferences>;
      /** Missing in desktop builds older than the pets. */
      pet?(action: string, value?: PetCommandValue): Promise<PetPreferences>;
      onPetState?(callback: (state: PetPreferences) => void): () => void;
      onPetTalk?(callback: (place: PetTalkPlace) => void): () => void;
      /** The user has just put the two pets next to each other. */
      onPetGreet?(callback: () => void): () => void;
      onWidgetError(callback: (message: string) => void): () => void;
    };
  }
}
export const desktopBridge = () =>
  typeof window === "undefined" ? undefined : window.aiwmDesktop;
