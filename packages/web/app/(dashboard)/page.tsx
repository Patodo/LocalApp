"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, Code2, Database, Globe, Layers3, Plus, Rocket, ShieldCheck, Sparkles } from "lucide-react";
import { useAuthModals } from "@/components/auth-modals/auth-provider";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { LocalDevelopmentGuide } from "@/components/local-development-guide";
import { HomeCanvas } from "./home-canvas";
import "./home.css";

interface UserData {
  id: string;
  name: string;
  displayName?: string | null;
}

interface HomeStats {
  users: number;
  pages: number;
  schemas: number;
  deploys: number;
  monthDeploys: number;
}

function PublicHome() {
  const { openLogin } = useAuthModals();
  const [homeStats, setHomeStats] = useState<HomeStats | null>(null);
  useEffect(() => { fetch("/api/home/stats").then(r => r.json()).then(b => { if (b.success) setHomeStats(b.data); }).catch(() => {}); }, []);
  return <main className="home-public">
    <nav aria-label="首页导航" className="home-public-nav"><Link className="home-brand" href="/"><Layers3 size={25}/><span>LocalApp</span></Link><div className="flex items-center gap-3"><Button variant="ghost" asChild><Link href="/market">应用市场</Link></Button><Button variant="outline" onClick={() => openLogin()}>登录<ArrowRight size={16}/></Button></div></nav>
    <section className="home-public-hero">
      <div className="home-public-copy"><p className="home-intro">属于你的应用，与你一起成长</p><h1>把你的想法，<br/>变成每天用的应用。</h1><p className="home-lead">和 Agent 一起开发，边看边改。<br/>准备好之后，让团队直接打开使用。</p><div className="home-hero-actions"><Button size="lg" onClick={() => openLogin()}><Plus size={18}/>创建你的应用</Button><Button size="lg" variant="ghost" asChild><Link href="/market">探索应用市场<ArrowUpRight size={16}/></Link></Button></div><p className="home-small-note">使用自己的模型供应商，保留完整应用源码。</p></div>
      <div className="home-product-scene" aria-label="从需求到应用的开发流程"><div className="home-scene-header"><Layers3 size={18}/><span>你的下一个应用</span><Badge variant="secondary">开发预览</Badge></div><div className="home-scene-board"><h2>团队工作项</h2><div className="home-board-columns">{["待处理", "进行中", "已完成"].map((label, i) => <div key={label}><span>{label}<span className="home-board-count">{[3, 2, 5][i]}</span></span><div className="home-board-item"><span className="home-board-line"/><span className="home-board-line short"/><span className="home-board-dot"/></div>{i !== 1 && <div className="home-board-item quiet"><span className="home-board-line"/><span className="home-board-line short"/></div>}</div>)}</div></div><div className="home-scene-conversation"><Sparkles size={18}/><p>“做一个团队工作项看板。”<span>描述需求，和 Agent 一起把应用做出来。</span></p><span className="home-scene-send"><ArrowRight size={18}/></span></div><div className="home-scene-footer"><span><Code2 size={14}/>在线修改</span><span><Globe size={14}/>实时预览</span><span><Rocket size={14}/>一键上线</span></div></div>
    </section>
    <section className="home-benefits" aria-label="平台能力">{[{ icon: Code2, title: "源码在你手里", text: "在线开发，也能同步到本地。" }, { icon: Database, title: "专注应用本身", text: "账户、数据、文件和协作，由平台提供。" }, { icon: ShieldCheck, title: "每个人各有空间", text: "分别配置模型、工具和 Skills。" }].map(({icon: Icon,title,text})=><div key={title}><Icon size={21}/><div><h2>{title}</h2><p>{text}</p></div></div>)}</section>
    <section className="home-public-local" aria-label="本地开发"><LocalDevelopmentGuide /></section>
    <footer className="home-footer"><span>LocalApp · 从想法到应用</span><div className="home-public-stats">{[["已发布应用",homeStats?.pages],["平台成员",homeStats?.users]].map(([label,value])=><span key={label}><strong>{value == null ? "—" : new Intl.NumberFormat("zh-CN").format(Number(value))}</strong>{label}</span>)}</div><Link href="/starter.md">开发指南<ArrowUpRight size={14}/></Link></footer>
  </main>;
}

export default function HomePage() {
  const [user, setUser] = useState<UserData | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    fetch("/api/me", { credentials: "include" })
      .then((response) => response.json())
      .then((body) => {
        setUser(body.success && body.data ? body.data : null);
      })
      .catch(() => setUser(null))
      .finally(() => setCheckingSession(false));
  }, []);

  if (checkingSession) return null;
  if (!user) return <PublicHome />;
  return <HomeCanvas key={user.id} user={user} />;
}
