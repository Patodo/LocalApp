"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, Plus, Search, Settings } from "lucide-react";
import { AppIcon } from "@/components/app-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { CreateApplicationDialog } from "@/components/development/create-application-dialog";
import { SharedApps } from "@/components/app-settings/shared-apps";
import { toast } from "sonner";

interface PageInfo {
  userId: string;
  name: string;
  description?: string;
  currentVersion: number;
  currentAppVersion?: string;
  lifecycleStatus: "online" | "offline";
}

type ShadowApp = { id: string; name: string; owner: string; host: string };
type ShadowLibrary = { list(): Promise<ShadowApp[]>; open(id: string): Promise<void> };

function desktopShadows() {
  return (window as Window & { localAppShadows?: ShadowLibrary }).localAppShadows;
}

export default function ProfileApps() {
  const [creating, setCreating] = useState(false);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [shadows, setShadows] = useState<ShadowApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  useEffect(() => {
    const library = desktopShadows();
    if (library) void library.list().then(setShadows).catch(() => toast.error("加载影子应用失败"));
    fetch("/api/me/pages", { credentials: "include" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((response) => setPages(response.data))
      .catch(() => toast.error("加载应用失败"))
      .finally(() => setLoading(false));
  }, []);

  const query = search.trim().toLowerCase();
  const matches = (...fields: (string | undefined)[]) => fields.some(field => field?.toLowerCase().includes(query));
  const visible = pages.filter(page => matches(page.name, page.description, page.userId));
  const visibleShadows = shadows.filter(shadow => matches(shadow.name, shadow.owner, shadow.host));

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-bold">我的应用</h1>
      <Button onClick={() => setCreating(true)}><Plus/>创建应用</Button>
    </div>
    <CreateApplicationDialog open={creating} onOpenChange={setCreating}/>
    <div className="relative max-w-xs">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true"/>
      <Input type="search" className="pl-9" aria-label="搜索应用" placeholder="搜索应用名称或描述" value={search} onChange={event => setSearch(event.target.value)}/>
    </div>
    {loading ? <p role="status" className="text-sm text-muted-foreground">正在加载应用…</p> :
      !visible.length && !visibleShadows.length && <p className="rounded-lg border px-4 py-8 text-center text-sm text-muted-foreground">{query ? "我的应用中没有匹配结果" : "暂无应用"}</p>}
    {!loading && (visible.length > 0 || visibleShadows.length > 0) && <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
      {visible.map(page => {
        const label = page.lifecycleStatus === "online" ? "打开应用" : "查看下线页";
        const accessibleLabel = page.lifecycleStatus === "online" ? `打开 ${page.name}` : `查看 ${page.name} 下线页`;
        return <Card key={page.name} className="flex min-w-0 flex-col gap-3 p-4">
          <div className="flex min-w-0 items-start gap-3">
            <AppIcon owner={page.userId} name={page.name} className="!size-10 !text-sm" />
            <div className="min-w-0 flex-1">
              <h2 className="break-words text-base font-semibold">{page.name}</h2>
              <p className="mt-1 truncate text-xs text-muted-foreground">{page.userId}/{page.name}</p>
            </div>
            <Badge variant={page.lifecycleStatus === "online" ? "secondary" : "outline"} className="shrink-0">{page.lifecycleStatus === "online" ? "已上线" : "已下线"}</Badge>
          </div>
          {page.description && <p className="line-clamp-2 break-words text-sm text-muted-foreground" title={page.description}>{page.description}</p>}
          <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-3">
            <span className="mr-auto text-xs text-muted-foreground">版本 {page.currentAppVersion || page.currentVersion}</span>
            <Button asChild variant="ghost" size="sm"><Link href={`/my/apps/${encodeURIComponent(page.name)}/settings`} aria-label={`${page.name} 设置`}><Settings/>设置</Link></Button>
            <Button asChild variant="outline" size="sm"><Link href={`/${encodeURIComponent(page.userId)}/${encodeURIComponent(page.name)}/`} aria-label={accessibleLabel}><ExternalLink/>{label}</Link></Button>
          </div>
        </Card>;
      })}
      {visibleShadows.map(shadow => <Card key={shadow.id} className="flex min-w-0 flex-col gap-3 p-4">
        <div className="flex min-w-0 items-start gap-3">
          <AppIcon owner={shadow.owner} name={shadow.name} className="!size-10 !text-sm"/>
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-base font-semibold">{shadow.name}</h2>
            <p className="mt-1 truncate text-xs text-muted-foreground" title={`${shadow.owner}/${shadow.name} · ${shadow.host}`}>{shadow.owner}/{shadow.name} · {shadow.host}</p>
          </div>
          <Badge variant="secondary" className="shrink-0">影子</Badge>
        </div>
        <div className="mt-auto flex justify-end border-t pt-3">
          <Button variant="outline" size="sm" aria-label={`打开影子应用 ${shadow.name}`} onClick={() => void desktopShadows()?.open(shadow.id).catch(() => toast.error("打开影子应用失败"))}><ExternalLink/>打开应用</Button>
        </div>
      </Card>)}
    </div>}
    {!loading && <SharedApps query={query}/>}
  </div>;
}
