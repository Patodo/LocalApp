"use client";

import { useEffect, useRef, useState, type DragEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ArrowUpRight, BellRing, ChevronRight, Layers2, Clock, Globe, Heading, Image as ImageIcon, Type, Maximize, Minus, Pencil, Plus, RotateCw, Search, Settings, Star, Store, Terminal, Trash2, Upload } from "lucide-react";
import { AppIcon } from "@/components/app-icon";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { LocalDevelopmentDialog } from "@/components/local-development-guide";
import { CreateApplicationDialog } from "@/components/development/create-application-dialog";
import { InboxPreview } from "@/components/shell/inbox-preview";
import { SystemNoticeCard } from "./system-notice-card";
import { SystemHome, type SystemHomeSection } from "./system-home";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import "./home-canvas.css";

const components = {
  inbox: { label: "收件箱", icon: BellRing },
  "system-notices": { label: "系统通知", icon: BellRing },
  welcome: { label: "工作台标题", icon: Heading },
  launch: { label: "开发引导", icon: Plus },
  "my-apps": { label: "我的应用", icon: Globe },
  "home-recent": { label: "最近访问列表", icon: Clock },
  "home-favorites": { label: "收藏应用列表", icon: Star },
  "home-footer": { label: "首页底栏", icon: Terminal },
  image: { label: "无边框图片", icon: ImageIcon },
  text: { label: "纯文本标题", icon: Type },
  title: { label: "首页标题", icon: Heading },
  recent: { label: "最近访问", icon: Clock, href: "/my/recent" },
  favorites: { label: "我的收藏", icon: Star, href: "/my/favorites" },
  create: { label: "创建应用", icon: Plus },
  market: { label: "应用市场", icon: Store, href: "/market" },
  develop: { label: "本地开发", icon: Terminal },
  manage: { label: "管理应用", icon: Settings, href: "/my/apps" },
} as const;
type Kind = keyof typeof components | "app";
type Point = { x: number; y: number };
type Tile = Point & { id: string; kind: Kind; title?: string; owner?: string; name?: string; remote?: boolean; width?: number; height?: number; rotation?: number; imageUrl?: string };
type Camera = Point & { scale: number };
type Hit = { pagePath: string; pageName?: string };
type MarketApp = { userId: string; name: string; description?: string };
type TileTemplate = Omit<Tile, "id" | "x" | "y">;
type Gesture = {
  pointer: number; start: Point; origin: Point; scale: number; moved: boolean;
  tile?: Tile; group?: Tile[]; marqueeStart?: Point; action?: "move" | "resize" | "rotate"; center?: Point;
};

const backgrounds = [
  { id: "canvas", label: "画布", tile: 20 },
  { id: "white", label: "纯白", tile: 0 },
  { id: "paper", label: "暖白", tile: 0 },
  { id: "sand", label: "浅沙", tile: 0 },
  { id: "mist", label: "雾蓝", tile: 0 },
  { id: "slate", label: "深灰", tile: 0 },
  { id: "grid", label: "细格纸", tile: 28 },
  { id: "weave", label: "交织", tile: 48 },
  { id: "diagonal", label: "斜纹", tile: 24 },
  { id: "magical", label: "魔法少女", tile: 256 },
  { id: "ribbon-cat", label: "蝴蝶结小猫", tile: 256 },
  { id: "robot-cat", label: "机器猫", tile: 256 },
  { id: "manga", label: "漫画拟声", tile: 256 },
] as const;
type Background = typeof backgrounds[number]["id"] | "custom";
type CustomBackground = { width: number; revision: string };
type Layout = { tiles: Tile[]; background: Background; customBackground?: CustomBackground };
const backgroundRoute = "/api/me/home-canvas/background";
const backgroundImage = (pattern: CustomBackground) => `url("${backgroundRoute}?v=${encodeURIComponent(pattern.revision)}")`;
type StoredLayout = (Layout & { system?: boolean }) | Tile[];

const systemSections = {
  welcome: { block: "welcome", rect: [0, 0, 1120, 72] },
  "system-notices": { block: "system-notices", rect: [0, 96, 464, 320] },
  launch: { block: "launch", rect: [488, 96, 632, 320] },
  "my-apps": { block: "my-apps", rect: [0, 440, 1120, 232] },
  "home-recent": { block: "recent", rect: [0, 696, 548, 292] },
  "home-favorites": { block: "favorites", rect: [572, 696, 548, 292] },
  inbox: { block: "inbox", rect: [0, 1012, 548, 252] },
  "home-footer": { block: "home-footer", rect: [0, 1288, 1120, 48] },
} satisfies Record<string, { block: SystemHomeSection | "system-notices" | "inbox"; rect: [number, number, number, number] }>;
type SystemKind = keyof typeof systemSections;
function isSystemKind(kind: Kind): kind is SystemKind {
  return Object.hasOwn(systemSections, kind);
}

function defaultLayout(): Layout {
  return {
    background: "white",
    tiles: (Object.keys(systemSections) as SystemKind[]).map(kind => {
      const [x, y, width, height] = systemSections[kind].rect;
      return { kind, id: `system-${kind}`, x, y, width, height };
    }),
  };
}

function readLayout(value: StoredLayout | null): Layout {
  if (Array.isArray(value)) return { tiles: value, background: "canvas" };
  if (!value) return defaultLayout();
  if (value.system) return { ...defaultLayout(), customBackground: value.customBackground };
  return { tiles: value.tiles, background: value.background, customBackground: value.customBackground };
}

const LIMIT = 200;
const bounds = (value: number) => Math.max(-100000, Math.min(100000, Math.round(value)));
const appHref = (owner: string, app: string) => `/${encodeURIComponent(owner)}/${encodeURIComponent(app)}/`;
const titleOf = (tile: Tile) => tile.title || (tile.kind === "app" ? tile.name : components[tile.kind].label);
const isCollection = (kind: Kind) => kind === "recent" || kind === "favorites";
const safePath = (path: string) => /^\/(?!\/)[^\\\\]*$/.test(path) ? path : undefined;

