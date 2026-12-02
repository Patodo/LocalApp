"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, BellRing, Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

type Notice = { id: number; title: string; message: string; href: string; pinned: boolean; publishedAt: string };

const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function SystemNoticeCard() {
  const [notices, setNotices] = useState<Notice[]>();
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [opened, setOpened] = useState<Notice>();
  useEffect(() => {
    let request: AbortController | undefined;
    function load() {
      request?.abort();
      const abort = new AbortController();
      request = abort;
      fetch("/api/me/system-notices", { signal: abort.signal })
        .then(async response => {
          if (!response.ok) throw new Error("加载通知失败");
          return (await response.json()).data as Notice[];
        })
        .then(data => { if (!abort.signal.aborted) { setNotices(data); setFailed(false); } })
        .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    }
    function message(event: StorageEvent) {
      if (event.key === "localapp:system-notices-changed") load();
    }
    function visible() { if (document.visibilityState === "visible") load(); }
    load();
    window.addEventListener("storage", message);
    document.addEventListener("visibilitychange", visible);
    return () => {
      request?.abort();
      window.removeEventListener("storage", message);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  function renderList(items: Notice[]) {
    return <ul className="home-notice-list" aria-label="系统通知列表">
      {items.map(notice => <li key={notice.id}>
        <Button variant="ghost" className="home-notice-row" onClick={() => {
          if (notice.href) window.open(notice.href, "_blank", "noopener,noreferrer");
          else setOpened(notice);
        }}>
          {notice.pinned && <Pin size={14} aria-label="置顶"/>}
          <span className="home-notice-text"><strong>{notice.title}</strong>{notice.message && <small>{notice.message}</small>}</span>
          <time dateTime={notice.publishedAt} title={new Date(notice.publishedAt).toLocaleString()}>{shortDate.format(new Date(notice.publishedAt))}</time>
          {notice.href && <ArrowUpRight size={14} aria-hidden="true"/>}
        </Button>
      </li>)}
    </ul>;
  }

  const status = <p className="home-list-state" role="status">{failed ? "暂时无法加载系统通知。" : notices ? "暂无系统通知。" : "正在加载…"}</p>;
  return <section className="home-notice-card" aria-label="系统通知">
    <div className="home-section-header">
      <h2><BellRing size={17}/>系统通知</h2>
      <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>更多<ArrowRight size={14}/></Button>
    </div>
    {notices?.length ? renderList(notices.slice(0, 5)) : status}
    <Dialog open={showAll || !!opened} onOpenChange={open => {
      if (!open) { setShowAll(false); setOpened(undefined); }
    }}>
      <DialogContent className="max-h-[85dvh] overflow-auto">
        {opened ? <>
          {showAll && <Button variant="ghost" size="sm" className="w-fit" onClick={() => setOpened(undefined)}><ArrowLeft size={14}/>返回全部通知</Button>}
          <DialogTitle>{opened.title}</DialogTitle>
          <DialogDescription>{new Date(opened.publishedAt).toLocaleString()}</DialogDescription>
          {opened.message && <p className="whitespace-pre-wrap break-words text-sm">{opened.message}</p>}
        </> : <>
          <DialogTitle>全部系统通知</DialogTitle>
          <DialogDescription className="sr-only">查看已发布的系统通知</DialogDescription>
          {notices?.length ? renderList(notices) : status}
        </>}
      </DialogContent>
    </Dialog>
  </section>;
}
