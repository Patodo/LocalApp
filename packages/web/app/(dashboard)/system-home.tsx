"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Clock, Code2, Plus, Rocket, Sparkles, Star, Terminal } from "lucide-react";
import { AppIcon } from "@/components/app-icon";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CreateApplicationDialog } from "@/components/development/create-application-dialog";
import { LocalDevelopmentDialog } from "@/components/local-development-guide";

interface UserData {
  id: string;
  name: string;
  displayName?: string | null;
}

interface AppItem {
  name: string;
  currentVersion: number;
  updatedAt: string;
}

interface FavoriteItem {
  pagePath: string;
  pageName: string | null;
  ownerName: string | null;
  createdAt: string;
}

interface RecentItem {
  pagePath: string;
  lastVisitedAt: string;
}

type LoadState<T> = {
  data: T[];
  loading: boolean;
  error: boolean;
};

function relativeTime(dateStr: string): string {
  const time = new Date(dateStr).getTime();
  if (Number.isNaN(time)) return "刚刚";

  const diff = Date.now() - time;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;

  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;

  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

async function loadList<T>(url: string): Promise<T[]> {
  const response = await fetch(url, { credentials: "include" });
  const body = await response.json();
  if (!response.ok || !body.success) {
    throw new Error(body.error || "请求失败");
  }
  return body.data ?? [];
}

function ListState({ loading, error, empty }: { loading: boolean; error: boolean; empty: string }) {
  return <p className="home-list-state" role={error ? "alert" : "status"}>{loading ? "加载中…" : error ? "暂时无法加载，请刷新后重试。" : empty}</p>;
}

export type SystemHomeSection = "welcome" | "launch" | "my-apps" | "recent" | "favorites" | "home-footer";

export function SystemHome({ user, block }: { user: UserData; block: SystemHomeSection }) {
  const [creating, setCreating] = useState(false);
  const [localGuide, setLocalGuide] = useState(false);
  const initial = {data: [],loading: true,error: false};
  const [apps, setApps] = useState<LoadState<AppItem>>(initial);
  const [favorites, setFavorites] = useState<LoadState<FavoriteItem>>(initial);
  const [recent, setRecent] = useState<LoadState<RecentItem>>(initial);
  useEffect(() => {
    if (block === "my-apps") loadList<AppItem>("/api/me/pages?limit=8").then(data=>setApps({data,loading:false,error:false})).catch(()=>setApps({data:[],loading:false,error:true}));
    if (block === "favorites") loadList<FavoriteItem>("/api/me/favorites?limit=100").then(data=>setFavorites({data,loading:false,error:false})).catch(()=>setFavorites({data:[],loading:false,error:true}));
    if (block === "recent") loadList<RecentItem>("/api/me/recent?limit=50").then(data=>setRecent({data,loading:false,error:false})).catch(()=>setRecent({data:[],loading:false,error:true}));
  }, [block]);
  const displayName=user.displayName || user.name || "朋友";
  const collections = [{kind:"recent",title:"最近访问",icon:Clock,href:"/my/recent",state:recent,items:recent.data.map(item=>({path:item.pagePath,name:item.pagePath.replace(/^\//,"").split("/").at(-1)||item.pagePath,owner:item.pagePath.replace(/^\//,"").split("/")[0],date:item.lastVisitedAt})),empty:"还没有访问记录。打开一个应用，它会出现在这里。"},{kind:"favorites",title:"收藏应用",icon:Star,href:"/my/favorites",state:favorites,items:favorites.data.map(item=>({path:item.pagePath,name:item.pageName||item.pagePath.replace(/^\//,"").split("/").at(-1)||item.pagePath,owner:item.ownerName||item.pagePath.replace(/^\//,"").split("/")[0],date:item.createdAt})),empty:"把常用应用加入收藏，下次更快找到。"}].filter(item => block === item.kind).map(({kind,title,icon:Icon,href,state,items,empty})=><section data-system-block={kind} key={title} className="home-collection"><div className="home-section-header"><h2><Icon size={17}/>{title}</h2><Button variant="ghost" size="sm" asChild><Link href={href}>查看全部<ArrowRight size={14}/></Link></Button></div>{state.loading||state.error||items.length===0?<ListState loading={state.loading} error={state.error} empty={empty}/>:<div className="home-collection-list" data-canvas-scroll tabIndex={0}>{items.map((item,index)=><Link key={item.path} prefetch={false} target="_blank" rel="noopener noreferrer" href={item.path.startsWith("/")?item.path:`/${item.path}`} className="home-collection-link">{kind === "favorites" && <span className="home-list-number">{index + 1}</span>}{kind === "recent" && <AppIcon owner={item.owner} name={item.name}/>}<div><span title={item.name}>{item.name}</span><small>{item.owner.startsWith("preview")?"开发预览":item.owner}</small></div><time>{relativeTime(item.date)}</time><ArrowUpRight size={14}/></Link>)}</div>}</section>);
  return <>
    <CreateApplicationDialog open={creating} onOpenChange={setCreating}/>
    <LocalDevelopmentDialog open={localGuide} onOpenChange={setLocalGuide}/>
    {(block === "welcome") && <header data-system-block="welcome" className="home-dashboard-header"><div><p>欢迎回来，{displayName}</p><h1>你的应用工作台</h1></div><div className="home-header-actions"><Button variant="ghost" onClick={()=>setLocalGuide(true)}><Terminal size={16}/>本地开发</Button><Button variant="outline" asChild><Link href="/my/apps">管理应用<ArrowUpRight size={15}/></Link></Button></div></header>}
    {(block === "launch") && <section data-system-block="launch" className="home-launch" aria-label="开始开发"><div className="home-launch-copy"><span className="home-launch-label"><Sparkles size={17}/>和 Agent 一起构建</span><h2>下一个想法，从这里开始。</h2><p>描述你想做的应用，边对话边预览，准备好就上线。</p><div className="home-hero-actions"><Button size="lg" onClick={()=>setCreating(true)}><Plus size={18}/>创建应用</Button><Button size="lg" variant="ghost" asChild><Link href="/market">逛逛应用市场<ArrowUpRight size={16}/></Link></Button></div></div><div className="home-launch-flow" aria-label="开发流程">{[{icon:Sparkles,title:"描述需求",text:"说清楚你想解决的问题"},{icon:Code2,title:"边看边改",text:"在应用中继续开发"},{icon:Rocket,title:"发布应用",text:"检查完成，分享给团队"}].map(({icon:Icon,title,text},i)=><div key={title}><span className="home-flow-number">{i+1}</span><div><strong>{title}</strong><p>{text}</p></div><Icon size={18}/></div>)}</div></section>}
    {(block === "my-apps") && <section data-system-block="my-apps" className="home-app-section" aria-label="我的应用"><div className="home-section-header"><h2>我的应用<Badge variant="secondary">{apps.loading ? "…" : apps.data.length}</Badge></h2><Button variant="ghost" size="sm" asChild><Link href="/my/apps">查看全部<ArrowRight size={14}/></Link></Button></div>
      {apps.loading || apps.error || apps.data.length===0 ? <div className="home-app-empty"><ListState loading={apps.loading} error={apps.error} empty="还没有应用。创建第一个，让 Agent 帮你实现想法。"/>{!apps.loading&&!apps.error&&<Button variant="outline" onClick={()=>setCreating(true)}><Plus size={16}/>创建第一个应用</Button>}</div> : <div className="home-app-grid">{apps.data.slice(0,8).map((app,i)=><Card key={app.name} className="home-app-card"><CardContent className="p-0"><Link aria-label={`打开 ${app.name}`} href={`/${user.name}/${app.name}`} prefetch={false} target="_blank" rel="noopener noreferrer" className="home-app-link"><span className="home-app-icon" data-color={i%4}><AppIcon owner={user.name} name={app.name}/></span><div><h3 title={app.name}>{app.name}</h3><p>v{app.currentVersion}<span>更新于 {relativeTime(app.updatedAt)}</span></p></div><ArrowUpRight size={17} className="home-app-arrow"/></Link></CardContent></Card>)}</div>}
    </section>}

    {block === "recent" || block === "favorites" ? collections : null}
    {(block === "home-footer") && <footer data-system-block="home-footer" className="home-footer"><span>你的模型，你的源码，你的应用。</span><Button variant="link" size="sm" onClick={()=>setLocalGuide(true)}>使用外部 Agent 开发<ArrowUpRight size={14}/></Button></footer>}
  </>;
}
