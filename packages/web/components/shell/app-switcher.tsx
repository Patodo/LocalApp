"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import "@/public/home/app-switcher.css";
import type { CanvasApp } from "@/app/(dashboard)/home-canvas";

const HomeCanvas = dynamic(() => import("@/app/(dashboard)/home-canvas").then(module => module.HomeCanvas), { ssr: false });
type User = { id: string; name: string; displayName?: string | null };

export function AppSwitcher({ open, close, user, currentApp }: { open: boolean; close: () => void; user: User; currentApp: CanvasApp }) {
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!open) return;
    setOpened(true);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [open, close]);

  return <aside id="localapp-app-switcher" aria-label="应用切换画布" className="localapp-app-switcher"
    data-open={open} inert={!open} aria-hidden={!open}>
    <Button variant="outline" size="icon" className="localapp-switcher-close size-7" aria-label="关闭应用切换" onClick={close}><X size={16}/></Button>
    <div className="min-h-0 flex-1">{(open || opened) && <HomeCanvas key={user.id} user={user} switcher switcherOpen={open} currentApp={currentApp} />}</div>
  </aside>;
}
