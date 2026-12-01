"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Check, ChevronRight, CircleHelp, Folder, FolderOpen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { visibleGuideRows, watchGuideGeometry, type GuideActive, type GuideController, type GuideGeometry, type GuideView } from "@/public/home/app-guide.mjs";

export function AppGuideMenu({ view, controller }: { view: GuideView; controller: GuideController }) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  if (!view.guides.length) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button data-localapp-guide-menu type="button" variant="ghost" size="sm" className="h-7 max-w-40 gap-1.5 px-2" aria-label="使用引导">
          <CircleHelp className="size-4 shrink-0" aria-hidden="true" />
          <span className="hidden truncate sm:inline">{view.active && view.active.status !== "home-required" ? `${view.active.guide.title} ${view.active.index + 1}/${view.active.guide.steps.length}` : "使用引导"}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} data-localapp-guide-topics
        onInteractOutside={event => event.preventDefault()}
        className="w-56 min-w-0 max-h-[min(60vh,20rem)] max-w-[calc(100vw-1.5rem)] select-none rounded-lg p-1 text-xs shadow-md">
        {visibleGuideRows(view.guides, expanded).map(entry => {
          const row = "flex min-h-6 cursor-pointer items-center gap-2 rounded-md px-2.5 outline-none data-[highlighted]:bg-accent";
          const indent = { paddingInlineStart: `${10 + Math.min(entry.depth, 7) * 14}px` };
          if ("folder" in entry) {
            const { folder, open, key } = entry;
            const FolderIcon = open ? FolderOpen : Folder;
            return (
              <DropdownMenuItem key={key} data-guide-folder aria-expanded={open} className={row} style={indent}
                onSelect={event => {
                  event.preventDefault();
                  setExpanded(previous => {
                    const next = new Set(previous);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  });
                }}>
                <ChevronRight className={`size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} aria-hidden="true" />
                <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate" title={folder}>{folder}</span>
              </DropdownMenuItem>
            );
          }
          const { guide } = entry;
          const current = view.active?.guide.id === guide.id;
          return (
            <DropdownMenuItem key={entry.key} aria-current={current ? "true" : undefined}
              className={row} style={indent} onSelect={event => { event.preventDefault(); void controller.start(guide.id); }}>
              <span className="size-3.5 shrink-0" aria-hidden="true" />
              <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate" title={guide.title}>{guide.title}</span>
              {current && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
            </DropdownMenuItem>
          );
        })}
        {view.active && (
          <>
            <div aria-hidden="true" className="mx-1 my-1 border-t" />
            {view.active.status === "home-required" && (
              <>
                <p role="status" className="px-2.5 py-1 text-muted-foreground">请回到应用首页开始引导。</p>
                <DropdownMenuItem className="flex min-h-6 cursor-pointer items-center rounded-md px-2.5 font-medium outline-none data-[highlighted]:bg-accent"
                  onSelect={event => { event.preventDefault(); controller.goHome(); }}>回到首页</DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem className="flex min-h-6 cursor-pointer items-center gap-2 rounded-md px-2.5 text-muted-foreground outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground" onSelect={event => { event.preventDefault(); controller.stop(); }}>
              <X className="size-4 shrink-0" aria-hidden="true" />退出引导
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppGuideOverlay({ active, controller }: { active: GuideActive; controller: GuideController }) {
  const card = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<GuideGeometry>();
  useEffect(() => {
    const area = document.querySelector<HTMLElement>("[data-localapp-app-area]");
    if (area) return watchGuideGeometry(area, active.element, card.current ?? undefined, setGeometry);
  }, [active.element]);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      controller.stop();
      document.querySelector<HTMLElement>("[data-localapp-guide-menu]")?.focus();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [controller]);

  const step = active.guide.steps[active.index];
  const count = active.guide.steps.length;
  const last = active.index === count - 1;
  const unavailable = active.status === "missing" || active.status === "failed";
  function exit() {
    controller.stop();
    document.querySelector<HTMLElement>("[data-localapp-guide-menu]")?.focus();
  }

  return createPortal(
    <>
      {geometry && (
        <svg aria-hidden="true" data-localapp-guide-overlay className="pointer-events-none fixed inset-0 z-[60] h-full w-full">
          <path d={geometry.path} fill="rgba(15,23,42,.52)" fillRule="evenodd" className="pointer-events-auto" />
          {geometry.hole && <rect x={geometry.hole.left} y={geometry.hole.top} width={geometry.hole.right - geometry.hole.left} height={geometry.hole.bottom - geometry.hole.top} rx={5} fill="none" stroke="#a5b4fc" strokeWidth={2} />}
        </svg>
      )}
      <section ref={card} role="dialog" aria-label={step.title} data-localapp-guide-card
        className="fixed z-[61] overflow-auto rounded-lg border bg-popover p-4 text-popover-foreground shadow-xl"
        style={geometry ? { left: geometry.x, top: geometry.y, width: geometry.width, maxHeight: geometry.available } : { visibility: "hidden", width: 340 }}>
        <div className="mb-1 text-xs text-muted-foreground">{active.index + 1} / {count}</div>
        <h2 className="text-sm font-semibold">{step.title}</h2>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{step.description}</p>
        {active.status === "waiting" && <p role="status" className="mt-2 text-xs text-muted-foreground">正在定位页面元素…</p>}
        {unavailable && <p role="status" className="mt-2 text-xs text-muted-foreground">{active.status === "failed" ? "引导加载失败" : "当前页面找不到这个元素"}</p>}
        <div className="mt-4 flex select-none flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={exit}>退出</Button>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={active.index === 0} onClick={() => controller.move(active.index - 1)}>上一步</Button>
            {unavailable && <Button size="sm" variant="outline" onClick={() => void controller.retry()}>重试</Button>}
            <Button size="sm" disabled={active.status === "waiting"} onClick={last ? exit : () => controller.move(active.index + 1)}>
              {last ? "完成" : unavailable ? "跳过" : "下一步"}
            </Button>
          </div>
        </div>
      </section>
    </>,
    document.body,
  );
}
