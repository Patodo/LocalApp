"use client";

import { useEffect, useState, useCallback } from "react";
import { CheckCheck, Trash2, ArrowLeft, BellOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "next/link";

interface NotificationItem {
  id: string;
  app_owner: string;
  app_name: string;
  title: string;
  body: string | null;
  url: string | null;
  priority: string;
  data: string | null;
  created_at: string;
  read_at: string | null;
}

function relativeTime(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export default function InboxPage() {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [selected, setSelected] = useState<NotificationItem | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unread, setUnread] = useState(0);

  const refreshUnread = useCallback(async () => {
    try {
      const r = await fetch("/api/inbox/unread-count", { credentials: "include" });
      const d = await r.json();
      if (d.success) setUnread(d.data?.count ?? 0);
    } catch {}
  }, []);

  useEffect(() => {
    fetch(`/api/inbox?limit=20&unreadOnly=${unreadOnly}`, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        if (d.success) {
          setItems(d.data.items ?? []);
          setCursor(d.data.cursor ?? null);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    refreshUnread();
  }, [refreshUnread, unreadOnly]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await fetch(`/api/inbox?limit=20&unreadOnly=${unreadOnly}&cursor=${encodeURIComponent(cursor)}`, { credentials: "include" });
      const d = await r.json();
      if (d.success) {
        setItems((prev) => [...prev, ...(d.data.items ?? [])]);
        setCursor(d.data.cursor ?? null);
      }
    } catch {}
    setLoadingMore(false);
  };

  const openMessage = useCallback(async (item: NotificationItem) => {
    setSelected(item);
    if (item.read_at) return;
    try {
      const response = await fetch(`/api/inbox/${encodeURIComponent(item.id)}`, { method: "PATCH" });
      const result = await response.json();
      if (result.success) {
        const readAt = result.data.read_at;
        setSelected(current => current?.id === item.id ? { ...current, read_at: readAt } : current);
        setItems(current => current.map(row => row.id === item.id ? { ...row, read_at: readAt } : row));
        refreshUnread();
        window.dispatchEvent(new Event("localapp:inbox-read"));
      }
    } catch {}
  }, [refreshUnread]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("message");
    if (!id) return;
    fetch(`/api/inbox/${encodeURIComponent(id)}`)
      .then(response => response.json())
      .then(result => { if (result.success && result.data) void openMessage(result.data); })
      .catch(() => {});
  }, [openMessage]);

  const remove = async (id: string) => {
    try {
      const r = await fetch(`/api/inbox/${id}`, { method: "DELETE", credentials: "include" });
      const d = await r.json();
      if (d.success) {
        setItems((prev) => prev.filter((it) => it.id !== id));
        setSelected(item => item?.id === id ? null : item);
        refreshUnread();
        window.dispatchEvent(new Event("localapp:inbox-read"));
      }
    } catch {}
  };

  const markAllRead = async () => {
    try {
      const r = await fetch("/api/inbox/read-all", { method: "POST", credentials: "include" });
      const d = await r.json();
      if (d.success) {
        const now = new Date().toISOString();
        setItems((prev) => prev.map((it) => ({ ...it, read_at: it.read_at ?? now })));
        setUnread(0);
        window.dispatchEvent(new Event("localapp:inbox-read"));
      }
    } catch {}
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-3 flex shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <Link href="/" className="text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="text-xl font-semibold">
            收件箱
            {unread > 0 && <span className="ml-2 text-sm font-normal text-muted-foreground">{unread} 条未读</span>}
          </h1>
        </div>
        {unread > 0 && (
          <Button variant="ghost" size="sm" className="gap-1.5" onClick={markAllRead}>
            <CheckCheck className="h-4 w-4" />
            全部标为已读
          </Button>
        )}
      </div>

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] overflow-hidden rounded-xl border bg-card md:grid-cols-[clamp(15rem,28%,22rem)_minmax(0,1fr)]">
        <section aria-label="消息列表" className={`min-w-0 overflow-y-auto md:border-r ${selected ? "hidden md:block" : ""}`}>
          <div className="sticky top-0 z-10 flex gap-1 border-b bg-card p-2">
            {[false, true].map(value => (
              <Button key={String(value)} size="sm" variant={unreadOnly === value ? "secondary" : "ghost"}
                aria-pressed={unreadOnly === value} onClick={() => setUnreadOnly(value)}>
                {value ? "未读" : "全部"}
              </Button>
            ))}
          </div>
          {loading ? <p className="p-4 text-sm text-muted-foreground">加载中…</p> : items.length ? (
            <ul className="divide-y">
              {items.map(item => (
                <li key={item.id}>
                  <Button variant={selected?.id === item.id ? "secondary" : "ghost"}
                    className="h-auto w-full justify-start gap-3 rounded-none px-4 py-3 text-left"
                    aria-current={selected?.id === item.id ? "true" : undefined} onClick={() => void openMessage(item)}>
                    <span className={`size-2 shrink-0 rounded-full ${item.read_at ? "" : "bg-primary"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.title}</span>
                      <span className="mt-1 flex justify-between gap-2 text-xs font-normal text-muted-foreground">
                        <span className="truncate">{item.app_name}</span>
                        <time className="shrink-0" dateTime={item.created_at}>{relativeTime(item.created_at)}</time>
                      </span>
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : <p className="p-4 text-sm text-muted-foreground">{unreadOnly ? "没有未读消息" : "暂无消息"}</p>}
          {cursor && <Button variant="ghost" className="m-2" onClick={loadMore} disabled={loadingMore}>加载更多</Button>}
        </section>
        <section aria-label="消息正文" className={`min-w-0 overflow-y-auto p-4 md:p-6 ${selected ? "" : "hidden md:block"}`}>
          {selected ? <>
            <Button variant="ghost" size="sm" className="mb-3 md:hidden" onClick={() => setSelected(null)}>返回消息列表</Button>
            <header className="flex items-start justify-between gap-3 border-b pb-4">
              <div className="min-w-0">
                <h2 className="break-words text-lg font-semibold">{selected.title}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {selected.app_owner}/{selected.app_name} · {relativeTime(selected.created_at)}
                  {selected.priority === "high" && " · 高优先级"}
                </p>
              </div>
              <Button variant="ghost" size="icon" aria-label="删除消息" onClick={() => void remove(selected.id)}><Trash2 className="size-4" /></Button>
            </header>
            <p className="my-5 max-w-[75ch] whitespace-pre-wrap break-words text-sm leading-relaxed">{selected.body || "此消息没有正文。"}</p>
            {selected.url && <Button asChild variant="outline"><a href={`/${selected.url.replace(/^\/+/, "")}`}>打开来源应用</a></Button>}
          </> : <div className="grid h-full place-content-center justify-items-center gap-3 text-sm text-muted-foreground">
            <BellOff className="size-6" />选择一条消息查看正文
          </div>}
        </section>
      </div>
    </div>
  );
}
