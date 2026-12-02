"use client";

import { useEffect, useState } from "react";
import { BellRing, Pencil, Pin, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";

type Draft = { title: string; message: string; href: string; pinned: boolean };
type Notice = Draft & { id: number; publishedAt: string };
const empty: Draft = { title: "", message: "", href: "", pinned: false };
const api = "/api/admin/system-notices";
async function request(url: string, options?: RequestInit) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "操作失败");
  return body.data;
}

export default function SystemNoticesPage() {
  const [notices, setNotices] = useState<Notice[]>();
  const [loadError, setLoadError] = useState(false);
  const [editor, setEditor] = useState<(Draft & { id?: number }) | null>(null);
  const [deleting, setDeleting] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  async function load() {
    setLoadError(false);
    try { setNotices(await request(api)); } catch { setLoadError(true); }
  }
  useEffect(() => { void load(); }, []);
  async function mutate(url: string, options: RequestInit) {
    setBusy(true);
    try {
      await request(url, options);
      setEditor(null);
      setDeleting(null);
      await load();
      const key = "localapp:system-notices-changed";
      const version = Date.now().toString();
      try { localStorage.setItem(key, version); } catch { /* The next focus refreshes the feed. */ }
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: version }));
    } catch (error) { toast.error((error as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="mx-auto max-w-4xl space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="flex items-center gap-2 text-xl font-semibold"><BellRing size={20}/>系统通知</h1>
      <Button onClick={() => setEditor({ ...empty })}><Plus size={16}/>发布通知</Button>
    </header>
    {loadError ? <p role="alert" className="text-sm">通知加载失败。<Button variant="link" onClick={() => void load()}>重试</Button></p> :
      !notices ? <p role="status" className="text-sm text-muted-foreground">正在加载…</p> :
      !notices.length ? <p className="rounded-lg border p-5 text-sm text-muted-foreground">还没有系统通知。</p> :
      <ul className="divide-y rounded-lg border bg-card">
        {notices.map(notice => <li key={notice.id} className="flex items-start justify-between gap-3 p-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 break-all text-sm font-medium">
              <span className="shrink-0 tabular-nums text-muted-foreground">#{notice.id}</span>
              {notice.pinned && <Pin size={14} aria-label="已置顶"/>}{notice.title}
            </h2>
            {notice.message && <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{notice.message}</p>}
          </div>
          <div className="flex shrink-0 gap-1">
            <Button variant="ghost" size="icon" aria-label={`编辑通知 ${notice.id}`} onClick={() => setEditor(notice)}><Pencil size={15}/></Button>
            <Button variant="ghost" size="icon" aria-label={`移除通知 ${notice.id}`} onClick={() => setDeleting(notice)}><Trash2 size={15}/></Button>
          </div>
        </li>)}
      </ul>}
    <Dialog open={!!editor} onOpenChange={open => { if (!open && !busy) setEditor(null); }}>
      {editor && <DialogContent className="max-h-[85dvh] overflow-auto">
        <DialogTitle>{editor.id ? "编辑通知" : "发布通知"}</DialogTitle>
        <DialogDescription>通知会显示在所有登录用户的系统通知组件中。</DialogDescription>
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          const { id, title, message, href, pinned } = editor;
          void mutate(id ? api + "/" + id : api, {
            method: id ? "PUT" : "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title, message, href, pinned }),
          });
        }}>
          <label className="grid gap-1 text-sm">标题<Input aria-label="标题" required maxLength={120} value={editor.title} onChange={e => setEditor({ ...editor, title: e.target.value })}/></label>
          <label className="grid gap-1 text-sm">正文<Textarea aria-label="正文" maxLength={4000} value={editor.message} onChange={e => setEditor({ ...editor, message: e.target.value })}/></label>
          <label className="grid gap-1 text-sm">查看链接<Input aria-label="查看链接" maxLength={2048} placeholder="https://…" value={editor.href} onChange={e => setEditor({ ...editor, href: e.target.value })}/></label>
          <label className="flex items-center gap-2 text-sm"><Switch aria-label="置顶通知" checked={editor.pinned} onCheckedChange={pinned => setEditor({ ...editor, pinned })}/>置顶通知</label>
          <div className="flex justify-end"><Button type="submit" disabled={busy || !editor.title.trim()}>{editor.id ? "保存" : "发布"}</Button></div>
        </form>
      </DialogContent>}
    </Dialog>
    <Dialog open={!!deleting} onOpenChange={open => { if (!open && !busy) setDeleting(null); }}>
      <DialogContent>
        <DialogTitle>移除通知</DialogTitle><DialogDescription>{deleting?.title}</DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDeleting(null)} disabled={busy}>取消</Button>
          <Button variant="destructive" disabled={busy} onClick={() => deleting && void mutate(api + "/" + deleting.id, { method: "DELETE" })}>移除</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}
