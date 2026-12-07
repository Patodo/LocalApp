"use client";

import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { appIconPath, useAppIconRevision, announceAppIconChange } from "@/components/app-icon";

type Source = "platform" | "application";
type State = { preferred: Source; hasPlatform: boolean; hasApplication: boolean };

export function AppIconSettings({ owner, name, shared }: { owner: string; name: string; shared?: boolean }) {
  const api = `/api/me/pages/${encodeURIComponent(name)}/icon${shared ? `?owner=${encodeURIComponent(owner)}` : ""}`;
  const [state, setState] = useState<State>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const revision = useAppIconRevision(owner, name);

  async function call(options?: RequestInit) {
    const response = await fetch(api, options);
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || "图标设置请求失败");
    return response.json();
  }

  async function load() {
    setFailed(false);
    try { setState((await call()).data); }
    catch { setFailed(true); }
  }

  useEffect(() => { void load(); }, [api, revision]);

  async function save(options: RequestInit, message: string) {
    setBusy(true);
    try {
      await call(options);
      announceAppIconChange(owner, name);
      toast.success(message);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="max-w-2xl space-y-3 rounded-lg border p-4" aria-label="应用图标">
    <h2 className="text-sm font-semibold">应用图标</h2>
    {failed ? <Button variant="outline" size="sm" onClick={() => void load()}>重新加载图标设置</Button> :
      !state ? <p role="status" className="text-sm text-muted-foreground">正在加载图标设置…</p> : <>
        <div className="grid grid-cols-2 gap-3">
          {(["platform", "application"] as const).map(source => {
            const present = source === "platform" ? state.hasPlatform : state.hasApplication;
            return <div key={source} className="flex min-w-0 items-center gap-2 rounded-md border p-2.5">
              {present ? <img className="size-8 shrink-0 rounded object-contain" alt="" src={`${appIconPath(owner, name)}?source=${source}&v=${revision}`}/> :
                <span className="size-8 shrink-0 rounded bg-muted" aria-hidden="true"/>}
              <span className="min-w-0 text-sm">{source === "platform" ? "平台上传" : "应用自带"}<small className="block text-muted-foreground">{present ? "已设置" : "未设置"}</small></span>
            </div>;
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => input.current?.click()} disabled={busy}>
            <Upload size={15}/>{state.hasPlatform ? "更换图标" : "上传图标"}
          </Button>
          <input hidden ref={input} type="file" aria-label="选择应用图标" accept="image/png,image/jpeg,image/webp"
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (!file) return;
              if (file.size > 1024 * 1024) { toast.error("图标不能超过 1 MB"); return; }
              const form = new FormData();
              form.set("icon", file);
              void save({ method: "POST", body: form }, "图标已保存");
            }}/>
          <span className="text-xs text-muted-foreground">PNG、JPEG 或 WebP，最多 1 MB</span>
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="优先使用的图标">
          <span className="text-sm">优先使用</span>
          {(["platform", "application"] as const).map(source =>
            <Button type="button" key={source} size="sm" variant={state.preferred === source ? "secondary" : "ghost"}
              aria-pressed={state.preferred === source} disabled={busy || state.preferred === source}
              onClick={() => void save({
                method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preferred: source }),
              }, "图标来源已保存")}>{source === "platform" ? "平台上传" : "应用自带"}</Button>)}
          <span className="text-xs text-muted-foreground">仅有一个来源时自动使用该图标。</span>
        </div>
      </>}
  </section>;
}
