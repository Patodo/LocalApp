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
import { toast } from "sonner";

interface PageInfo {
  userId: string;
  name: string;
  description?: string;
  currentVersion: number;
  currentAppVersion?: string;
  lifecycleStatus: "online" | "offline";
  shared?: boolean;
}

type SharedApp = { owner: string; name: string; description?: string; version: string; lifecycleStatus?: PageInfo["lifecycleStatus"] };

type ShadowApp = { id: string; name: string; owner: string; host: string };
type ShadowLibrary = { list(): Promise<ShadowApp[]>; open(id: string): Promise<void> };

function desktopShadows() {
  return (window as Window & { localAppShadows?: ShadowLibrary }).localAppShadows;
}

export default function ProfileApps() {
  const [creating, setCreating] = useState(false);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [sharedPages, setSharedPages] = useState<PageInfo[]>([]);
  const [loadingShared, setLoadingShared] = useState(true);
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

  useEffect(() => {
    if (loading) return;
    const controller = new AbortController();
    fetch("/api/me/shared-apps", { credentials: "include", signal: controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error || "加载共同开发的应用失败");
        setSharedPages((result.data as SharedApp[]).map(app => ({
          userId: app.owner, name: app.name, description: app.description,
          currentVersion: 0, currentAppVersion: app.version, lifecycleStatus: app.lifecycleStatus ?? "online", shared: true,
        })));
      })
      .catch(error => { if (!controller.signal.aborted) toast.error(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoadingShared(false); });
    return () => controller.abort();
  }, [loading]);

  const query = search.trim().toLowerCase();
  const matches = (...fields: (string | undefined)[]) => fields.some(field => field?.toLowerCase().includes(query));
  const visible = [...pages, ...sharedPages].filter(page => matches(`${page.userId}/${page.name}`, page.description));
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
      !loadingShared && !visible.length && !visibleShadows.length && <p className="rounded-lg border px-4 py-8 text-center text-sm text-muted-foreground">{query ? "我的应用中没有匹配结果" : "暂无应用"}</p>}
    {!loading && (visible.length > 0 || visibleShadows.length > 0) && <div className="grid auto-rows-fr gap-3 lg:grid-cols-2 2xl:grid-cols-3">
      {visible.map(page => {
        const label = page.lifecycleStatus === "online" ? "打开应用" : "查看下线页";
        const appLabel = page.shared ? `${page.userId}/${page.name}` : page.name;
        const accessibleLabel = page.lifecycleStatus === "online" ? `打开 ${appLabel}` : `查看 ${appLabel} 下线页`;
        const version = page.currentAppVersion || page.currentVersion;
        const settingsHref = `/my/apps/${encodeURIComponent(page.name)}/settings${page.shared ? `?owner=${encodeURIComponent(page.userId)}` : ""}`;
        return <Card key={`${page.userId}/${page.name}`} className="flex min-w-0 flex-col gap-3 p-4">
          <div className="flex min-w-0 items-start gap-3">
            <AppIcon owner={page.userId} name={page.name} className="!size-10 !text-sm" />
            <div className="min-w-0 flex-1">
              <h2 className="break-words text-base font-semibold">{page.name}</h2>
              <p className="mt-1 truncate text-xs text-muted-foreground">{page.userId}/{page.name}</p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              {page.shared && <Badge variant="outline">共同开发</Badge>}
              <Badge variant={page.lifecycleStatus === "online" ? "secondary" : "outline"} className="shrink-0">{page.lifecycleStatus === "online" ? "已上线" : "已下线"}</Badge>
            </div>
          </div>
          {page.description && <p className="line-clamp-2 break-words text-sm text-muted-foreground" title={page.description}>{page.description}</p>}
          <div className="mt-auto flex items-center gap-2 border-t pt-3">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={`版本 ${version}`}>版本 {version}</span>
            <Button asChild variant="ghost" size="sm" className="shrink-0"><Link href={settingsHref} aria-label={`${appLabel} 设置`}><Settings/>设置</Link></Button>
            <Button asChild variant="outline" size="sm" className="shrink-0"><Link href={`/${encodeURIComponent(page.userId)}/${encodeURIComponent(page.name)}/`} aria-label={accessibleLabel}><ExternalLink/>{label}</Link></Button>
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
  </div>;
}
