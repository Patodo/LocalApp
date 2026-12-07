import { Suspense } from "react";
import { AppSettingsRoute } from "./route-client";

export function generateStaticParams() {
  return [{ name: "placeholder" }];
}

export default function AppSettingsRoutePage() {
  return <Suspense fallback={<p className="text-muted-foreground">加载中...</p>}><AppSettingsRoute /></Suspense>;
}