const sizeOf = (tile: Tile) => ({
  width: tile.width ?? (isSystemKind(tile.kind) ? systemSections[tile.kind].rect[2] : isCollection(tile.kind) ? 260 : tile.kind === "title" ? 330 : tile.kind === "image" ? 240 : tile.kind === "text" ? 280 : 180),
  height: tile.height ?? (isSystemKind(tile.kind) ? systemSections[tile.kind].rect[3] : isCollection(tile.kind) ? 218 : tile.kind === "image" ? 150 : 54),
});
function imageSource(value?: string) {
  if (!value || value.length > 2048) return undefined;
  if (safePath(value) === value) return value;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Invalid URLs are not rendered. */ }
}

const clampSize = (value: number) => Math.round(Math.max(48, Math.min(1600, value)));
const normalizeAngle = (angle: number) => ((Math.round(angle) + 180) % 360 + 360) % 360 - 180;
const radians = (degrees: number) => degrees * Math.PI / 180;
const angleAt = (point: Point, center: Point) => Math.atan2(point.y - center.y, point.x - center.x);

type Rectangle = Point & { width: number; height: number; rotation?: number };

function tileBox(tile: Rectangle) {
  const { width, height } = tile;
  const angle = radians(tile.rotation ?? 0);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return {
    center: { x: tile.x + width / 2, y: tile.y + height / 2 },
    horizontal: { x: cos, y: sin }, vertical: { x: -sin, y: cos },
    halfWidth: width / 2, halfHeight: height / 2,
  };
}

function tilesOverlap(first: Tile, second: Tile | Rectangle) {
  const a = tileBox({ ...first, ...sizeOf(first) });
  const b = tileBox("kind" in second ? { ...second, ...sizeOf(second) } : second);
  const delta = { x: b.center.x - a.center.x, y: b.center.y - a.center.y };
  const dot = (u: Point, v: Point) => u.x * v.x + u.y * v.y;
  const radius = (box: ReturnType<typeof tileBox>, axis: Point) =>
    box.halfWidth * Math.abs(dot(box.horizontal, axis)) + box.halfHeight * Math.abs(dot(box.vertical, axis));
  // Touching edges alone do not change which card covers the other.
  return [a.horizontal, a.vertical, b.horizontal, b.vertical].every(axis =>
    Math.abs(dot(delta, axis)) < radius(a, axis) + radius(b, axis) - 1e-7);
}

function selectionBox(start: Point, end: Point): Rectangle {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) };
}

function gestureTiles(gesture: Gesture, point: Point): Tile[] {
  return gesture.group?.map(tile => changeTile({ ...gesture, tile }, point)) ?? [changeTile(gesture, point)];
}

function adjacentOverlappingLayer(tiles: Tile[], index: number, direction: 1 | -1) {
  const tile = tiles[index];
  if (!tile) return -1;
  for (let candidate = index + direction; candidate >= 0 && candidate < tiles.length; candidate += direction) {
    if (tilesOverlap(tile, tiles[candidate])) return candidate;
  }
  return -1;
}

function changeTile(gesture: Gesture, point: Point): Tile {
  const tile = gesture.tile!;
  const dx = (point.x - gesture.start.x) / gesture.scale;
  const dy = (point.y - gesture.start.y) / gesture.scale;
  if (gesture.action === "rotate" && gesture.center) {
    const delta = (angleAt(point, gesture.center) - angleAt(gesture.start, gesture.center)) * 180 / Math.PI;
    return { ...tile, rotation: normalizeAngle((tile.rotation ?? 0) + delta) };
  }
  if (gesture.action === "resize") {
    const size = sizeOf(tile);
    const angle = radians(tile.rotation ?? 0);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const width = clampSize(size.width + dx * cos + dy * sin);
    const height = clampSize(size.height - dx * sin + dy * cos);
    const dw = (width - size.width) / 2, dh = (height - size.height) / 2;
    return { ...tile, width, height, x: bounds(tile.x + dw * cos - dh * sin - dw), y: bounds(tile.y + dw * sin + dh * cos - dh) };
  }
  return { ...tile, x: bounds(tile.x + dx), y: bounds(tile.y + dy) };
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.error || "请求失败");
  return result.data;
}

function readCamera(key: string): Camera | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y) &&
        Number.isFinite(value.scale) && value.scale >= 0.06 && value.scale <= 2.5) return value;
  } catch { /* Browser storage can be unavailable. */ }
}

export type CanvasApp = { owner: string; name: string; remote?: boolean; title?: string };

