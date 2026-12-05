"use client";

import { useState, useEffect, useCallback } from "react";
import { Bell } from "lucide-react";
import { InboxPreview } from "./inbox-preview";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { useAuthModals } from "@/components/auth-modals/auth-provider";

interface PageMeta { notify?: { enabled?: boolean } }
interface UserData { id: string; name: string }

interface Props {
  pagePath: string;
  pageName: string;
  ownerName: string;
  user: UserData | null;
  meta: PageMeta | null;
}

type Level = "all" | "important" | "muted";
const LEVEL_LABEL: Record<Level, string> = {
  all: "全部",
  important: "仅重要",
  muted: "静音",
};

export function NotificationBell({ pageName, ownerName, user, meta }: Props) {
  const { openLogin } = useAuthModals();
  const [level, setLevel] = useState<Level | null>(null);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);

  const enabled = meta?.notify?.enabled === true;

  // 拉取订阅状态 + 未读数
  const fetchState = useCallback(async () => {
    if (!user) {
      setLevel(null);
      setUnread(0);
      return;
    }
    try {
      const [statusRes, unreadRes] = await Promise.all([
        enabled ? fetch(`/api/subscriptions/${ownerName}/${pageName}/status`, { credentials: "include" }).then((r) => r.json()).catch(() => null) : null,
        fetch(`/api/inbox/unread-count`, { credentials: "include" }).then((r) => r.json()),
      ]);
      if (statusRes?.success) setLevel(statusRes.data?.level ?? null);
      if (unreadRes.success) setUnread(unreadRes.data?.count ?? 0);
    } catch {}
  }, [user, ownerName, pageName, enabled]);

  useEffect(() => {
    fetchState();
    window.addEventListener("localapp:inbox-read", fetchState);
    return () => window.removeEventListener("localapp:inbox-read", fetchState);
  }, [fetchState]);

  const subscribe = async (newLevel: Level) => {
    if (!user) { openLogin(); return; }
    try {
      const res = await fetch("/api/subscriptions", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_owner: ownerName, app_name: pageName, level: newLevel }),
      });
      const d = await res.json();
      if (d.success) setLevel(newLevel);
    } catch {}
    setOpen(false);
  };

  const unsubscribe = async () => {
    try {
      const res = await fetch(`/api/subscriptions/${ownerName}/${pageName}`, {
        method: "DELETE",
        credentials: "include",
      });
      const d = await res.json();
      if (d.success) setLevel(null);
    } catch {}
    setOpen(false);
  };

  if (!enabled && !user) return null;
  return <Popover open={open} onOpenChange={(next: boolean) => {
    if (next && !user) { openLogin(); return; }
    setOpen(next);
    if (next) void fetchState();
  }}>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="icon" className="relative h-7 w-7" aria-label="收件箱">
        <Bell className="size-4" />
        {unread > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-destructive px-1 text-[10px] text-white">{unread > 99 ? "99+" : unread}</span>}
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="w-80 max-w-[calc(100vw-1.5rem)] p-0">
      <InboxPreview owner={ownerName} app={pageName} inline />
      {enabled && <details className="border-t px-4 py-2 text-sm">
        <summary className="cursor-pointer">订阅设置{level && ` · ${LEVEL_LABEL[level]}`}</summary>
        <div className="mt-2 flex flex-wrap gap-1">
          {(["all", "important", "muted"] as const).map(value => <Button key={value} size="sm"
            variant={level === value ? "secondary" : "ghost"} onClick={() => void subscribe(value)}>{LEVEL_LABEL[value]}</Button>)}
          {level && <Button size="sm" variant="ghost" onClick={() => void unsubscribe()}>取消订阅</Button>}
        </div>
      </details>}
    </PopoverContent>
  </Popover>;
}
