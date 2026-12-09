"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { ArrowUpRight, ChevronLeft, ChevronRight, Info, LayoutGrid, Search, Star, TrendingUp, UserRound } from "lucide-react";
import { useAuthModals } from "@/components/auth-modals/auth-provider";
import { AppIcon } from "@/components/app-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import "./market.css";

interface Application { userId: string; authorName?: string; name: string; description: string; currentVersion: number }
interface Category { id: string; name: string; total: number }
interface MarketResult { apps: Application[]; total: number; featured?: (Application & { visits: number })[]; folders?: Category[] }

const appKey = (app: Application) => `${app.userId}/${app.name}`;
const appUrl = (app: Application) => `/${encodeURIComponent(app.userId)}/${encodeURIComponent(app.name)}/`;
const pageSize = 24;

const visitNumber = new Intl.NumberFormat("zh-CN");
const HomeCanvas = dynamic(() => import("../home-canvas").then(module => module.HomeCanvas), { ssr: false });
interface CanvasUser { id: string; name: string; displayName?: string | null }


function AuthorBadge({ name }: { name: string }) {
  return <Badge variant="outline" className="market-author-badge rounded-full" title={`作者 ${name}`}>
    <UserRound size={12} aria-hidden="true" />
    <span>作者 {name}</span>
  </Badge>;
}