export function HomeCanvas({ user, switcher = false, switcherOpen = true, currentApp, addCurrentAppOnOpen = false }: {
  user: { id: string; name: string; displayName?: string | null };
  switcher?: boolean;
  switcherOpen?: boolean;
  currentApp?: CanvasApp;
  addCurrentAppOnOpen?: boolean;
}) {
  const router = useRouter();
  const area = useRef<HTMLDivElement>(null);
  const autoPlaced = useRef(false);
  const gesture = useRef<Gesture | null>(null);
  const paletteItem = useRef<TileTemplate | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const saveRevision = useRef(0);
  const savedRevision = useRef(0);
  const refreshNumber = useRef(0);
  const refreshAfterGesture = useRef(false);
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [resetOpen, setResetOpen] = useState(false);
  const [background, setBackground] = useState<Background>("canvas");
  const [customBackground, setCustomBackground] = useState<CustomBackground>();
  const [ready, setReady] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState("");
  const [camera, setCamera] = useState<Camera>({ x: 36, y: 32, scale: 1 });
  const [selected, select] = useState<string[]>([]);
  const [marquee, setMarquee] = useState<Rectangle>();
  const dragImage = useRef<HTMLCanvasElement>(null);
  const [palettePoint, setPalettePoint] = useState<Point>();
  const [draft, setDraft] = useState<Tile[]>([]);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<Point & { tileId?: string }>();
  const [showCreate, setShowCreate] = useState(false);
  const [showDevelop, setShowDevelop] = useState(false);
  const [recent, setRecent] = useState<Hit[]>();
  const [favorites, setFavorites] = useState<Hit[]>();
  const latestLayout = useRef({ tiles, background, customBackground });
  latestLayout.current = { tiles, background, customBackground };
  const cameraKey = `localapp:home-camera:${user.id}:${switcher ? "switcher" : "home"}`;
  const layoutSignal = `localapp:home-layout-changed:${user.id}`;
  const title = `${user.displayName || user.name}的首页`;

  useEffect(() => {
    const abort = new AbortController();
    setError("");
    request<StoredLayout | null>("/api/me/home-canvas", { signal: abort.signal })
      .then(saved => {
        if (abort.signal.aborted) return;
        const { tiles: items, background, customBackground } = readLayout(saved);
        setTiles(items);
        setBackground(background);
        setCustomBackground(customBackground);
        const remembered = readCamera(cameraKey);
        if (remembered) setCamera(remembered);
        else if (switcher || (area.current && area.current.clientWidth < 850)) fit(items);
        setReady(true);
      }).catch(() => { if (!abort.signal.aborted) setError("首页布局加载失败。"); });
    request<Hit[]>("/api/me/recent?limit=50", { signal: abort.signal }).then(setRecent).catch(() => {});
    request<Hit[]>("/api/me/favorites?limit=100", { signal: abort.signal }).then(setFavorites).catch(() => {});
    return () => abort.abort();
  }, [cameraKey, loadAttempt, switcher]);

  useEffect(() => {
    if (!ready) return;
    try { localStorage.setItem(cameraKey, JSON.stringify(camera)); } catch { /* Browser storage can be unavailable. */ }
  }, [camera, cameraKey, ready]);

  async function refreshLayout() {
    if (gesture.current?.tile) {
      refreshAfterGesture.current = true;
      return;
    }
    const sequence = ++refreshNumber.current;
    const revision = saveRevision.current;
    await saveQueue.current;
    if (revision !== saveRevision.current || revision !== savedRevision.current || sequence !== refreshNumber.current) return;
    try {
      const saved = await request<StoredLayout | null>("/api/me/home-canvas");
      if (revision !== saveRevision.current || sequence !== refreshNumber.current || saved === null) return;
      if (gesture.current?.tile) {
        refreshAfterGesture.current = true;
        return;
      }
      const layout = readLayout(saved);
      setTiles(layout.tiles);
      setBackground(layout.background);
      setCustomBackground(layout.customBackground);
      select(ids => ids.filter(id => layout.tiles.some(tile => tile.id === id)));
    } catch { /* A transient refresh failure must keep the current layout. */ }
  }

  useEffect(() => {
    if (!ready) return;
    const storage = (event: StorageEvent) => {
      if (event.key === layoutSignal) void refreshLayout();
    };
    const visible = () => {
      if (document.visibilityState === "visible") void refreshLayout();
    };
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", visible);
    return () => {
      refreshNumber.current++;
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [layoutSignal, ready]);

  function save(items: Tile[], nextBackground = background, nextCustomBackground = customBackground) {
    const revision = ++saveRevision.current;
    setTiles(items);
    setBackground(nextBackground);
    setCustomBackground(nextCustomBackground);
    setError("");
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        await request("/api/me/home-canvas", {
          method: "PUT", headers: { "Content-Type": "application/json", "X-LocalApp-Home-User": user.id }, body: JSON.stringify({ tiles: items, background: nextBackground, customBackground: nextCustomBackground }),
        });
        savedRevision.current = revision;
        setError("");
        try { localStorage.setItem(layoutSignal, `${Date.now()}-${Math.random()}`); } catch { /* Visibility refresh remains available. */ }
      } catch { setError("首页布局保存失败。"); }
    });
  }

  function zoom(factor: number, point: Point) {
    setCamera(previous => {
      const scale = Math.max(0.2, Math.min(2.5, previous.scale * factor));
      const ratio = scale / previous.scale;
      return { scale, x: point.x - (point.x - previous.x) * ratio, y: point.y - (point.y - previous.y) * ratio };
    });
  }

  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (!(event.target instanceof Element) || event.target.closest("[data-canvas-toolbar]")) return;
      if (!event.ctrlKey) {
        const list = event.target.closest("[data-tile]")?.querySelector<HTMLElement>("[data-canvas-scroll]");
        if (list && list.scrollHeight > list.clientHeight && !list.closest("[inert]")) {
          if (!list.contains(event.target)) {
            event.preventDefault();
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientHeight : 1;
            list.scrollTop += event.deltaY * unit;
          }
          return;
        }
      }
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const delta = Math.max(-240, Math.min(240, event.deltaY * unit));
      zoom(Math.exp(-delta * 0.0015), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  function fit(items = tiles) {
    const frame = area.current;
    if (!frame || !items.length) { setCamera({ x: 36, y: 32, scale: 1 }); return; }
    const boxes = items.map(tile => {
      const { width, height } = sizeOf(tile);
      const angle = radians(tile.rotation ?? 0);
      const halfWidth = (Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle))) / 2;
      const halfHeight = (Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle))) / 2;
      return { left: tile.x + width / 2 - halfWidth, right: tile.x + width / 2 + halfWidth,
        top: tile.y + height / 2 - halfHeight, bottom: tile.y + height / 2 + halfHeight };
    });
    const left = Math.min(...boxes.map(box => box.left));
    const top = Math.min(...boxes.map(box => box.top));
    const right = Math.max(...boxes.map(box => box.right));
    const bottom = Math.max(...boxes.map(box => box.bottom));
    const scale = Math.max(0.06, Math.min(1, (frame.clientWidth - 64) / (right - left), (frame.clientHeight - 76) / (bottom - top)));
    setCamera({ scale, x: (frame.clientWidth - (right - left) * scale) / 2 - left * scale, y: (frame.clientHeight - 36 - (bottom - top) * scale) / 2 - top * scale });
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target) || (event.button !== 0 && event.button !== 1) || target.closest("[data-canvas-toolbar]")) return;
    const card = target.closest<HTMLElement>("[data-tile]");
    const tile = tiles.find(item => item.id === card?.dataset.tile);
    const pan = event.button === 1 || (event.pointerType === "touch" && !tile);
    if (!pan && !editing) return;
    if (gesture.current) return;
    if (!pan && (!tile || !selected.includes(tile.id))) select(tile ? [tile.id] : []);
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const frame = card?.getBoundingClientRect();
    const action = target.closest<HTMLElement>("[data-transform]")?.dataset.transform;
    gesture.current = {
      pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: camera, scale: camera.scale,
      tile: pan ? undefined : tile,
      group: !pan && tile && !action && selected.includes(tile.id) ? tiles.filter(item => selected.includes(item.id)) : undefined,
      marqueeStart: !pan && !tile ? toCanvas({ x: event.clientX, y: event.clientY }) : undefined,
      action: action === "resize" || action === "rotate" ? action : "move",
      center: frame ? { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 } : undefined, moved: false,
    };
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    const dx = point.x - current.start.x, dy = point.y - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < 3) return;
    current.moved = true;
    if (current.marqueeStart) {
      const box = selectionBox(current.marqueeStart, toCanvas(point));
      setMarquee(box);
      select(tiles.filter(tile => tilesOverlap(tile, box)).map(tile => tile.id));
    } else if (current.tile) setDraft(gestureTiles(current, point));
    else setCamera(previous => ({ ...previous, x: current.origin.x + dx, y: current.origin.y + dy }));
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.pointer !== event.pointerId) return;
    gesture.current = null;
    if (current.tile && current.moved && event.type === "pointerup") {
      const changes = new Map(gestureTiles(current, { x: event.clientX, y: event.clientY }).map(tile => [tile.id, tile]));
      save(tiles.map(tile => changes.get(tile.id) ?? tile));
    }
    if (current.marqueeStart && current.moved) {
      const box = selectionBox(current.marqueeStart, toCanvas({ x: event.clientX, y: event.clientY }));
      select(event.type === "pointerup" ? tiles.filter(tile => tilesOverlap(tile, box)).map(tile => tile.id) : []);
    }
    setMarquee(undefined);
    setDraft([]);
    if (refreshAfterGesture.current) {
      refreshAfterGesture.current = false;
      void refreshLayout();
    }
  }

  async function uploadImage(tileId: string, file: File) {
    await saveQueue.current;
    const body = new FormData();
    body.set("image", file);
    const { url } = await request<{ url: string }>(`/api/me/home-canvas/images/${encodeURIComponent(tileId)}`, {
      method: "POST", body, headers: { "X-LocalApp-Home-User": user.id },
    });
    const latest = latestLayout.current;
    if (!latest.tiles.some(tile => tile.id === tileId && tile.kind === "image")) return;
    save(latest.tiles.map(tile => tile.id === tileId ? { ...tile, imageUrl: url } : tile), latest.background, latest.customBackground);
  }

  async function uploadBackground(file: File) {
    const bitmap = await createImageBitmap(file).catch(() => { throw new Error("无法读取这张图片。"); });
    const { width } = bitmap;
    bitmap.close();
    const body = new FormData();
    body.set("image", file);
    const { revision } = await request<{ revision: string }>(backgroundRoute, {
      method: "POST", body, headers: { "X-LocalApp-Home-User": user.id },
    });
    save(latestLayout.current.tiles, "custom", { width, revision });
  }

  function update(tile: Tile) {
    save(tiles.map(item => item.id === tile.id ? tile : item));
  }

  function moveLayer(index: number, target: number) {
    if (index < 0 || target < 0 || target >= tiles.length || index === target) return;
    const ordered = [...tiles];
    const [tile] = ordered.splice(index, 1);
    ordered.splice(target, 0, tile);
    save(ordered);
  }

  function remove(id: string) {
    save(tiles.filter(tile => tile.id !== id));
    select(ids => ids.filter(selectedId => selectedId !== id));
  }

  function activate(tile: Tile) {
    if (tile.kind === "app" && tile.owner && tile.name) {
      const href = tile.remote ? `/remote/${encodeURIComponent(tile.name)}` : appHref(tile.owner, tile.name);
      window.open(href, "_blank", "noopener,noreferrer");
    }
    else if (tile.kind === "create") setShowCreate(true);
    else if (tile.kind === "develop") setShowDevelop(true);
    else if (tile.kind !== "app" && "href" in components[tile.kind]) {
      const component = components[tile.kind];
      if ("href" in component) {
        if (switcher) window.open(component.href, "_blank", "noopener,noreferrer");
        else router.push(component.href);
      }
    }
  }

  function toCanvas(point: Point): Point {
    const rect = area.current!.getBoundingClientRect();
    return { x: bounds((point.x - rect.left - camera.x) / camera.scale), y: bounds((point.y - rect.top - camera.y) / camera.scale) };
  }

  function add(tile: TileTemplate, point?: Point) {
    if (tiles.length >= LIMIT) return;
    const id = globalThis.crypto?.randomUUID?.() ?? `tile-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const rect = area.current!.getBoundingClientRect();
    const location = point ?? toCanvas({ x: rect.left + rect.width / 3, y: rect.top + rect.height / 3 });
    save([...tiles, { ...tile, ...location, id }]);
    select([id]);
  }

  function placeCurrentApp() {
    const frame = area.current;
    if (!ready || !currentApp || !frame) return;
    const existing = tiles.find(tile => tile.kind === "app" && tile.owner === currentApp.owner &&
      tile.name === currentApp.name && !!tile.remote === !!currentApp.remote);
    if (existing) {
      const { width, height } = sizeOf(existing);
      setCamera(previous => ({
        scale: previous.scale,
        x: frame.clientWidth / 2 - (existing.x + width / 2) * previous.scale,
        y: frame.clientHeight / 2 - (existing.y + height / 2) * previous.scale,
      }));
      select([existing.id]);
    } else {
      if (tiles.length >= LIMIT) {
        setError("画布已满，请移除卡片后再添加。");
        return;
      }
      add({ kind: "app", ...currentApp });
    }
    setEditing(true);
  }

  useEffect(() => {
    if (!addCurrentAppOnOpen || !switcherOpen || !ready || autoPlaced.current) return;
    autoPlaced.current = true;
    placeCurrentApp();
  });

  useEffect(() => {
    if (!switcher || switcherOpen) return;
    setEditing(false);
    select([]);
    setMenu(undefined);
  }, [switcher, switcherOpen]);

  function toggleEditing() {
    setEditing(value => !value);
    select([]);
    setMenu(undefined);
  }

  const layer = editing ? tiles.findIndex(tile => tile.id === menu?.tileId) : -1;
  const layers = [
    { label: "上移一层", target: adjacentOverlappingLayer(tiles, layer, 1) },
    { label: "下移一层", target: adjacentOverlappingLayer(tiles, layer, -1) },
    { label: "置于顶层", target: tiles.length - 1 },
    { label: "置于底层", target: 0 },
  ];
  const canvasMenu = (!switcher || editing) && <DropdownMenu open={!!menu} onOpenChange={open => { if (!open) setMenu(undefined); }} modal={false}>
    {/* The sliding app switcher transforms its contents. Keep mouse coordinates in the document viewport. */}
    {menu && createPortal(
      <DropdownMenuTrigger tabIndex={-1} aria-label="画布菜单" className="home-canvas-menu-anchor" style={{ left: menu.x, top: menu.y }}/>,
      document.body,
    )}
    <DropdownMenuContent align="start" sideOffset={2} collisionPadding={8}>
      {layer >= 0 && <DropdownMenuSub>
        <DropdownMenuSubTrigger className="home-canvas-menu-item">
          <Layers2 size={16}/>层级<ChevronRight size={14} className="ml-auto" aria-hidden="true"/>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent collisionPadding={8}>
          {layers.map(({ label, target }) => <DropdownMenuItem key={label} className="home-canvas-menu-item"
            disabled={target < 0 || target >= tiles.length || layer === target}
            onSelect={() => moveLayer(layer, target)}>{label}</DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>}
      {editing && menu?.tileId && <DropdownMenuItem className="home-canvas-menu-item text-destructive"
        onSelect={() => { if (menu.tileId) remove(menu.tileId); }}><Trash2 size={16}/>删除卡片</DropdownMenuItem>}
      <DropdownMenuItem className="home-canvas-menu-item" onSelect={toggleEditing}><Pencil size={16}/>{editing ? "退出编辑" : "编辑画布"}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
  const draftsById = new Map(draft.map(tile => [tile.id, tile]));
  const activeTile = selected.length === 1 ? draftsById.get(selected[0]) ?? tiles.find(tile => tile.id === selected[0]) : undefined;
  const backgroundTile = backgrounds.find(option => option.id === background)?.tile ?? 20;
  const customPattern = background === "custom" ? customBackground : undefined;
  const patternSize = Math.max(8, backgroundTile * camera.scale);
  const dragTile = palettePoint && paletteItem.current ? { ...paletteItem.current, ...palettePoint, id: "drag-preview" } : undefined;

  return <div className="home-canvas-workspace" data-editing={editing} data-switcher={switcher}><div ref={area} className="home-canvas" aria-label="个人首页画布" data-background={background} data-canvas-selected={editing && selected.length === 0}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerEnd}
    onPointerCancel={pointerEnd} onLostPointerCapture={pointerEnd}
    onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}
    onContextMenu={event => {
      if ((switcher && !editing) || !ready || !event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      const tileId = editing ? (event.target as Element).closest<HTMLElement>("[data-tile]")?.dataset.tile : undefined;
      if (tileId) select([tileId]);
      setMenu({ x: event.clientX, y: event.clientY, tileId });
    }}
    onDragOver={event => {
      if (editing && paletteItem.current && tiles.length < LIMIT) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        const point = toCanvas({ x: event.clientX, y: event.clientY });
        setPalettePoint(previous => previous?.x === point.x && previous.y === point.y ? previous : point);
      }
    }}
    onDragLeave={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPalettePoint(undefined);
    }}
    onDrop={event => {
      const item = paletteItem.current;
      if (!editing || !item) return;
      event.preventDefault();
      paletteItem.current = null;
      setPalettePoint(undefined);
      add(item, toCanvas({ x: event.clientX, y: event.clientY }));
    }}
    style={{ backgroundImage: customPattern ? backgroundImage(customPattern) : undefined,
      backgroundSize: customPattern ? `${customPattern.width * camera.scale}px auto` : `${patternSize}px ${patternSize}px`,
      backgroundPosition: `${camera.x}px ${camera.y}px` }}>
    <div className="home-canvas-surface" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` }}>
      {tiles.map(tile => {
        const visible = draftsById.get(tile.id) ?? tile;
        const size = sizeOf(visible);
        const section = isSystemKind(tile.kind) ? systemSections[tile.kind].block : undefined;
        const selectedForEdit = editing && selected.includes(tile.id);
        return <article key={tile.id} data-tile={tile.id} data-kind={tile.kind} data-system-tile={!!section} data-selected={selectedForEdit} data-dragging={draftsById.has(tile.id)}
          className="home-canvas-card" style={{ left: visible.x, top: visible.y, ...size, transform: `rotate(${visible.rotation ?? 0}deg)` }}>
          <CanvasTileContent tile={tile} user={user} recent={recent} favorites={favorites}
            editing={editing} selected={selectedForEdit} onSelect={() => editing ? select(ids => ids.includes(tile.id) ? ids : [tile.id]) : activate(tile)}/>
          {selectedForEdit && selected.length === 1 && <>
            <Button size="icon" variant="outline" className="canvas-transform canvas-rotate" data-transform="rotate"
              aria-label="旋转卡片" title="拖动旋转" onClick={event => { if (event.detail === 0) update({ ...tile, rotation: normalizeAngle((tile.rotation ?? 0) + 15) }); }}><RotateCw size={12}/></Button>
            <Button size="icon" variant="outline" className="canvas-transform canvas-resize" data-transform="resize"
              aria-label="调整卡片大小" title="拖动调整大小" onClick={event => { if (event.detail === 0) update({ ...tile, width: clampSize(size.width + 12), height: clampSize(size.height + 12) }); }}/></>}
        </article>;
      })}
      {marquee && <div className="home-canvas-marquee" aria-hidden="true"
        style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }}/>}
      {dragTile && <article className="home-canvas-card home-drag-preview" data-kind={dragTile.kind}
        data-system-tile={isSystemKind(dragTile.kind)} aria-hidden="true" inert
        style={{ left: dragTile.x, top: dragTile.y, ...sizeOf(dragTile) }}>
        <CanvasTileContent tile={dragTile} user={user} recent={recent} favorites={favorites} editing/>
      </article>}
    </div>
    {(!ready || error) && <div className="home-canvas-status" role={error ? "alert" : "status"}>
      {error || "正在加载首页…"}
      {error && <Button size="sm" variant="ghost" onClick={() => ready ? save(tiles) : setLoadAttempt(i => i + 1)}>重试</Button>}
    </div>}
    <div className="home-canvas-toolbar" data-canvas-toolbar>
      <Button variant="ghost" size="icon" aria-label="缩小画布" onClick={() => zoom(1 / 1.2, { x: area.current!.clientWidth / 2, y: area.current!.clientHeight / 2 })}><Minus size={16}/></Button>
      <output>{Math.round(camera.scale * 100)}%</output>
      <Button variant="ghost" size="icon" aria-label="放大画布" onClick={() => zoom(1.2, { x: area.current!.clientWidth / 2, y: area.current!.clientHeight / 2 })}><Plus size={16}/></Button>
      <Button variant="ghost" size="icon" aria-label="适应画布" onClick={() => fit()}><Maximize size={16}/></Button>
      {switcher && !editing && currentApp && <Button variant="ghost" size="sm" disabled={!ready} onClick={placeCurrentApp}>
        <Plus size={14}/>将本应用放入画布
      </Button>}
      {(!switcher || editing) && <Button variant={editing ? "secondary" : "ghost"} size="sm" disabled={!ready} onClick={toggleEditing}>
        <Pencil size={14}/>{editing ? "退出编辑" : "编辑画布"}
      </Button>}
    </div>
    {canvasMenu}
    <CreateApplicationDialog open={showCreate} onOpenChange={setShowCreate}/>
    <LocalDevelopmentDialog open={showDevelop} onOpenChange={setShowDevelop}/>
  </div>
  {editing && !switcher && <canvas ref={dragImage} width={1} height={1} className="pointer-events-none fixed left-0 top-0" aria-hidden="true"/>}
  {editing && !switcher && <CanvasEditor user={user} recent={recent} favorites={favorites} tile={activeTile} selectionCount={selected.length} background={background} customBackground={customBackground} uploadBackground={uploadBackground} onBackground={next => save(tiles, next)} onReset={() => setResetOpen(true)} owner={user.name} initialTitle={title}
    add={add} update={update} remove={remove} uploadImage={uploadImage}
    startDrag={(event, tile) => {
      paletteItem.current = tile;
      event.dataTransfer.effectAllowed = "copy";
      if (dragImage.current) event.dataTransfer.setDragImage(dragImage.current, 0, 0);
      event.dataTransfer.setData("application/x-localapp-home-card", tile.kind);
    }}
    endDrag={() => { paletteItem.current = null; setPalettePoint(undefined); }}/>}
  <Dialog open={resetOpen} onOpenChange={setResetOpen}>
    <DialogContent>
      <DialogTitle>恢复系统默认布局</DialogTitle>
      <DialogDescription>当前的卡片排列和背景会被替换，应用和数据会保留。</DialogDescription>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={() => setResetOpen(false)}>取消</Button>
        <Button onClick={() => {
          setResetOpen(false);
          setEditing(false);
          select([]);
          const layout = defaultLayout();
          save(layout.tiles, layout.background);
          fit(layout.tiles);
        }}>恢复布局</Button>
      </div>
    </DialogContent>
  </Dialog>
  </div>;
}

