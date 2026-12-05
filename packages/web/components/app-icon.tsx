"use client";

import { useEffect, useState } from "react";
import { applicationPageIcon } from "../../dsh-app-platform/src/app-monogram.cjs";
import "./app-icon.css";

export const appIconPath = (owner: string, name: string) => `/api/app-icons/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
const signalKey = (owner: string, name: string) => `localapp:icon-changed:${appIconPath(owner, name)}`;

export function announceAppIconChange(owner: string, name: string) {
  const key = signalKey(owner, name);
  const revision = Date.now().toString(36);
  try { localStorage.setItem(key, revision); } catch { /* The current tab can still refresh. */ }
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: revision }));
}

export function useAppIconRevision(owner: string, name: string) {
  const [revision, setRevision] = useState("");
  const key = signalKey(owner, name);
  useEffect(() => {
    try { setRevision(localStorage.getItem(key) ?? ""); } catch { /* Storage is optional. */ }
    const listener = (event: StorageEvent) => {
      if (event.key === key) setRevision(event.newValue ?? "");
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  }, [key]);
  return revision;
}

export function AppIcon({ owner, name, remote, className }: { owner: string; name: string; remote?: boolean; className?: string }) {
  const revision = useAppIconRevision(owner, name);
  const source = remote ? `/remote/${encodeURIComponent(name)}/proxy/app-icon.svg` : `${appIconPath(owner, name)}?v=${revision}`;
  const [broken, setBroken] = useState("");
  const fallback = `data:image/svg+xml,${encodeURIComponent(applicationPageIcon(name, owner))}`;
  return <span className={`home-app-monogram ${className ?? ""}`} aria-hidden="true">
    <img alt="" src={fallback} draggable={false} />
    {broken !== source && <img key={source} alt="" src={source} loading="lazy" draggable={false} onError={() => setBroken(source)} />}
  </span>;
}
