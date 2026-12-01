import type { RuntimeInfo } from "../../core/runtime-info";

export type WidgetPreferences = {
  visible: boolean;
  pinned: boolean;
  collapsed: boolean;
  scale: number;
  quotaKey: string;
};
declare global {
  interface Window {
    aiwmDesktop?: RuntimeControls & {
      pickDirectory?(): Promise<string | null>;
      widget(
        action: string,
        value?: string | boolean | number,
      ): Promise<WidgetPreferences>;
      onWidgetError(callback: (message: string) => void): () => void;
    };
  }
}
export const desktopBridge = () =>
  typeof window === "undefined" ? undefined : window.aiwmDesktop;

export type RuntimeRow = Omit<RuntimeInfo, "startedAt" | "port"> & {
  id: string;
  startedAt: string | null;
  port: number | null;
  state: "starting" | "running" | "stopping" | "stopped" | "failed";
  error?: string;
};

export type RuntimeControls = {
  runtimeList(): Promise<RuntimeRow[]>;
  runtimeStart(): Promise<void>;
  runtimeOpen(id: string): Promise<void>;
  runtimeRestart(id: string): Promise<void>;
  runtimeStop(id: string): Promise<void>;
};
