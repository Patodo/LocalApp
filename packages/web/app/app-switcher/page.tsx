"use client";

import { useEffect, useState } from "react";
import { HomeCanvas, type CanvasApp } from "@/app/(dashboard)/home-canvas";

type User = { id: string; name: string; displayName?: string | null };

export default function AppSwitcherPage() {
  const [user, setUser] = useState<User | null>();
  const [currentApp, setCurrentApp] = useState<CanvasApp>();
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const name = params.get("remote");
    if (name) setCurrentApp({ owner: "remote", name, remote: true, title: (params.get("title") || name).slice(0, 120) });
    const syncOpen = () => setOpen(window.frameElement?.parentElement?.getAttribute("data-open") !== "false");
    const frame = window.frameElement?.parentElement;
    const observer = new MutationObserver(syncOpen);
    if (frame) observer.observe(frame, { attributes: true, attributeFilter: ["data-open"] });
    syncOpen();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/me", { signal: abort.signal })
      .then(response => response.json())
      .then(body => { if (!abort.signal.aborted) setUser(body.success ? body.data : null); })
      .catch(() => { if (!abort.signal.aborted) setUser(null); });
    return () => abort.abort();
  }, []);
  return <main className="h-dvh overflow-hidden">
    {user ? <HomeCanvas key={user.id} user={user} switcher switcherOpen={open} currentApp={currentApp} /> :
      <p className="p-4 text-sm text-muted-foreground" role="status">{user === null ? "请登录后使用应用切换。" : "正在加载画布…"}</p>}
  </main>;
}
