"use client";

import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { AppIcon } from "@/components/app-icon";
import { Button } from "@/components/ui/button";
import { SourceDownloadButton } from "./source-download-button";

type SharedApp = { owner: string; name: string; description?: string; version: string };

export function SharedApps({ query = "" }: { query?: string }) {
  const [apps, setApps] = useState<SharedApp[]>([]);
  const [target, setTarget] = useState<SharedApp | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ failed: boolean; text: string }>();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/me/shared-apps", { credentials: "include", signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error || "加载共同开发的应用失败");
        setApps(result.data);
      }).catch(error => {
        if (!controller.signal.aborted) setFeedback({ failed: true, text: error.message });
      });
    return () => controller.abort();
  }, []);

  async function upload(app: SharedApp, file: File) {
    setBusy(true);
    setFeedback(undefined);
    try {
      const body = new FormData();
      body.append("package", file);
      const response = await fetch(`/api/me/shared-apps/${encodeURIComponent(app.owner)}/${encodeURIComponent(app.name)}/update`, {
        method: "POST", credentials: "include", body,
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || "更新失败");
      setApps(current => current.map(item => item === app ? { ...item, version: result.data.appVersion } : item));
      setFeedback({ failed: false, text: `${app.name} 已更新至 ${result.data.appVersion}` });
    } catch (error) {
      setFeedback({ failed: true, text: error instanceof Error ? error.message : "更新失败" });
    } finally {
      setBusy(false);
    }
  }

  const visible = apps.filter(app => `${app.owner}/${app.name} ${app.description ?? ""}`.toLowerCase().includes(query));
  if (!visible.length && !feedback) return null;
  return <section className="space-y-3">
    <h2 className="text-lg font-semibold">共同开发的应用</h2>
    {feedback && <p role={feedback.failed ? "alert" : "status"} className={feedback.failed ? "text-sm text-destructive" : "text-sm"}>{feedback.text}</p>}
    <input ref={input} type="file" accept=".localapp" hidden onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (target && file && !busy) void upload(target, file);
    }} />
    <ul className="divide-y rounded-lg border px-4">{visible.map(app => <li key={`${app.owner}/${app.name}`} className="flex items-center justify-between gap-3 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <AppIcon owner={app.owner} name={app.name} className="!size-10 !text-sm"/>
        <div className="min-w-0">
          <div className="break-words font-semibold">{app.name}</div>
          <p className="truncate text-xs text-muted-foreground">{app.owner}/{app.name} · {app.version}</p>
          {app.description && <p className="line-clamp-2 text-sm text-muted-foreground" title={app.description}>{app.description}</p>}
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <SourceDownloadButton owner={app.owner} name={app.name} />
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { setTarget(app); input.current?.click(); }}><Upload />上传新版本</Button>
      </div>
    </li>)}</ul>
  </section>;
}
