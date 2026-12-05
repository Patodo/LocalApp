"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function SourceDownloadButton({ owner, name }: { owner: string; name: string }) {
  const [downloading, setDownloading] = useState(false);
  async function download() {
    setDownloading(true);
    try {
      const application = `${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
      const response = await fetch(`/api/development/apps/${application}/source.zip`, { credentials: "include" });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || "下载源码失败");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${name}-source.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "下载源码失败");
    } finally {
      setDownloading(false);
    }
  }

  return <Button variant="outline" size="sm" disabled={downloading} onClick={() => void download()}>
    <Download />{downloading ? "正在下载…" : "下载源码 ZIP"}
  </Button>;
}
