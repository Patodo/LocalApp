import React from "react";
import {render,screen,fireEvent,waitFor} from "@testing-library/react";
import {expect,it,vi} from "vitest";
import {NativeConversationFrame} from "./native-conversation-frame";
const binding=vi.hoisted(()=>({attach:vi.fn(),dispose:vi.fn()}));
vi.mock("@localapp/sdk-agent/native-frame-bridge",()=>({attachNativeFrame:(...args:unknown[])=>{binding.attach(...args);return binding.dispose;}}));
it("keeps developer sources outside the user tool bridge",()=>{
 binding.attach.mockClear();
 const view=render(<NativeConversationFrame identity="developer" projectId="project-one" providerId="model-one"/>);
 expect(screen.getByTitle("原生应用开发对话")).toHaveAttribute("src","/api/development/projects/project-one/native/model-one/?localappCompact=1");expect(binding.attach).not.toHaveBeenCalled();view.unmount();
});
it("activates the developer page context before polling preview requests", async () => {
 const request = vi.fn(async (_url: string, _options?: RequestInit) => new Response(JSON.stringify({ success: true, data: [] })));
 vi.stubGlobal("fetch", request);
 const view = render(<NativeConversationFrame identity="developer" projectId="preview-project" providerId="model-one"/>);
 try {
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const [[activate, options], [poll]] = request.mock.calls;
  expect(activate).toBe("/api/development/projects/preview-project/page-context/active");
  expect(options?.method).toBe("POST");
  expect(poll).toBe(`/api/development/projects/preview-project/page-context/requests?clientId=${JSON.parse(String(options?.body)).clientId}`);
 } finally {
  view.unmount();
  vi.unstubAllGlobals();
 }
});
it("restores history after native readiness and synchronizes trusted selection changes",()=>{
 const onSelection=vi.fn();
 const view=render(<NativeConversationFrame identity="developer" projectId="project-one" providerId="model-one" sessionId="history-one" onSelection={onSelection}/>);
 const frame=screen.getByTitle("原生应用开发对话") as HTMLIFrameElement;
 const post=vi.spyOn(frame.contentWindow!,"postMessage");
 const announce=(sessionId:string,origin=window.location.origin,source:Window=frame.contentWindow!)=>window.dispatchEvent(new MessageEvent("message",{origin,source,data:{type:"localapp:native-selection",state:{sessionId,title:"需求会话",running:false}}}));
 announce("wrong","https://foreign.invalid");announce("wrong",window.location.origin,window);expect(onSelection).not.toHaveBeenCalled();
 announce("current-one");expect(post).toHaveBeenCalledWith({type:"localapp:native-select",sessionId:"history-one"},window.location.origin);expect(onSelection).not.toHaveBeenCalled();
 announce("history-one");expect(onSelection).toHaveBeenCalledWith({sessionId:"history-one",title:"需求会话",running:false});
 post.mockClear();
 view.rerender(<NativeConversationFrame identity="developer" projectId="project-one" providerId="model-one" sessionId="history-one" sessionRevision={1} onSelection={onSelection}/>);
 expect(post).toHaveBeenCalledExactlyOnceWith({type:"localapp:native-select",sessionId:"history-one"},window.location.origin);
 view.rerender(<NativeConversationFrame identity="developer" projectId="project-one" providerId="model-one" sessionId="history-two" newSession={1} onSelection={onSelection}/>);
 expect(post).toHaveBeenCalledWith({type:"localapp:native-select",sessionId:"history-two"},window.location.origin);
 expect(post).toHaveBeenCalledWith({type:"localapp:native-new-session",requestId:expect.any(String)},window.location.origin);
 fireEvent.load(frame);expect(post).not.toHaveBeenCalledWith({type:"localapp:native-selection-request"},window.location.origin);
 view.unmount();announce("history-three");expect(onSelection).toHaveBeenCalledTimes(1);
});
it("binds user frames to the application and disposes the bridge on provider changes",()=>{
 binding.attach.mockClear();binding.dispose.mockClear();const agent={} as any;
 const view=render(<NativeConversationFrame identity="user" applicationId="owner/app" providerId="model-one" agent={agent}/>);
 expect(binding.attach).toHaveBeenCalledWith(screen.getByTitle("原生应用用户对话"),agent);
 const source=screen.getByTitle("原生应用用户对话").getAttribute("src")!;const encoded=source.split("/native/")[1].split("/")[0];
 expect(JSON.parse(atob(encoded.replace(/-/g,"+").replace(/_/g,"/")))).toEqual({appId:"owner/app",providerId:"model-one"});
 view.rerender(<NativeConversationFrame identity="user" applicationId="owner/app" providerId="model-two" agent={agent}/>);
 expect(binding.dispose).toHaveBeenCalledOnce();view.unmount();expect(binding.dispose).toHaveBeenCalledTimes(2);
});

