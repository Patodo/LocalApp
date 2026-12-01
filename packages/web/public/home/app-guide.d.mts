import type { AppGuide } from "@localapp/sdk-agent/platform-runtime";
import type { driver } from "driver.js/headless";

export function visibleGuideRows(guides: AppGuide[], expanded: ReadonlySet<string>): (
  { depth: number; key: string } & ({ folder: string; open: boolean } | { guide: AppGuide })
)[];

export interface GuideActive {
  guide: AppGuide;
  index: number;
  status: "home-required" | "waiting" | "missing" | "ready" | "failed";
  element?: Element;
}
export interface GuideView {
  guides: AppGuide[];
  active?: GuideActive;
}
export interface GuideController {
  register(guide: unknown): { success: true };
  unregister(id: unknown): { success: true };
  start(id: string, index?: number): Promise<void>;
  goHome(): void;
  move(index: number): void;
  retry(): void | Promise<void>;
  stop(): void;
  clear(): void;
}
export function createGuideController(options: {
  homePath: string;
  root: () => HTMLElement | null;
  loadDriver: () => Promise<typeof driver>;
  change: (view: GuideView) => void;
}): GuideController;
export interface GuideGeometry {
  path: string;
  hole?: { left: number; top: number; right: number; bottom: number };
  x: number; y: number; width: number; available: number;
}
export function watchGuideGeometry(area: HTMLElement, element: Element | undefined, card: HTMLElement | undefined, render: (geometry: GuideGeometry | undefined) => void): () => void;
