"use client";

import { useState } from "react";
import { Check, Copy, Terminal } from "lucide-react";
import { AgentStarterHint } from "@/components/agent-starter-hint";
import { CliDownloadLinks } from "@/components/cli-download-links";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import "@/app/(dashboard)/home.css";

export function LocalDevelopmentGuide() {
  const [copied, setCopied] = useState(false);
  const [step, setStep] = useState("0");
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const workflow = [
    { title: "安装", command: "npm install -g @patodo/localapp", text: "需要 Node.js 24+；一个包包含 CLI、Server 和平台插件。" },
    { title: "连接", command: `localapp login ${origin} --profile online --api-key <API_KEY>`, text: "连接当前平台，使用你的账户继续开发。" },
    { title: "开发", command: "localapp app pull --profile online --name my-app --directory ./my-app", text: "同步源码到本地，用你熟悉的 Agent 修改。" },
    { title: "上线", command: "localapp app push --profile online --directory ./my-app", text: "上传源码后，在应用内检查、预览并上线；上传不会自动发布。" },
  ];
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
      <CliDownloadLinks className="home-downloads" />
    </div>
    <div className="home-agent-guide"><AgentStarterHint compact /></div>
  </div>;
}

export function LocalDevelopmentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-4xl"><DialogTitle>在自己的电脑上开发</DialogTitle><DialogDescription>下载托管源码，用熟悉的工具修改，再同步回平台。</DialogDescription><LocalDevelopmentGuide /></DialogContent></Dialog>;
}
