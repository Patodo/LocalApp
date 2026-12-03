import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { HarnessAgent } from "@localapp/sdk-agent/harness-client";
import { AppConversationDock } from "./app-conversation-dock";
beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => ({ok:true,json:async()=>({success:true,data:{enabled:true,identities:[{id:"user"},{id:"developer"}]}})}))));
const { developerMount, developerLoad } = vi.hoisted(() => ({ developerMount: vi.fn(), developerLoad: vi.fn() }));
vi.mock("./development-page", () => { developerLoad(); return { DevelopmentPage: (props: any) => { developerMount(props); return <div>开发者控制器</div>; } }; });
vi.mock("./dsh-view", () => ({ DshMessages: () => null, DshMarkdown: () => null, DshDiff: () => null, DshTerminal: () => null }));

it("gives ordinary users the shared chat without mounting development APIs", async () => {
  HTMLElement.prototype.scrollTo = vi.fn();
  developerMount.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json({ success: true, data:
    url.includes("/conversation?") ? { sessionId: "session", hasHistory: true } : { enabled: true, identities: [{ id: "user" }] },
  })));
  const agent = {
    appId: "owner/app", sessionId: "previous-session", providerId: undefined,
    state: { messages: [], interactions: [], isStreaming: false },
    settings: vi.fn(async () => ({ providers: [{ id: "model", name: "我的模型", model: "test" }], defaultProviderId: "model" })),
    listSessions: vi.fn(async () => []), subscribe: vi.fn(() => () => {}), startBackgroundEvents: vi.fn(),
    setApplicationConversation: vi.fn((id: string) => { agent.sessionId = id; }),
    connectNativeSession: vi.fn(async (sessionId: string) => { agent.sessionId = sessionId; return {}; }),
    selectSession: vi.fn(async () => {}),
  };
  const onSend = vi.fn(async () => {});
  render(<AppConversationDock application={{ owner: "owner", name: "app" }} isOwner={false} agent={agent as unknown as HarnessAgent} onSend={onSend} />);
  const frame=await screen.findByTitle("原生应用用户对话") as HTMLIFrameElement;
  await waitFor(() => expect(screen.getByLabelText("对话模型")).toHaveTextContent("我的模型 · test"));
  expect(screen.queryByLabelText("切换对话身份")).toBeNull();
  expect(screen.queryByLabelText("打开完整开发页")).toBeNull();
  fireEvent.change(screen.getByLabelText("应用对话消息"), { target: { value: "添加工作项" } });
  const send=screen.getByLabelText("发送对话消息");
  const clear=screen.getByRole("button", {name:"清空对话"});
  expect(screen.queryByLabelText("切换历史对话")).toBeNull();
  fireEvent.click(send);
  expect(send).toBeDisabled();
  expect(clear).toBeDisabled();
  expect(onSend).not.toHaveBeenCalled();
  expect(screen.getByLabelText("应用对话消息")).toHaveValue("添加工作项");
  const target=frame.contentWindow!;
  const post=vi.spyOn(target,"postMessage");
  const select = (sessionId: string, running = false) => fireEvent(window,new MessageEvent("message",{source:target,origin:window.location.origin,data:{
    type:"localapp:native-selection",state:{sessionId, title:"应用对话", running},
  }}));
  select("session");
  select("session");
  expect(agent.selectSession).not.toHaveBeenCalled();
  await waitFor(()=>expect(post).toHaveBeenCalledWith(expect.objectContaining({type:"localapp:native-composer",sessionId:"session",prompt:"添加工作项"}),window.location.origin));
  const sent=post.mock.calls.find(([value])=>value.type==="localapp:native-composer")![0];
  fireEvent(window,new MessageEvent("message",{source:target,origin:window.location.origin,data:{type:"localapp:native-composer-result",requestId:sent.requestId}}));
  await waitFor(()=>expect(screen.getByLabelText("应用对话消息")).toHaveValue(""));
  expect(clear).toBeEnabled();
  select("session", true);
  select("session");
  expect(agent.selectSession).not.toHaveBeenCalled();
  const draft = screen.getByLabelText("应用对话消息");
  fireEvent.change(draft, {target:{value:"继续处理"}});
  expect(send).toBeEnabled();
  fireEvent.keyDown(draft, {key:"Enter"});
  await waitFor(() => expect(post).toHaveBeenCalledWith(expect.objectContaining({type:"localapp:native-composer",sessionId:"session",prompt:"继续处理"}), window.location.origin));
  const followup = post.mock.calls.find(([value])=>value.type==="localapp:native-composer" && value.prompt==="继续处理")![0];
  fireEvent(window,new MessageEvent("message",{source:target,origin:window.location.origin,data:{type:"localapp:native-composer-result",requestId:followup.requestId}}));
  await waitFor(() => expect(clear).toBeEnabled());
  select("older-session");
  select("older-session");
  expect(agent.selectSession).not.toHaveBeenCalled();
  expect(agent.connectNativeSession.mock.calls).toEqual([["session"],["session"]]);
  expect(developerMount).not.toHaveBeenCalled();
  expect(developerLoad).not.toHaveBeenCalled();
});

