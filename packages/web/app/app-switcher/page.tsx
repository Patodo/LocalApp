"use client";

import { useEffect, useState } from "react";
import { HomeCanvas } from "@/app/(dashboard)/home-canvas";

type User = { id: string; name: string; displayName?: string | null };

export default function AppSwitcherPage() {
  const [user, setUser] = useState<User | null>();
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/me", { signal: abort.signal })
      .then(response => response.json())
      .then(body => { if (!abort.signal.aborted) setUser(body.success ? body.data : null); })
      .catch(() => { if (!abort.signal.aborted) setUser(null); });
    return () => abort.abort();
  }, []);
  return <main className="h-dvh overflow-hidden">
    {user ? <HomeCanvas key={user.id} user={user} switcher /> :
      <p className="p-4 text-sm text-muted-foreground" role="status">{user === null ? "请登录后使用应用切换。" : "正在加载画布…"}</p>}
  </main>;
}