function CanvasEditor({ user, recent, favorites, tile, selectionCount, background, customBackground, uploadBackground, onBackground, onReset, owner, initialTitle, add, update, remove, uploadImage, startDrag, endDrag }: {
  user: CanvasUser; recent?: Hit[]; favorites?: Hit[];
  tile?: Tile; selectionCount: number; background: Background; customBackground?: CustomBackground; uploadBackground: (file: File) => Promise<void>; onBackground: (value: Background) => void; onReset: () => void; owner: string; initialTitle: string;
  add: (template: TileTemplate) => void; update: (tile: Tile) => void; remove: (id: string) => void;
  uploadImage: (id: string, file: File) => Promise<void>;
  startDrag: (event: DragEvent<HTMLButtonElement>, tile: TileTemplate) => void; endDrag: () => void;
}) {
  const [tab, setTab] = useState("properties");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [owned, setOwned] = useState<MarketApp[]>([]);
  const [apps, setApps] = useState<MarketApp[]>([]);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    request<MarketApp[]>("/api/me/pages", { signal: abort.signal }).then(items => {
      if (!abort.signal.aborted) setOwned(items);
    }).catch(() => {});
    return () => abort.abort();
  }, []);
  useEffect(() => {
    if (tab !== "apps") return;
    const abort = new AbortController();
    setStatus("正在加载…");
    setApps([]);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query, page: String(page), limit: "24" });
      request<{ apps: MarketApp[]; total: number }>(`/api/market/apps?${params}`, { signal: abort.signal })
        .then(result => {
          if (abort.signal.aborted) return;
          setApps(result.apps);
          setTotal(result.total);
          setStatus(result.apps.length ? "" : "没有匹配的应用。");
        })
        .catch(() => { if (!abort.signal.aborted) setStatus("应用加载失败。"); });
    }, 160);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [tab, page, query]);

  const appKey = (app: MarketApp) => `${app.userId}/${app.name}`;
  const matches = query.trim().toLocaleLowerCase();
  const choices = new Map(
    (page === 1 ? owned : []).filter(app => appKey(app).toLocaleLowerCase().includes(matches)).map(app => [appKey(app), app]),
  );
  for (const app of apps) choices.set(appKey(app), app);

  function item(template: TileTemplate) {
    return {
      draggable: true,
      onDragStart: (event: DragEvent<HTMLButtonElement>) => startDrag(event, template),
      onDragEnd: endDrag,
      onClick: () => add(template),
    };
  }

  return <aside className="home-canvas-editor" aria-label="画布编辑栏">
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="画布编辑" className="grid w-full grid-cols-3">
        <TabsTrigger value="properties">属性</TabsTrigger>
        <TabsTrigger value="apps">应用市场</TabsTrigger>
        <TabsTrigger value="components">组件市场</TabsTrigger>
      </TabsList>
      <TabsContent value="properties">
        {tile ? <TileProperties key={tile.id} tile={tile} update={update} uploadImage={uploadImage} remove={() => remove(tile.id)}/> : selectionCount > 1 ?
          <p className="py-2 text-sm">已选中 {selectionCount} 张卡片</p> :
          <div className="space-y-2 py-2">
            <h3 className="text-sm font-medium">画布背景</h3>
            <CustomBackgroundControls pattern={customBackground} selected={background === "custom"}
              onSelect={() => onBackground("custom")} onUpload={uploadBackground}/>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="画布背景">
              {backgrounds.map(option => <Button type="button" key={option.id} variant={background === option.id ? "secondary" : "outline"}
                aria-pressed={background === option.id} className="h-auto min-w-0 flex-col gap-1 px-1.5 py-1.5 text-xs"
                onClick={() => { if (background !== option.id) onBackground(option.id); }}>
                <span aria-hidden="true" className="home-background-swatch" data-background={option.id}
                  style={{ backgroundSize: option.tile ? `${Math.min(70, option.tile * 0.65)}px ${Math.min(70, option.tile * 0.65)}px` : undefined }}/>
                {option.label}
              </Button>)}
            </div>
          </div>}
        <Button variant="outline" size="sm" className="mt-2 w-full justify-start" onClick={onReset}>恢复系统默认布局</Button>
      </TabsContent>
      <TabsContent value="apps" className="space-y-2">
        <label className="relative block"><Search size={14} className="pointer-events-none absolute left-2 top-3"/>
          <Input aria-label="搜索应用" className="pl-7" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} placeholder="搜索应用"/>
        </label>
        {status && !choices.size && <p role="status" className="text-xs text-muted-foreground">{status}</p>}
        {[...choices.values()].map(app => <Button key={appKey(app)} variant="outline" className="home-palette-item"
          {...item({ kind: "app", owner: app.userId, name: app.name })}>
          <AppIcon owner={app.userId} name={app.name}/><span className="min-w-0 truncate">{app.name}</span>
          {app.userId !== owner && <small className="ml-auto max-w-20 truncate text-muted-foreground">{app.userId}</small>}
        </Button>)}
        {total > 24 && <div className="flex flex-wrap justify-between gap-1">
          <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
          <Button size="sm" variant="ghost" disabled={page * 24 >= total} onClick={() => setPage(page + 1)}>下一页</Button>
        </div>}
      </TabsContent>
      <TabsContent value="components" className="space-y-2">
        {(Object.keys(components) as Array<keyof typeof components>).map(kind => {
          const template = { kind, ...(kind === "title" ? { title: initialTitle } : {}) };
          const preview = { ...template, id: "thumbnail", x: 0, y: 0 };
          return <div key={kind} className="home-palette-component">
            <ComponentThumbnail tile={preview} user={user} recent={recent} favorites={favorites}/>
            <span className="min-w-0 truncate text-sm font-medium" aria-hidden="true">{components[kind].label}</span>
            <Button variant="ghost" className="home-palette-component-trigger" aria-label={components[kind].label} {...item(template)}/>
          </div>;
        })}
      </TabsContent>
    </Tabs>
  </aside>;
}

