"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { AppSettingsPage } from "@/components/app-settings/app-settings-page";

export function AppSettingsRoute() {
  const parts = usePathname().split("/").filter(Boolean);
  const name = decodeURIComponent(parts[2] || "");
  const owner = useSearchParams().get("owner") ?? undefined;
  return <AppSettingsPage key={JSON.stringify([owner, name])} name={name} owner={owner} />;
}
