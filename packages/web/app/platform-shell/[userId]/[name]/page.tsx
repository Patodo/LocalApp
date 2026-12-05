import type { Metadata } from "next";
import { Suspense } from "react";
import { PlatformShellClient } from "./client";

// The server adds the application favicon when it serves this shell.
export const metadata: Metadata = { icons: null };

export function generateStaticParams() {
  return [{ userId: "placeholder", name: "placeholder" }];
}

export default function PlatformShellPage() {
  return (
    <Suspense fallback={null}>
      <PlatformShellClient />
    </Suspense>
  );
}
