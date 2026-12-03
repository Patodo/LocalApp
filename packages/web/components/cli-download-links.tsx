"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

interface CliRelease {
  schemaVersion: number;
  latest: string;
  assets: Array<{ kind: string; version: string; os: string; arch: string }>;
}

const PLATFORM_LABELS: Record<string, string> = {
  "windows/x86_64": "Windows x64",
  "linux/x86_64": "Linux x64",
  "macos/aarch64": "macOS ARM",
  "macos/x86_64": "macOS x64",
};

export function CliDownloadLinks({ className }: { className?: string }) {
  const [release, setRelease] = useState<CliRelease | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/cli/version", { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(value => { if (!controller.signal.aborted) setRelease(value); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  if (!release || !Array.isArray(release.assets)) return null;

  const assets = release.assets.filter(asset => asset.version === release.latest);
  const links = release.schemaVersion === 2 && assets.some(asset => asset.kind === "npm")
    ? [{ url: "/api/cli/download", label: "下载 npm 安装包" }]
    : assets.filter(asset => asset.kind === "cli").map(({ os, arch }) => ({
        url: `/api/cli/download?${new URLSearchParams({ os, arch })}`,
        label: `下载 ${PLATFORM_LABELS[`${os}/${arch}`] ?? `${os}/${arch}`}`,
      }));
  if (!links.length) return null;

  return <div className={className}>
    {links.map(({ url, label }) => <Button key={url} size="sm" variant="outline" className="select-none" asChild>
      <a href={url}><Download size={14} aria-hidden="true" />{label}</a>
    </Button>)}
  </div>;
}