function MarketApp({ app, rank }: { app: Application; rank?: { position: number; visits: number } }) {
  const { openLogin } = useAuthModals();
  const author = app.authorName || app.userId;
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const nextSurface = useRef(false);
  const [canvasUser, setCanvasUser] = useState<CanvasUser>();
  const [checking, setChecking] = useState(false);
  const [favorite, setFavorite] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  async function toggleFavorite() {
    setSaving(true);
    setMessage("");
    try {
      const response = favorite
        ? await fetch(`/api/favorites/${encodeURIComponent(appKey(app))}`, { method: "DELETE" })
        : await fetch("/api/favorites", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pagePath: appKey(app), pageName: app.name, ownerName: app.userId }),
        });
      if (response.status === 401) { setMessage("请登录后收藏应用。"); return; }
      if (!response.ok || !(await response.json()).success) throw new Error();
      setFavorite(!favorite);
    } catch { setMessage("收藏更新失败，请重试。"); }
    finally { setSaving(false); }
  }

  async function addToCanvas() {
    setChecking(true);
    setMessage("");
    setCanvasUser(undefined);
    setOpen(true);
    try {
      const response = await fetch("/api/me", { credentials: "include" });
      const result = await response.json();
      if (response.status === 401 || (response.ok && !result.data)) {
        setOpen(false);
        openLogin();
        return;
      }
      if (!response.ok || !result.success) throw new Error();
      setCanvasUser(result.data);
    } catch { setMessage("无法加载画布，请重试。"); }
    finally { setChecking(false); }
  }

  function openDetails() {
    setCanvasUser(undefined);
    setMessage("");
    setOpen(true);
    fetch(`/api/favorites/check?pagePath=${encodeURIComponent(appKey(app))}`)
      .then(response => response.json()).then(result => {
        if (result.success) setFavorite(result.data.favorited);
      }).catch(() => {});
  }

  return <article className={rank ? "market-app market-app-ranked" : "market-app"}>
    <Button ref={trigger} variant="ghost" className="market-app-link" aria-label={`${app.name} 操作`}
      aria-haspopup="menu" aria-expanded={!!menu} onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        nextSurface.current = false;
        setMenu(event.detail ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom });
      }}>
      {rank && <span className="market-rank">{rank.position}</span>}
      <AppIcon owner={app.userId} name={app.name} className="market-app-icon" />
      <span className="min-w-0">
        <span className="block truncate font-semibold" title={app.name}>{app.name}</span>
        <AuthorBadge name={author} />
        {app.description && <span className="block truncate text-xs text-muted-foreground">{app.description}</span>}
      </span>
      {rank && <span className="market-visit-count">{visitNumber.format(rank.visits)} 次</span>}
    </Button>
    <DropdownMenu open={!!menu} modal={false} onOpenChange={next => { if (!next) setMenu(undefined); }}>
      {menu && createPortal(<DropdownMenuTrigger tabIndex={-1} aria-label={`${app.name} 操作`} aria-hidden="true"
        className="market-menu-anchor" style={{ left: menu.x, top: menu.y }} />, document.body)}
      <DropdownMenuContent aria-labelledby={undefined} aria-label={`${app.name} 操作`} align="start" sideOffset={2} collisionPadding={8}
        className="market-action-menu"
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (!nextSurface.current) trigger.current?.focus();
        }}>
        <DropdownMenuLabel className="market-action-title">{app.name}<span className="market-action-author"><AuthorBadge name={author} /></span></DropdownMenuLabel>
        <DropdownMenuItem asChild><Link href={appUrl(app)} target="_blank" rel="noopener noreferrer" draggable={false}><ArrowUpRight size={16} />打开应用</Link></DropdownMenuItem>
        <DropdownMenuItem onSelect={() => { nextSurface.current = true; void addToCanvas(); }}><LayoutGrid size={16} />添加到画布</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => { nextSurface.current = true; openDetails(); }}><Info size={16} />详情</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent closeLabel="关闭应用详情" onCloseAutoFocus={event => { event.preventDefault(); if (trigger.current && document.activeElement === document.body) trigger.current.focus(); }}
        className="market-drawer left-auto right-0 top-0 h-dvh w-full max-w-md translate-x-0 translate-y-0 rounded-none p-0"
        data-canvas={!!canvasUser}>
        <div className="market-drawer-header">
          <AppIcon owner={app.userId} name={app.name} className="market-app-icon" />
          <div className="min-w-0">
            <DialogTitle className="break-words text-lg font-semibold">{app.name}</DialogTitle>
            <DialogDescription asChild>
              <div className="market-drawer-meta text-xs text-muted-foreground">
                {canvasUser || checking ? "首页画布" : <><AuthorBadge name={author} /><span>版本 {app.currentVersion}</span></>}
              </div>
            </DialogDescription>
          </div>
        </div>
        {canvasUser ? <div className="market-drawer-canvas">
          <HomeCanvas user={canvasUser} switcher currentApp={{ owner: app.userId, name: app.name }} addCurrentAppOnOpen />
        </div> : <div className="market-drawer-body">
          {checking ? <p role="status" className="text-sm text-muted-foreground">正在加载画布…</p> : <>
            {app.description && <p className="whitespace-pre-wrap break-words text-sm">{app.description}</p>}
            <div><Button variant="outline" disabled={saving} onClick={toggleFavorite}><Star />{favorite ? "取消收藏" : "收藏应用"}</Button></div>
          </>}
          {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
        </div>}
      </DialogContent>
    </Dialog>
  </article>;
}