it("correlates native composer results and rejects pending work on unload",async()=>{
 const onComposerReady=vi.fn();
 const view=render(<NativeConversationFrame identity="developer" projectId="one" providerId="model" onComposerReady={onComposerReady}/>);
 const frame=screen.getByTitle("原生应用开发对话") as HTMLIFrameElement;
 const port=onComposerReady.mock.calls.at(-1)![0];
 await expect(port.request("cancel")).rejects.toThrow("尚未就绪");
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data:{type:"localapp:native-selection",state:{sessionId:"one",title:"需求",running:false}}}));
 const post=vi.spyOn(frame.contentWindow!,"postMessage");
 const result=port.request("submit","修改应用");
 const request=post.mock.calls.at(-1)![0];
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:"https://foreign.invalid",data:{type:"localapp:native-composer-result",requestId:request.requestId}}));
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data:{type:"localapp:native-composer-result",requestId:request.requestId}}));
 await expect(result).resolves.toBeUndefined();
 const cancelled=port.request("cancel");const refusal=expect(cancelled).rejects.toThrow("已关闭");view.unmount();await refusal;
 expect(onComposerReady).toHaveBeenLastCalledWith(null);
});

it("waits for the trusted initial handshake before creating a conversation and sending its first draft",async()=>{
 const ready=vi.fn();const view=render(<NativeConversationFrame identity="developer" projectId="one" providerId="model" onComposerReady={ready}/>);
 const frame=screen.getByTitle("原生应用开发对话") as HTMLIFrameElement;
 const announce=(state:any)=>window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data:{type:"localapp:native-selection",state}}));
 const post=vi.spyOn(frame.contentWindow!,"postMessage");
 const result=ready.mock.calls.at(-1)![0].request("submit","创建日历");
 await expect(ready.mock.calls.at(-1)![0].request("submit","重复提交")).rejects.toThrow("正在打开");
 expect(post).toHaveBeenCalledExactlyOnceWith({type:"localapp:native-selection-request"},window.location.origin);
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:"https://foreign.invalid",data:{type:"localapp:native-selection",state:null}}));
 await Promise.resolve();
 expect(post).toHaveBeenCalledTimes(1);
 announce(null);
 await Promise.resolve();
 const navigation=post.mock.calls.at(-1)![0];
 expect(navigation).toMatchObject({type:"localapp:native-new-session",requestId:expect.any(String)});
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data:{
   type:"localapp:native-navigation-result",requestId:navigation.requestId,sessionId:"created-one",
 }}));
 expect(post.mock.calls.some(([message])=>message.type==="localapp:native-composer")).toBe(false);
 announce({sessionId:"created-one",title:"新会话",running:false});
 await Promise.resolve();
 const request=post.mock.calls.at(-1)![0];expect(request).toMatchObject({type:"localapp:native-composer",sessionId:"created-one",prompt:"创建日历"});
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data:{type:"localapp:native-composer-result",requestId:request.requestId}}));
 await expect(result).resolves.toBeUndefined();view.unmount();
});

it("bounds the first-send wait if the native conversation never opens",async()=>{
  vi.useFakeTimers();
  try{
    const ready=vi.fn();
    const view=render(<NativeConversationFrame identity="developer" projectId="one" providerId="model" onComposerReady={ready}/>);
    const port=ready.mock.lastCall![0];
    const failure=expect(port.request("submit","保留原文")).rejects.toThrow("连接超时");
    await vi.advanceTimersByTimeAsync(15_000);
    await failure;
    view.unmount();
  }finally{vi.useRealTimers();}
});

