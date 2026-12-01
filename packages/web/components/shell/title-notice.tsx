import { useEffect, useRef, useState } from "react";
import { ChevronDown, Copy, CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { animateTitleNoticeLiquid } from "@/public/home/title-notice-liquid.mjs";
import { copyIssueUrl } from "./issue-deep-link";

const levels = {
  info: { Icon: Info, style: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200" },
  success: { Icon: CircleCheck, style: "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200" },
  warning: { Icon: TriangleAlert, style: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" },
  error: { Icon: CircleAlert, style: "border-destructive/30 bg-destructive/10 text-destructive" },
};

export type TitleNotice = { message: string; level: keyof typeof levels };

export function parseTitleNotice(payload: unknown): TitleNotice {
  const { message, level = "info" } = (payload ?? {}) as Partial<TitleNotice>;
  if (typeof message !== "string" || !message.trim() || message.trim().length > 500 ||
    typeof level !== "string" || !Object.hasOwn(levels, level)) {
    throw new Error("通知需要 1–500 字的消息和有效的级别");
  }
  return { message: message.trim(), level };
}

export function TitleNoticeView({ notice, onDismiss }: {
  notice?: TitleNotice | null;
  onDismiss?: () => void;
}) {
  if (!notice) return null;
  return <ActiveNotice key={JSON.stringify(notice)} notice={notice} onDismiss={onDismiss} />;
}

function ActiveNotice({ notice, onDismiss }: { notice: TitleNotice; onDismiss?: () => void }) {
  const { Icon, style } = levels[notice.level];
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const [copyStatus, setCopyStatus] = useState("");
  useEffect(() => {
    if (open || !onDismiss) return;
    const timer = window.setTimeout(onDismiss, notice.level === "error" ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [notice.level, onDismiss, open]);

  return (
    <Popover open={open} onOpenChange={(value) => { setOpen(value); setCopyStatus(""); }}>
      <div ref={anchor} data-localapp-title-notice data-expanded={open} className={`flex h-7 min-w-0 max-w-full select-none items-center rounded-md border pr-0.5 text-xs ${style} ${open ? "pointer-events-none opacity-0" : "motion-safe:transition-opacity motion-safe:duration-150"}`}>
        <span className="sr-only" role={notice.level === "error" ? "alert" : "status"}>{notice.message}</span>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" className="h-full min-w-0 gap-1.5 px-2 text-xs text-current" aria-label="展开通知全文" tabIndex={open ? -1 : undefined}>
            <Icon aria-hidden="true" className="size-3.5 shrink-0" />
            <span aria-hidden="true" className="truncate">{notice.message}</span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
          </Button>
        </PopoverTrigger>
        <Button type="button" variant="ghost" size="icon" className="size-5 shrink-0 text-current" aria-label="关闭通知" tabIndex={open ? -1 : undefined} onClick={onDismiss}>
          <X className="size-3" />
        </Button>
      </div>
      <PopoverContent
        aria-label="通知全文"
        className="relative w-[min(24rem,calc(100vw-1.5rem))] rounded-2xl"
        onOpenAutoFocus={(event) => {
          const panel = event.currentTarget;
          const origin = anchor.current;
          if (!(panel instanceof HTMLElement) || !origin) return;
          window.requestAnimationFrame(() => {
            if (panel.isConnected) animateTitleNoticeLiquid(origin, panel, panel.querySelectorAll("[data-notice-body]"), notice.level);
          });
        }}
      >
        <div data-notice-body>
        <div className="mb-2 flex items-center justify-between gap-2">
          <strong className="text-sm">通知</strong>
          <Button type="button" variant="ghost" size="sm" className="h-7 gap-1" onClick={async (event) => {
            const container = event.currentTarget.closest<HTMLElement>('[role="dialog"]') ?? undefined;
            try { await copyIssueUrl(notice.message, undefined, container); setCopyStatus("已复制"); }
            catch { setCopyStatus("复制失败，可选中文本复制"); }
          }}>
            <Copy className="size-3.5" />复制
          </Button>
        </div>
        <p className="max-h-[min(40vh,16rem)] overflow-y-auto whitespace-pre-wrap break-words text-sm">{notice.message}</p>
        {copyStatus && <p role="status" className="mt-2 text-xs text-muted-foreground">{copyStatus}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