export default function ApplicationMarket() {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<MarketResult>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState("discover");
  const [categories, setCategories] = useState<Category[]>([]);
  const activeTab = query.trim() ? "all" : tab;
  const tabList = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = tabList.current;
    const active = list?.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
    if (!list || !active) return;
    const position = () => {
      list.style.setProperty("--indicator-x", `${active.offsetLeft}px`);
      list.style.setProperty("--indicator-width", `${active.offsetWidth}px`);
    };
    position();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(position);
    observer.observe(list);
    observer.observe(active);
    return () => observer.disconnect();
  }, [activeTab, categories]);


  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query, page: String(page), limit: String(pageSize) });
      if (activeTab === "discover") params.set("discover", "1");
      else if (activeTab !== "all") params.set("folder", activeTab);
      fetchMarket(params, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        if (data.folders) setCategories(data.folders);
        setResult(data);
      }).catch(() => {
        if (!controller.signal.aborted) setError(true);
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, query.trim() ? 200 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, page, retry, activeTab]);

  const featured = result?.featured ?? [];
  const collectionTitle = query.trim() ? "搜索结果" : categories.find(category => category.id === activeTab)?.name ?? "全部应用";
  function changeQuery(value: string) { setQuery(value); setPage(1); }
  return <main className="market-page">
    <header className="market-header">
      <h1 className="market-wordmark">LocalApp</h1>
      <div className="market-search">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" />
        <Input aria-label="搜索应用" placeholder="搜索应用名称、说明或发布者…" className="h-10 pl-9"
          value={query} onChange={event => changeQuery(event.target.value)} />
      </div>
    </header>
    <Tabs value={activeTab} onValueChange={value => { setTab(value); setQuery(""); setPage(1); }}>
      <TabsList ref={tabList} aria-label="应用分类" className="market-category-tabs">
        <TabsTrigger value="discover">精选</TabsTrigger>
        <TabsTrigger value="all">全部应用</TabsTrigger>
        {categories.map(category => <TabsTrigger key={category.id} value={category.id}>{category.name}</TabsTrigger>)}
      </TabsList>
      <TabsContent value={activeTab} className="market-category-content">
        {activeTab === "discover" && !loading && !error && <section className="market-chart market-reveal" aria-labelledby="market-featured">
          <div className="market-chart-header">
            <TrendingUp className="size-5" aria-hidden="true" />
            <h2 id="market-featured">访问排行</h2>
            <span>近 30 天</span>
          </div>
          {featured.length > 0
            ? <div className="market-chart-grid">{featured.map((app, index) =>
              <MarketApp key={appKey(app)} app={app} rank={{ position: index + 1, visits: app.visits }} />)}</div>
            : <p className="market-chart-empty">近 30 天暂无应用访问记录。</p>}
        </section>}
        <section className={loading ? undefined : "market-reveal"} aria-labelledby="market-collection-title">
          <div className="mb-3 flex items-baseline gap-3">
            <h2 id="market-collection-title" className="text-lg font-semibold">{collectionTitle}</h2>
            {!loading && !error && result && <span className="text-sm text-muted-foreground">{result.total} 个</span>}
          </div>
          {loading ? <p role="status" className="market-state">正在加载应用…</p>
            : error ? <div className="market-state"><p role="alert">应用加载失败，请重试。</p><Button variant="outline" onClick={() => setRetry(value => value + 1)}>重试</Button></div>
            : result?.apps.length ? <>
              <AppGrid apps={result.apps} />
              <Pagination page={page} total={result.total} change={setPage} />
            </> : <div className="market-state">
              <p>{query.trim() ? "没有找到匹配的应用" : "暂无可访问的应用"}</p>
              {query.trim() && <Button variant="outline" onClick={() => changeQuery("")}>清空搜索</Button>}
            </div>}
        </section>
      </TabsContent>
    </Tabs>
  </main>;
}

async function fetchMarket(params: URLSearchParams, signal: AbortSignal): Promise<MarketResult> {
  const response = await fetch(`/api/market/apps?${params}`, { credentials: "include", signal });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error("应用加载失败");
  return result.data;
}

function AppGrid({ apps }: { apps: Application[] }) {
  return <div className="market-app-grid">{apps.map(app => <MarketApp key={appKey(app)} app={app} />)}</div>;
}

function Pagination({ page, total, change }: { page: number; total: number; change: (page: number) => void }) {
  const pages = Math.ceil(total / pageSize);
  if (pages < 2) return null;
  return <nav aria-label="应用分页" className="mt-5 flex items-center justify-center gap-4">
    <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => change(page - 1)}><ChevronLeft />上一页</Button>
    <span className="text-sm text-muted-foreground">{page} / {pages}</span>
    <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => change(page + 1)}>下一页<ChevronRight /></Button>
  </nav>;
}