it("reports native creation errors immediately and retries without sending to the old session", async()=>{
 const ready=vi.fn(); const view=render(<NativeConversationFrame identity="developer" projectId="one" providerId="model" onComposerReady={ready}/>);
 const frame=screen.getByTitle("原生应用开发对话") as HTMLIFrameElement;
 const post=vi.spyOn(frame.contentWindow!,"postMessage");
 const announce=(data:unknown)=>window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data}));
 const old={type:"localapp:native-selection",state:{sessionId:"old-session",title:"旧会话",running:false}};
 announce(old);
 const opening=ready.mock.calls.at(-1)![0].newSession();
 const pending=ready.mock.calls.at(-1)![0].request("submit","保留需求");
 const navigation=post.mock.calls.at(-1)![0];
 const failures=Promise.all([expect(opening).rejects.toThrow("Too many agent sessions"),expect(pending).rejects.toThrow("Too many agent sessions")]);
 announce({type:"localapp:native-navigation-result",requestId:navigation.requestId,error:"Too many agent sessions"});
 await failures;
 announce(old);
 const retry=ready.mock.calls.at(-1)![0].request("submit","保留需求");
 expect(post.mock.calls.at(-1)![0]).toMatchObject({type:"localapp:native-new-session",requestId:expect.not.stringMatching(navigation.requestId)});
 expect(post.mock.calls.some(([message])=>message.type==="localapp:native-composer")).toBe(false);
 const closed=expect(retry).rejects.toThrow("已关闭");
 view.unmount();await closed;
});

it("connects application tools before every user-mode submission",async()=>{
 let connect!:(value:any)=>void;
 const agent={connectNativeSession:vi.fn(()=>new Promise(resolve=>{connect=resolve}))} as any;
 const ready=vi.fn();const view=render(<NativeConversationFrame identity="user" applicationId="owner/app" providerId="model" agent={agent} onComposerReady={ready}/>);
 const frame=screen.getByTitle("原生应用用户对话") as HTMLIFrameElement;
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data:{type:"localapp:native-selection",state:{sessionId:"one",title:"需求",running:false}}}));
 const post=vi.spyOn(frame.contentWindow!,"postMessage");
 const pending=ready.mock.calls.at(-1)![0].request("submit","调用应用工具");
 expect(agent.connectNativeSession).toHaveBeenCalledWith("one");expect(post).not.toHaveBeenCalled();
 connect({sessionId:"one"});await Promise.resolve();await Promise.resolve();
 const request=post.mock.calls.at(-1)![0];expect(request).toMatchObject({type:"localapp:native-composer",sessionId:"one"});
 window.dispatchEvent(new MessageEvent("message",{source:frame.contentWindow,origin:window.location.origin,data:{type:"localapp:native-composer-result",requestId:request.requestId}}));
 await pending;view.unmount();
});

it("continues the first submit when the already-ready iframe finishes its initial load", async () => {
  let finishContext!: () => void;
  const agent = { connectNativeSession: vi.fn(() => new Promise<void>(resolve => { finishContext = resolve; })) } as any;
  const onComposerReady = vi.fn();
  const view = render(<NativeConversationFrame identity="user" applicationId="owner/app" providerId="model"
    agent={agent} onComposerReady={onComposerReady} />);
  const frame = screen.getByTitle("原生应用用户对话") as HTMLIFrameElement;
  const target = frame.contentWindow!;
  const post = vi.spyOn(target, "postMessage");
  const announce = (data: unknown) => window.dispatchEvent(new MessageEvent("message", {
    source: target, origin: window.location.origin, data,
  }));

  announce({ type: "localapp:native-selection", state: { sessionId: "one", title: "新对话", running: false } });
  const submission = onComposerReady.mock.lastCall![0].request("submit", "第一条");
  expect(agent.connectNativeSession).toHaveBeenCalledExactlyOnceWith("one");
  fireEvent.load(frame);
  finishContext();
  await Promise.resolve();
  await Promise.resolve();

  const request = post.mock.calls.at(-1)![0];
  expect(request).toMatchObject({ type: "localapp:native-composer", sessionId: "one", prompt: "第一条" });
  announce({ type: "localapp:native-composer-result", requestId: request.requestId });
  await expect(submission).resolves.toBeUndefined();
  view.unmount();
});

