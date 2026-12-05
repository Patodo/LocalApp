"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Download, FolderCode, Settings2 } from "lucide-react";
import { Button } from "@localapp/ui/button";
import { Card, CardContent } from "@localapp/ui/card";
import { ChoiceSelect } from "@localapp/ui/choice-select";

type Project = { id: string; name: string; ownerId?: string; shared?: boolean };
type Provider = { id: string; name: string; model: string };

async function read(url: string, signal?: AbortSignal) {
  const response = await fetch(url, { credentials: "include", signal });
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.error || "加载失败");
  return result.data;
}

export function NativeDevelopmentEntry({ createAction }: { createAction?: ReactNode } = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [project, setProject] = useState("");
  const [provider, setProvider] = useState("");
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [retry, setRetry] = useState(0);
  const [workspace, setWorkspace] = useState<{ url: string; error?: string }>();
  const workspaceUrl = project && provider ? `/api/development/projects/${encodeURIComponent(project)}/native/${encodeURIComponent(provider)}/` : "";
  const selectedProject = projects.find(item => item.id === project);
  const workspaceStatus = workspace?.url === workspaceUrl ? workspace : undefined;

  useEffect(() => {
    if (!workspaceUrl) return;
    const controller = new AbortController();
    setWorkspace(undefined);
    void read(workspaceUrl + "status", controller.signal).then(() => {
      if (!controller.signal.aborted) setWorkspace({ url: workspaceUrl });
    }).catch(cause => {
      if (!controller.signal.aborted) setWorkspace({ url: workspaceUrl, error: cause instanceof Error ? cause.message : "工作区启动失败。" });
    });
    return () => controller.abort();
  }, [workspaceUrl, retry]);

  useEffect(() => {
    let active = true;
    void Promise.all([read("/api/development/projects"), read("/api/agent/settings")]).then(([projects, settings]) => {
      if (!active) return;
      setProjects(projects);
      setProviders(settings.providers);
      const requested = new URLSearchParams(window.location.search).get("projectId");
      setProject(projects.find((item: Project) => item.id === requested)?.id || projects[0]?.id || "");
      setProvider(settings.defaultProviderId || settings.providers[0]?.id || "");
      setReady(true);
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "加载开发工作区失败"); });
    return () => { active = false; };
  }, []);

  const create = createAction ?? <Button asChild><a href="/my/apps">创建应用</a></Button>;

  return <section className="flex min-h-0 flex-1 flex-col gap-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-bold tracking-tight">应用开发</h1>
      {ready && project && create}
    </header>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!ready && !error && <p role="status" className="text-sm text-muted-foreground">正在加载开发工作区…</p>}
    {ready && !project && <Card className="border-dashed shadow-none">
      <CardContent className="flex flex-col items-center gap-4 px-5 py-14 text-center">
        <FolderCode aria-hidden="true" className="size-10 rounded-lg bg-muted p-2 text-muted-foreground" />
        <div className="space-y-1">
          <h2 className="font-semibold">暂无源码项目</h2>
          <p className="text-sm text-muted-foreground">创建应用后，即可在这里选择项目和模型。</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          {provider ? create : <Button asChild><a href="/my/models">模型与 Agent</a></Button>}
          <Button asChild variant="outline"><a href="/my/apps">我的应用</a></Button>
        </div>
      </CardContent>
    </Card>}
    {ready && project && <div className="flex flex-wrap items-center gap-2">
      <ChoiceSelect label="开发应用" value={project} options={projects.map(item => ({ value: item.id, label: item.shared ? `${item.ownerId}/${item.name}` : item.name }))} onValueChange={setProject} />
      {selectedProject?.shared && selectedProject.ownerId && <Button variant="outline" size="sm" asChild>
        <a href={`/api/development/apps/${encodeURIComponent(selectedProject.ownerId)}/${encodeURIComponent(selectedProject.name)}/source.zip`} download>
          <Download />下载源码 ZIP
        </a>
      </Button>}
      {providers.length > 0 && <ChoiceSelect label="开发模型" value={provider} options={providers.map(item => ({ value: item.id, label: `${item.name} · ${item.model}` }))} onValueChange={setProvider} />}
    </div>}
    {ready && project && !provider && <Card className="shadow-none"><CardContent className="space-y-3 px-5 py-6">
      <p className="text-sm text-muted-foreground">配置开发模型后即可打开工作区。</p>
      <Button asChild variant="outline"><a href="/my/models"><Settings2 />模型与 Agent</a></Button>
    </CardContent></Card>}
    {workspaceUrl && (workspaceStatus?.error ? <Card className="shadow-none">
      <CardContent className="space-y-3 px-5 py-6">
        <div role="alert" className="space-y-1">
          <h2 className="font-semibold">开发工作区暂时无法打开</h2>
          <p className="text-sm text-muted-foreground">{workspaceStatus.error}</p>
        </div>
        <Button variant="outline" onClick={() => { setWorkspace(undefined); setRetry(value => value + 1); }}>重试</Button>
      </CardContent>
    </Card> : workspaceStatus ? <iframe key={workspaceUrl} title="原生应用开发工作区" className="min-h-[26rem] w-full flex-1 rounded-lg border"
      src={workspaceUrl} /> : <p role="status" className="text-sm text-muted-foreground">正在启动开发工作区…</p>)}
  </section>;
}
