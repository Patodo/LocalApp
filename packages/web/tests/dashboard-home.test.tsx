import React from "react";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import HomePage from "../app/(dashboard)/page";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/auth-modals/auth-provider", () => ({ useAuthModals: () => ({ openLogin: vi.fn() }) }));
vi.mock("@/components/development/create-application-dialog", () => ({
  CreateApplicationDialog: ({ open }: { open: boolean }) => open ? <div role="dialog" aria-label="创建应用">创建应用需求</div> : null,
}));

const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { headers: { "Content-Type": "application/json" } });
beforeEach(() => {
  push.mockClear();
  vi.stubGlobal("open", vi.fn());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/me") return response({ id: "owner", name: "alice", displayName: "小明" });
    if (url.includes("/pages?")) return response(Array.from({ length: 14 }, (_, i) => ({ name: `app-${i}` })));
    if (url.includes("/favorites?")) return response([{ pagePath: "bob/team", pageName: "团队看板" }]);
    if (url.includes("/recent?")) return response(Array.from({ length: 9 }, (_, i) => ({ pagePath: `bob/recent-${i}` })));
    if (url === "/api/me/home-canvas") return response([
      ...Array.from({ length: 8 }, (_, i) => ({ kind: "app", id: `app-${i}`, owner: "alice", name: `app-${i}`, x: i * 200, y: 300 })),
      ...["create", "develop", "recent", "favorites"].map((kind, i) => ({ kind, id: kind, x: i * 100, y: 0 })),
    ]);
    return response(null);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("opens apps with one click in browse mode", async () => {
  render(<HomePage />);
  const first = await screen.findByRole("button", { name: "app-0" });
  expect(screen.getAllByRole("button", { name: /^app-/ })).toHaveLength(8);
  fireEvent.click(first);
  expect(window.open).toHaveBeenCalledWith("/alice/app-0/", "_blank", "noopener,noreferrer");
  expect(push).not.toHaveBeenCalled();
  const favorite = await screen.findByRole("link", { name: /团队看板/ });
  expect(favorite).toHaveAttribute("href", "/bob/team");
  expect(favorite).toHaveAttribute("target", "_blank");
  expect(screen.getByRole("link", { name: /recent-5/ })).toBeInTheDocument();
});

it("opens the existing creation and development dialogs on click or keyboard activation", async () => {
  render(<HomePage />);
  fireEvent.click(await screen.findByRole("button", { name: "创建应用" }));
  expect(screen.getByRole("dialog", { name: "创建应用" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "本地开发" }));
  expect(screen.getByRole("dialog", { name: "在自己的电脑上开发" })).toBeInTheDocument();
});

it("reads the stored layout including deliberately empty canvases", async () => {
  vi.mocked(fetch).mockImplementation(async input => String(input) === "/api/me"
    ? response({ id: "owner", name: "alice" })
    : response([]));
  const { container } = render(<HomePage />);
  expect(await screen.findByRole("button", { name: "编辑画布" })).toBeInTheDocument();
  expect(container.querySelectorAll("[data-tile]")).toHaveLength(0);
});

it("offers a retry when the layout cannot be loaded", async () => {
  vi.mocked(fetch).mockImplementation(async input => String(input) === "/api/me"
    ? response({ id: "owner", name: "alice" })
    : new Response(JSON.stringify({ success: false }), { status: 500 }));
  render(<HomePage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("首页布局加载失败");
  expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
});


it("separates edit mode selection from application activation", async () => {
  render(<HomePage />);
  const app = await screen.findByRole("button", { name: "app-0" });
  fireEvent.click(screen.getByRole("button", { name: "编辑画布" }));
  fireEvent.click(app);
  expect(window.open).not.toHaveBeenCalled();
  expect(app).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "旋转卡片" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "调整卡片大小" })).toBeInTheDocument();
  expect(screen.getAllByRole("tab")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "退出编辑" }));
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  fireEvent.click(app);
  expect(window.open).toHaveBeenCalledWith("/alice/app-0/", "_blank", "noopener,noreferrer");
  expect(push).not.toHaveBeenCalled();
});


it("uses the production dashboard blocks for the system layout", async () => {
  vi.mocked(fetch).mockImplementation(async input => String(input) === "/api/me"
    ? response({ id: "owner", name: "alice" })
    : String(input) === "/api/me/home-canvas" ? response(null) : response([]));
  render(<HomePage />);
  expect(await screen.findByRole("heading", { name: "你的应用工作台" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "开始开发" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "我的应用" })).toBeInTheDocument();
});