it("clears only after confirmation and replaces the application transcript", async () => {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.includes("/conversation?")) return Response.json({ success: true, data: { enabled: true, identities: [{ id: "user" }] } });
    if (init?.method !== "DELETE") return Response.json({ success: true, data: { sessionId: "old-session", hasHistory: true } });
    expect(JSON.parse(init.body as string)).toEqual({ sessionId: "old-session" });
    return Response.json({ success: true, data: { sessionId: "new-session", hasHistory: false } });
  });
  vi.stubGlobal("fetch", request);
  const agent = {
    appId: "owner/app", sessionId: "uninitialized", state: { messages: [], interactions: [], isStreaming: false },
    settings: vi.fn(async () => ({ providers: [{ id: "model", name: "模型", model: "test" }], defaultProviderId: "model" })),
    setApplicationConversation: vi.fn((id: string) => { agent.sessionId = id; }),
    subscribe: vi.fn(() => () => {}), startBackgroundEvents: vi.fn(),
  };
  render(<AppConversationDock application={{ owner: "owner", name: "app" }} isOwner={false} agent={agent as unknown as HarnessAgent} onSend={vi.fn()} />);
  const frame = await screen.findByTitle("原生应用用户对话");
  const trigger = screen.getByRole("button", { name: "清空对话" });
  fireEvent.click(trigger);
  expect(screen.getByRole("alertdialog")).toHaveTextContent("永久删除");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);
  expect(screen.getByTitle("原生应用用户对话")).toBe(frame);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "永久清空" }));
  await waitFor(() => expect(screen.getByTitle("原生应用用户对话")).not.toBe(frame));
  expect(agent.setApplicationConversation.mock.calls).toEqual([["old-session"], ["new-session"]]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);
});

it("defaults owners to user mode while keeping identity switching available", async () => {
  developerMount.mockClear();
  render(<AppConversationDock application={{ owner: "owner", name: "app" }} isOwner agent={null} onSend={vi.fn()} />);
  await waitFor(() => expect(developerMount).toHaveBeenCalled());
  const props = developerMount.mock.calls.at(-1)![0];
  expect(props.dock.identity).toBe("user");
  expect(props.dock.onIdentityChange).toBeTypeOf("function");
  expect(props.dock.userConversation.messages).toEqual([]);
  expect(props.dock.userConversation.project.id).toBe("application");
});

it("keeps application-owner chat usable without the development plugin", async () => {
  developerMount.mockClear();
  vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({success:true,data:{enabled:true,identities:[{id:"user"}]}})})));
  render(<AppConversationDock application={{owner:"owner",name:"app"}} isOwner agent={null} onSend={vi.fn()}/>);
  await screen.findByLabelText("应用对话消息");
  expect(developerMount).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("切换对话身份")).toBeNull();
});
it("does not render an entry when the Agent UI plugin is disabled", async () => {
  developerMount.mockClear();
  vi.stubGlobal("fetch",vi.fn(async()=>({ok:false})));
  render(<AppConversationDock application={{owner:"owner",name:"app"}} isOwner agent={null} onSend={vi.fn()}/>);
  await waitFor(()=>expect(fetch).toHaveBeenCalledWith("/api/agent/ui",expect.anything()));
  expect(screen.queryByLabelText("应用对话消息")).toBeNull();
  expect(developerMount).not.toHaveBeenCalled();
});

it("defaults owners to user mode even with user AI disabled and supports explicit developer reveal", async () => {
  developerMount.mockClear();
  const view = render(<AppConversationDock application={{owner:"owner",name:"app"}} isOwner agent={null} onSend={vi.fn()} userConversationEnabled={false}/>);
  await waitFor(() => expect(developerMount).toHaveBeenCalled());
  let props = developerMount.mock.calls.at(-1)![0];
  expect(props.dock.identity).toBe("user");
  expect(props.dock.userConversationEnabled).toBe(false);
  props.dock.onIdentityChange("user");
  await waitFor(() => expect(developerMount.mock.calls.at(-1)![0].dock.identity).toBe("user"));
  view.rerender(<AppConversationDock application={{owner:"owner",name:"app"}} isOwner agent={null} onSend={vi.fn()} userConversationEnabled={false} developerReveal={1}/>);
  await waitFor(() => expect(developerMount.mock.calls.at(-1)![0].dock.identity).toBe("developer"));
});
