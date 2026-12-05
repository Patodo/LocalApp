"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Message = { id: string; title: string; app_name: string; app_owner: string; created_at: string; body: string | null; read_at: string | null };

export function InboxPreview({ owner, app, inline = false }: { owner?: string; app?: string; inline?: boolean }) {
  const [rows, setRows] = useState<Message[]>();
  const [selected, setSelected] = useState<Message>();
  const [all, setAll] = useState(!app);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: "5" });
    if (!all && owner && app) {
      params.set("owner", owner);
      params.set("app", app);
    }
    fetch(`/api/inbox?${params}`, { signal: controller.signal })
      .then(response => response.json())
      .then(result => { if (!result.success) throw new Error(); setRows(result.data.items); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [all, app, owner]);
  async function read(item: Message) {
    setSelected(item);
    if (item.read_at) return;
    try {
      const response = await fetch(`/api/inbox/${encodeURIComponent(item.id)}`, { method: "PATCH" });
      const result = await response.json();
      if (result.success) {
        setRows(current => current?.map(row => row.id === item.id ? { ...row, read_at: result.data.read_at } : row));
        window.dispatchEvent(new Event("localapp:inbox-read"));
      }
    } catch {}
  }
  const visible = rows;
  return <section aria-label="收件箱" className="w-full min-w-0 p-2 text-sm">
    <div className="flex items-center justify-between gap-2 px-2">
      <strong>收件箱</strong><Button asChild variant="ghost" size="sm"><a href="/inbox">更多</a></Button>
    </div>
    {app && <div className="flex gap-1 px-2">
      <Button size="sm" variant={!all ? "secondary" : "ghost"} onClick={() => { setAll(false); setSelected(undefined); }}>当前应用</Button>
      <Button size="sm" variant={all ? "secondary" : "ghost"} onClick={() => { setAll(true); setSelected(undefined); }}>全部</Button>
    </div>}
    {selected ? <div className="px-2 py-1">
      <Button size="sm" variant="ghost" onClick={() => setSelected(undefined)}>返回列表</Button>
      <h3 className="my-2 break-words font-semibold">{selected.title}</h3>
      <p className="max-h-56 overflow-auto whitespace-pre-wrap break-words">{selected.body || "此消息没有正文。"}</p>
      <Button asChild size="sm" variant="ghost"><a href={`/inbox?message=${encodeURIComponent(selected.id)}`}>在收件箱打开</a></Button>
    </div> : visible?.length ? <ul className="mt-1 divide-y">
      {visible.map(item => <li key={item.id}>
        {inline ? <Button variant="ghost" className="w-full justify-start" onClick={() => void read(item)}>
          <span className="truncate">{!item.read_at && "• "}{item.title}</span>
        </Button> : <a className="flex items-center justify-between gap-2 rounded px-2 py-2 hover:bg-accent"
          href={`/inbox?message=${encodeURIComponent(item.id)}`}>
          <span className="min-w-0 truncate">{!item.read_at && "• "}{item.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{new Date(item.created_at).toLocaleDateString()}</span>
        </a>}
      </li>)}
    </ul> : <p className="px-2 py-3 text-muted-foreground">{failed ? "消息加载失败" : rows ? "暂无消息" : "加载中…"}</p>}
  </section>;
}