it("binds an immediate send after New to the correlated newly selected session only", async () => {
  const agent = { connectNativeSession: vi.fn(async () => ({})) } as any;
  const onComposerReady = vi.fn();
  const onSelection = vi.fn();
  const view = render(<NativeConversationFrame identity="user" applicationId="owner/app" providerId="model"
    sessionId="previous" agent={agent} onComposerReady={onComposerReady} onSelection={onSelection} />);
  const frame = screen.getByTitle("原生应用用户对话") as HTMLIFrameElement;
  const target = frame.contentWindow!;
  const post = vi.spyOn(target, "postMessage");
  const announce = (data: unknown, origin = window.location.origin) => window.dispatchEvent(new MessageEvent("message", {
    source: target, origin, data,
  }));
  const select = (sessionId: string) => announce({ type:"localapp:native-selection", state:{ sessionId, title:sessionId, running:false } });
  select("previous");
  const port = onComposerReady.mock.lastCall![0];
  const opening = port.newSession();
  const submitted = port.request("submit", "发给新对话");
  select("previous");
  const navigation = post.mock.calls.at(-1)![0];
  expect(navigation).toMatchObject({ type: "localapp:native-new-session", requestId: expect.any(String) });

  select("created");
  announce({ type:"localapp:native-navigation-result", requestId:navigation.requestId, sessionId:"created" }, "https://foreign.invalid");
  announce({ type:"localapp:native-navigation-result", requestId:"another-request", sessionId:"created" });
  await Promise.resolve();
  expect(agent.connectNativeSession).not.toHaveBeenCalled();
  expect(onSelection).toHaveBeenCalledOnce();

  announce({ type:"localapp:native-navigation-result", requestId:navigation.requestId, sessionId:"created" });
  await expect(opening).resolves.toBe("created");
  await Promise.resolve();
  const request = post.mock.calls.at(-1)![0];
  expect(request).toMatchObject({ type: "localapp:native-composer", sessionId: "created", prompt: "发给新对话" });
  expect(agent.connectNativeSession).toHaveBeenCalledExactlyOnceWith("created");
  expect(post.mock.calls.filter(([message])=>message.type==="localapp:native-new-session")).toHaveLength(1);
  announce({ type: "localapp:native-composer-result", requestId: request.requestId });
  await expect(submitted).resolves.toBeUndefined();
  view.unmount();
});

it("sends a follow-up to the same conversation after its iframe reconnects", async () => {
  const agent = { connectNativeSession: vi.fn(async () => ({})) } as any;
  const onComposerReady = vi.fn();
  const view = render(<NativeConversationFrame identity="user" applicationId="owner/app" providerId="model"
    sessionId="chat-one" agent={agent} onComposerReady={onComposerReady} />);
  const frame = screen.getByTitle("原生应用用户对话") as HTMLIFrameElement;
  const target = frame.contentWindow!;
  const post = vi.spyOn(target, "postMessage");
  const fromFrame = (data: unknown) => window.dispatchEvent(new MessageEvent("message", {
    source: target, origin: window.location.origin, data,
  }));
  const select = (sessionId: string | null) => fromFrame({
    type: "localapp:native-selection",
    state: sessionId ? { sessionId, title: "同一对话", running: false } : null,
  });
  const submit = (prompt: string) => onComposerReady.mock.lastCall![0].request("submit", prompt);
  async function accept(prompt: string) {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const message = post.mock.calls.at(-1)![0];
    expect(message).toMatchObject({type: "localapp:native-composer", sessionId: "chat-one", action: "submit", prompt});
    fromFrame({type: "localapp:native-composer-result", requestId: message.requestId});
  }

  select("chat-one");
  const first = submit("第一条");
  await accept("第一条");
  await first;

  post.mockClear();
  vi.spyOn(frame, "contentDocument", "get").mockReturnValue(document.implementation.createHTMLDocument());
  fireEvent.load(frame);
  const second = submit("第二条");
  select(null);
  expect(post).toHaveBeenLastCalledWith({type: "localapp:native-select", sessionId: "chat-one"}, window.location.origin);
  select("another-chat");
  expect(agent.connectNativeSession).toHaveBeenCalledTimes(1);
  select("chat-one");
  await accept("第二条");
  await second;
  expect(agent.connectNativeSession.mock.calls).toEqual([["chat-one"], ["chat-one"]]);
  expect(post.mock.calls.some(([message]) => message.type === "localapp:native-new-session")).toBe(false);
  view.unmount();
});
