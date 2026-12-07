"use client";

import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function SharedAppUpdate({ owner, name, onUpdated }: { owner: string; name: string; onUpdated: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    setBusy(true);
    try {
      const body = new FormData();
      body.append("package", file);
      const response = await fetch(`/api/me/shared-apps/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/update`, {
        method: "POST", credentials: "include", body,
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || "更新失败");
      toast.success(`${name} 已更新至 ${result.data.appVersion}`);
      await onUpdated();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新失败");
    } finally {
      setBusy(false);
    }
  }

  return <>
    <input ref={input} type="file" accept=".localapp" hidden onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file && !busy) void upload(file);
    }} />
    <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}><Upload />上传新版本</Button>
  </>;
}