type CanvasUser = { id: string; name: string; displayName?: string | null };
type TileContentProps = { tile: Tile; user: CanvasUser; recent?: Hit[]; favorites?: Hit[] };

function CanvasTileContent({ tile, user, recent, favorites, editing = false, selected, onSelect }: TileContentProps & {
  editing?: boolean; selected?: boolean; onSelect?: () => void;
}) {
  const section = isSystemKind(tile.kind) ? systemSections[tile.kind].block : undefined;
  const Icon = tile.kind === "app" ? Globe : components[tile.kind].icon;
  const items = tile.kind === "recent" ? recent : favorites;
  const source = imageSource(tile.imageUrl);
  const label = tile.kind === "image" ? (source
    ? <img className="home-canvas-image" src={source} alt={tile.title || "图片"} draggable={false} referrerPolicy="no-referrer" />
    : <ImageIcon aria-label="未设置图片" size={20}/>) : <>
    {tile.kind === "app" && tile.owner && tile.name ? <AppIcon owner={tile.owner} name={tile.name} remote={tile.remote} />
      : tile.kind !== "title" && tile.kind !== "text" && <Icon size={16}/>}
    <span title={titleOf(tile)}>{titleOf(tile)}</span>
    {tile.kind === "app" && <ArrowUpRight size={14} className="ml-auto text-muted-foreground"/>}
  </>;
  return <>
    {section ? <div className="home-canvas-system-block" inert={editing}>{section === "system-notices" ? <SystemNoticeCard/> : section === "inbox" ? <InboxPreview/> : <SystemHome user={user} block={section}/>}</div> : <>
          {!editing && (tile.kind === "text" || tile.kind === "image") ?
            <div className="home-canvas-card-title">{label}</div> :
            <Button variant="ghost" className="home-canvas-card-title"
              aria-pressed={editing ? selected : undefined}
              onClick={onSelect}>{label}</Button>}
          {isCollection(tile.kind) && <div className="home-canvas-list" data-canvas-scroll tabIndex={editing ? undefined : 0}>
            {items?.length ? items.map((item, index) => {
              const href = safePath("/" + item.pagePath.replace(/^\//, ""));
              const [owner, name] = item.pagePath.split("/").filter(Boolean);
              const content = <>
                {tile.kind === "favorites" && <span className="home-list-number">{index + 1}</span>}
                {tile.kind === "recent" && owner && name && <AppIcon owner={owner} name={name}/>}
                <span className="home-canvas-list-label">{item.pageName || name}</span>
              </>;
              if (editing) return <span key={item.pagePath}>{content}</span>;
              return href && <a key={item.pagePath} href={href} target="_blank" rel="noopener noreferrer" draggable={false}>{content}</a>;
            }) : <span>{items ? "暂无应用" : "暂无可显示记录"}</span>}
          </div>}
          </>}
  </>;
}

function ComponentThumbnail(props: TileContentProps) {
  const { tile } = props;
  const size = sizeOf(tile);
  const scale = Math.min(1, 110 / size.width, 54 / size.height);
  return <div className="home-component-thumbnail" data-thumbnail={tile.kind} aria-hidden="true" inert>
    <article className="home-canvas-card home-thumbnail-card" data-kind={tile.kind} data-system-tile={isSystemKind(tile.kind)}
      style={{ ...size, transform: `translate(-50%, -50%) scale(${scale})` }}>
      <CanvasTileContent {...props} editing/>
    </article>
  </div>;
}

function CustomBackgroundControls({ pattern, selected, onSelect, onUpload }: {
  pattern?: CustomBackground; selected: boolean; onSelect: () => void; onUpload: (file: File) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  return <div className="space-y-2">
    {pattern && <Button type="button" variant={selected ? "secondary" : "outline"} aria-pressed={selected}
      onClick={onSelect} className="h-auto w-full flex-col gap-1 p-2">
      <span aria-hidden="true" className="home-background-swatch"
        style={{ backgroundImage: backgroundImage(pattern), backgroundSize: "48px auto" }}/>
      自定义图案
    </Button>}
    <Button type="button" variant="outline" size="sm" className="w-full justify-start" disabled={uploading}
      onClick={() => input.current?.click()}><Upload size={15}/>{uploading ? "正在上传…" : pattern ? "更换图案" : "上传图案"}</Button>
    <input ref={input} hidden type="file" aria-label="选择背景图案" accept="image/png,image/jpeg,image/webp"
      onChange={async event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (!file || uploading) return;
        if (file.size > 5 * 1024 * 1024) { setError("图片不能超过 5 MB。"); return; }
        setError("");
        setUploading(true);
        try { await onUpload(file); }
        catch (error) { setError(error instanceof Error ? error.message : "上传图案失败。"); }
        finally { setUploading(false); }
      }}/>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}

function TileProperties({ tile, update, remove, uploadImage }: {
  tile: Tile; update: (tile: Tile) => void; remove: () => void; uploadImage: (id: string, file: File) => Promise<void>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const { width, height } = sizeOf(tile);
  const defaultSize = sizeOf({ ...tile, width: undefined, height: undefined });
  const fields = [
    { name: "x", label: "X", value: tile.x, clamp: bounds },
    { name: "y", label: "Y", value: tile.y, clamp: bounds },
    { name: "width", label: "宽度", value: width, clamp: clampSize },
    { name: "height", label: "高度", value: height, clamp: clampSize },
    { name: "rotation", label: "旋转", value: tile.rotation ?? 0, clamp: normalizeAngle },
  ];
  return <div className="space-y-3 py-2">
    <p className="truncate text-sm font-medium" title={titleOf(tile)}>{titleOf(tile)}</p>
    {tile.kind === "app" && <label className="grid gap-1 text-xs">卡片名称
      <Input key={tile.title ?? ""} defaultValue={tile.title} placeholder={tile.name} maxLength={120}
        onBlur={event => {
          const title = event.currentTarget.value.trim() || undefined;
          if (title !== tile.title) update({ ...tile, title });
          else event.currentTarget.value = title ?? "";
        }} onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}/>
    </label>}
    {(tile.kind === "title" || tile.kind === "text" || tile.kind === "image") && <label className="grid gap-1 text-xs">{tile.kind === "image" ? "图片替代文字" : "标题"}
      <Input key={`${tile.id}:${tile.title ?? ""}`} aria-label="首页标题" defaultValue={tile.title} maxLength={120}
        onBlur={event => {
          const title = event.target.value.trim() || tile.title;
          if (title !== tile.title) update({ ...tile, title });
          else event.target.value = title ?? "";
        }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}/>
    </label>}
    {tile.kind === "image" && <>
      <Button type="button" variant="outline" size="sm" className="w-full justify-start"
        onClick={() => fileInput.current?.click()} disabled={uploading}>
        <Upload size={15}/>{uploading ? "正在上传…" : tile.imageUrl ? "更换图片" : "上传图片"}
      </Button>
      <input ref={fileInput} hidden type="file" aria-label="选择画布图片" accept="image/png,image/jpeg,image/webp"
        onChange={async event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file || uploading) return;
          if (file.size > 5 * 1024 * 1024) { setUploadError("图片不能超过 5 MB"); return; }
          setUploadError("");
          setUploading(true);
          try { await uploadImage(tile.id, file); }
          catch (error) { setUploadError((error as Error).message); }
          finally { setUploading(false); }
        }}/>
      {uploadError && <p role="alert" className="text-xs text-destructive">{uploadError}</p>}
      <label className="grid gap-1 text-xs">图片地址
      <Input key={`${tile.id}:${tile.imageUrl ?? ""}`} aria-label="图片地址" defaultValue={tile.imageUrl} maxLength={2048} disabled={uploading}
        placeholder="https://…" onChange={event => event.target.setCustomValidity("")}
        onBlur={event => {
          const input = event.target;
          const value = input.value.trim();
          const source = value ? imageSource(value) : undefined;
          if (value && !source) {
            input.setCustomValidity("请输入有效的 HTTP 或 HTTPS 图片地址。");
            input.reportValidity();
          } else if (source !== tile.imageUrl) update({ ...tile, imageUrl: source });
        }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}/>
      </label>
    </>}
    <div className="grid grid-cols-2 gap-2">{fields.map(({ name, label, value, clamp }) => <label key={name} className="grid min-w-0 gap-1 text-xs">
      {label}<Input key={`${tile.id}:${value}`} aria-label={label} type="number" defaultValue={value}
        onBlur={event => {
          const number = event.target.valueAsNumber;
          const next = Number.isFinite(number) ? clamp(number) : value;
          event.target.value = String(next);
          if (next !== value) update({ ...tile, [name]: next });
        }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}/>
    </label>)}</div>
    <Button size="sm" variant="outline" className="w-full justify-start"
      disabled={width === defaultSize.width && height === defaultSize.height}
      onClick={() => update({ ...tile, width: undefined, height: undefined })}>恢复默认大小</Button>
    <Button size="sm" variant="ghost" className="w-full justify-start text-destructive" onClick={remove}><Trash2 size={14}/>移出画布</Button>
  </div>;
}
