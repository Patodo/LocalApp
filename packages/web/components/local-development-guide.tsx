"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Download, Terminal } from "lucide-react";
import { AgentStarterHint } from "@/components/agent-starter-hint";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import "@/app/(dashboard)/home.css";

interface CliVersionInfo {
  latest: string;
  min: string;
  versions: Record<string, { platforms: Record<string, string> }>;
}

type PlatformInfo = { os: string; arch: string; label: string };

const PLATFORM_LABELS: Record<string, string> = {
  "windows/x86_64": "Windows x64",
  "linux/x86_64": "Linux x64",
  "macos/aarch64": "macOS ARM",
  "macos/x86_64": "macOS x64",
};

export function LocalDevelopmentGuide() {
  const [copied, setCopied] = useState(false);
  const [availablePlatforms, setAvailablePlatforms] = useState<PlatformInfo[]>([]);
  const [step, setStep] = useState("0");
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const workflow = [
    { title: "安装", command: "npm install -g @patodo/localapp", text: "需要 Node.js 24+；一个包包含 CLI、Server 和平台插件。" },
    { title: "连接", command: `localapp login ${origin} --profile online --api-key <API_KEY>`, text: "连接当前平台，使用你的账户继续开发。" },
    { title: "开发", command: "localapp app pull --profile online --name my-app --directory ./my-app", text: "同步源码到本地，用你熟悉的 Agent 修改。" },
    { title: "上线", command: "localapp app push --profile online --directory ./my-app", text: "上传源码后，在应用内检查、预览并上线；上传不会自动发布。" },
  ];
  useEffect(() => {
    fetch("/api/cli/version").then(r => r.ok ? r.json() : null).then((v: CliVersionInfo | null) => {
      const platforms = v?.versions?.[v.latest]?.platforms;
      if (platforms) setAvailablePlatforms(Object.keys(platforms).map(key => ({ os: key.split("/")[0], arch: key.split("/")[1], label: PLATFORM_LABELS[key] || key })));
    }).catch(() => {});
  }, []);
  return <div className="home-local-guide">
    <div className="home-local-commands">
      <h2><Terminal size={18} /> 本地开发，仍然只需一个包</h2>
      <Tabs value={step} onValueChange={value => { setStep(value); setCopied(false); }}>
        <TabsList aria-label="本地开发流程">{workflow.map((item, i) => <TabsTrigger key={item.title} value={String(i)}>{item.title}</TabsTrigger>)}</TabsList>
        {workflow.map((item, i) => <TabsContent key={item.title} value={String(i)}>
          <p className="home-command-description">{item.text}</p>
          <div className="home-command"><code>{item.command}</code><Button size="icon" variant="ghost" aria-label="复制命令" onClick={async () => { try { await navigator.clipboard.writeText(item.command); setCopied(true); } catch { setCopied(false); } }}>{copied ? <Check size={16}/> : <Copy size={16}/>}</Button></div>
        </TabsContent>)}
      </Tabs>
      {availablePlatforms.length > 0 && <div className="home-downloads">{availablePlatforms.map(p => <Button size="sm" variant="ghost" asChild key={p.label}><a href={`/api/cli/download?os=${p.os}&arch=${p.arch}`}><Download size={14}/>{p.label}</a></Button>)}</div>}
    </div>
    <div className="home-agent-guide"><AgentStarterHint compact /></div>
  </div>;
}

export function LocalDevelopmentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-4xl"><DialogTitle>在自己的电脑上开发</DialogTitle><DialogDescription>下载托管源码，用熟悉的工具修改，再同步回平台。</DialogDescription><LocalDevelopmentGuide /></DialogContent></Dialog>;
}
