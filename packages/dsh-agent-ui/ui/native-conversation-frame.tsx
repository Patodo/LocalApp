"use client";
import {useCallback,useEffect,useRef} from "react";
import {createNativeComposerTransport, type NativeComposerAction} from "./native-composer-transport";
export interface NativeComposerPort {
  request(action: NativeComposerAction, prompt?: string, files?: readonly File[]): Promise<void>;
  newSession(): Promise<string>;
}
export interface NativeSelection { sessionId:string; title:string; running:boolean }
export interface NativeCatalogEntry { id:string;title:string;updatedAt:number;pinned?:boolean }
export interface NativeAttachment {id:string;name:string;size:number}
export interface NavigationProps {
  onAttachments?: (files: NativeAttachment[]) => void;
  onComposerReady?: (port: NativeComposerPort | null) => void;
  sessionId?:string;
  sessionRevision?:number;
  newSession?:number;
  onNavigationError?:(error:string)=>void;
  onSelection?:(selection:NativeSelection|null)=>void;
  onCatalog?:(sessions:NativeCatalogEntry[])=>void;
}
interface PendingNativeSession {
  requestId: string;
  dispatched: boolean;
  sessionId?: string;
  selection?: NativeSelection | null;
  promise: Promise<string>;
  dispatch(): void;
  finish(result: NativeSelection | Error): void;
}
const nativeId = /^[a-zA-Z0-9_-]{1,128}$/;
export function NativeConversationFrame(props: NavigationProps & {
  src: string; title: string; bind?: (frame: HTMLIFrameElement) => () => void;
  prepare?: (sessionId: string) => Promise<void>;
}) {
  const frame=useRef<HTMLIFrameElement>(null);
  const navigation=useRef(props);
  navigation.current=props;
  const ready=useRef(false);
  const selected=useRef<string|null>(null);
  const requestedSession=useRef<string|undefined>(undefined);
  const awaitingReadiness=useRef<{resolve:()=>void;reject:(error:Error)=>void}|null>(null);
  const awaitingSelection=useRef<{id?:string;resolve:(id:string)=>void;reject:(error:Error)=>void}|null>(null);
  const pendingNewSession=useRef<PendingNativeSession|null>(null);
  const wantsNewSession=useRef(false);
  const beginNewSession=useRef<NativeComposerPort["newSession"]|undefined>(undefined);
  const reconnectComposer=useRef<((reload: boolean) => void)|undefined>(undefined);
  const frameDocument=useRef<Document|null>(null);
  const historyRevision=useRef(props.sessionRevision);
  const {src, bind}=props;
  const syncFrameDocument=useCallback(()=>{
    const nextDocument=frame.current?.contentDocument??null;
    const reload=frameDocument.current!==null&&frameDocument.current!==nextDocument;
    frameDocument.current=nextDocument;
    if(reload){
      requestedSession.current=wantsNewSession.current ? undefined : requestedSession.current ?? navigation.current.sessionId ?? selected.current ?? undefined;
      ready.current=false;
      selected.current=null;
    }
    reconnectComposer.current?.(reload);
  },[]);
  useEffect(()=>{
    const iframe = frame.current;
    const setup = () => {
      const doc = iframe?.contentDocument;
      if (!doc?.body) return;
      doc.documentElement.style.overflowX = "hidden";
      doc.body.style.overflowX = "hidden";
    };
    iframe?.addEventListener("load", setup);
    return () => iframe?.removeEventListener("load", setup);
  },[src]);
  useEffect(()=>{
    const origin=window.location.origin;
    let target: Window | null = null;
    let transport: ReturnType<typeof createNativeComposerTransport> | undefined;
    let disposed=false;
    const newSession = () => {
      if(disposed)return Promise.reject(new Error("原生对话已关闭"));
      syncFrameDocument();
      if(pendingNewSession.current)return pendingNewSession.current.promise;
      awaitingSelection.current?.reject(new Error("会话已切换"));
      wantsNewSession.current=true;
      selected.current=null;
      requestedSession.current=undefined;
      const requestId=crypto.randomUUID();
      let resolve!: (id: string) => void;
      let reject!: (error: Error) => void;
      const promise=new Promise<string>((done,failed)=>{resolve=done;reject=failed;});
      const session: PendingNativeSession = {
        requestId,
        dispatched: false,
        promise,
        dispatch() {
          if(session.dispatched||!ready.current||!target)return;
          session.dispatched=true;
          target.postMessage({type:"localapp:native-new-session",requestId},origin);
        },
        finish(result) {
          clearTimeout(timer);
          pendingNewSession.current=null;
          if(result instanceof Error){reject(result);return;}
          wantsNewSession.current=false;
          selected.current=result.sessionId;
          navigation.current.onSelection?.(result);
          resolve(result.sessionId);
        },
      };
      const timer=setTimeout(()=>session.finish(new Error("原生会话创建超时")),15000);
      pendingNewSession.current=session;
      if(ready.current)session.dispatch();
      else target?.postMessage({type:"localapp:native-selection-request"},origin);
      return promise;
    };
    const port: NativeComposerPort = {newSession,request:async(action,prompt,files)=>{
      if(disposed)throw new Error("原生对话已关闭");
      syncFrameDocument();
      if(!target||!transport)throw new Error("原生会话尚未就绪");
      const canOpen=["draft","submit","attach"].includes(action);
      if(!ready.current){
        if(!canOpen)throw new Error("原生会话尚未就绪");
        if(awaitingReadiness.current)throw new Error("正在打开原生会话");
        await new Promise<void>((resolve,reject)=>{
          const finish=(error?:Error)=>{
            clearTimeout(timer);
            awaitingReadiness.current=null;
            if(error)reject(error);else resolve();
          };
          const timer=setTimeout(()=>finish(new Error("原生会话连接超时，请重试")),15000);
          awaitingReadiness.current={resolve:()=>finish(),reject:finish};
          target?.postMessage({type:"localapp:native-selection-request"},origin);
        });
      }
      if(disposed||!target||!transport)throw new Error("原生对话已关闭");
      const composerTarget=target;
      const currentTransport=transport;
      const restore=wantsNewSession.current ? undefined : requestedSession.current ?? (selected.current ? undefined : navigation.current.sessionId);
      let id=selected.current;
      if(restore&&id!==restore) {
        if(awaitingSelection.current)throw new Error("正在打开原生会话");
        id=await new Promise<string>((resolve,reject)=>{
          const finish=(error:Error|null,id?:string)=>{
            clearTimeout(timer);awaitingSelection.current=null;
            if(error)reject(error);else resolve(id!);
          };
          const timer=setTimeout(()=>finish(new Error("原生会话创建超时")),15000);
          awaitingSelection.current={id:restore,resolve:id=>finish(null,id),reject:error=>finish(error)};
          requestedSession.current=restore;
          composerTarget.postMessage({type:"localapp:native-select",sessionId:restore},origin);
        });
      }else if(!id&&canOpen){
        id=await newSession();
      }
      if(!id)throw new Error("原生会话尚未就绪");
      if(disposed||currentTransport!==transport||selected.current!==id)throw new Error("会话已切换");
      if (action === "submit" && navigation.current.prepare) {
        await navigation.current.prepare(id);
        if(!disposed)syncFrameDocument();
        if (disposed || currentTransport!==transport || selected.current !== id) throw new Error("会话已切换");
      }
      return currentTransport.request(id,action,prompt,files);
    }};
    const connect = (reload: boolean) => {
      const nextTarget=frame.current?.contentWindow;
      if(!nextTarget||(!reload&&target===nextTarget))return;
      if(transport){
        const reconnecting=new Error("原生会话正在重新连接");
        awaitingSelection.current?.reject(reconnecting);
        if(pendingNewSession.current?.dispatched)pendingNewSession.current.finish(reconnecting);
        transport.dispose();
      }
      target=nextTarget;
      transport=createNativeComposerTransport(target,origin);
      navigation.current.onComposerReady?.(port);
    };
    beginNewSession.current=newSession;
    reconnectComposer.current=connect;
    connect(false);
    return()=>{
      disposed=true;
      beginNewSession.current=undefined;
      reconnectComposer.current=undefined;
      const closed=new Error("原生对话已关闭");
      awaitingReadiness.current?.reject(closed);
      awaitingSelection.current?.reject(closed);
      pendingNewSession.current?.finish(closed);
      transport?.dispose();
      navigation.current.onComposerReady?.(null);
    };
  },[src,syncFrameDocument]);
  useEffect(()=>{
    if(!bind||!frame.current)return;
    return bind(frame.current);
  },[bind,src]);
  useEffect(()=>{
    ready.current=false;selected.current=null;requestedSession.current=undefined;
    wantsNewSession.current=false;
    frameDocument.current=null;
    const receive=(event:MessageEvent)=>{
      if(event.source!==frame.current?.contentWindow||event.origin!==window.location.origin)return;
      if(event.data?.type==="localapp:native-attachments"){
        const data=event.data;
        if(data.sessionId!==selected.current)return;
        if(Array.isArray(data.attachments)&&data.attachments.every((file:any)=>file&&typeof file.id==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(file.id)&&typeof file.name==="string"&&Number.isFinite(file.size)&&file.size>=0))navigation.current.onAttachments?.(data.attachments);
        return;
      }
      if(event.data?.type==="localapp:native-catalog"){
        const rows=event.data.sessions;
        if(Array.isArray(rows)&&rows.length<=10000&&rows.every(row=>row&&typeof row.id==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(row.id)&&typeof row.title==="string"&&Number.isFinite(row.updatedAt)&&(row.pinned===undefined||typeof row.pinned==="boolean")))navigation.current.onCatalog?.(rows);
        return;
      }
      if(event.data?.type==="localapp:native-navigation-error" && typeof event.data.error==="string"){
        const error=new Error(event.data.error);
        awaitingReadiness.current?.reject(error);
        awaitingSelection.current?.reject(error);
        return;
      }
      if(event.data?.type==="localapp:native-navigation-result"){
        const pending=pendingNewSession.current;
        const {requestId,sessionId,error}=event.data;
        if(!pending||pending.requestId!==requestId)return;
        if(typeof error==="string"&&sessionId===undefined)pending.finish(new Error(error));
        else if(typeof sessionId==="string"&&nativeId.test(sessionId)&&error===undefined){
          pending.sessionId=sessionId;
          if(pending.selection?.sessionId===sessionId)pending.finish(pending.selection);
        }
        return;
      }
      if(event.data?.type!=="localapp:native-selection")return;
      const state=event.data.state;
      if(state!==null&&(!state||typeof state.sessionId!=="string"||!nativeId.test(state.sessionId)||typeof state.title!=="string"||typeof state.running!=="boolean"))return;
      // The frame can report its selection before the same document's load event.
      syncFrameDocument();
      const first=!ready.current;ready.current=true;
      awaitingReadiness.current?.resolve();
      const pending=pendingNewSession.current;
      if(wantsNewSession.current){
        if(pending){
          pending.dispatch();
          pending.selection=state;
          if(state&&state.sessionId===pending.sessionId)pending.finish(state);
        }
        return;
      }
      const id=state?.sessionId??null;
      const restore=requestedSession.current ?? (first ? navigation.current.sessionId : undefined);
      if(restore&&restore!==id){
        selected.current=null;
        if(first)frame.current?.contentWindow?.postMessage({type:"localapp:native-select",sessionId:restore},window.location.origin);
        requestedSession.current=restore;
        return;
      }
      requestedSession.current=undefined;
      selected.current=id;
      const waiting=awaitingSelection.current;
      if(state&&waiting&&(!waiting.id||waiting.id===state.sessionId))waiting.resolve(state.sessionId);
      navigation.current.onSelection?.(state);
    };
    window.addEventListener("message",receive);
    return()=>window.removeEventListener("message",receive);
  },[src,syncFrameDocument]);
  useEffect(()=>{
    const explicit=historyRevision.current!==props.sessionRevision;
    historyRevision.current=props.sessionRevision;
    if(props.sessionId&&(explicit||(!wantsNewSession.current&&props.sessionId!==selected.current))){
      if(explicit){
        pendingNewSession.current?.finish(new Error("会话已切换"));
        wantsNewSession.current=false;
      }
      awaitingSelection.current?.reject(new Error("会话已切换"));
      requestedSession.current=props.sessionId;
      if(ready.current)frame.current?.contentWindow?.postMessage({type:"localapp:native-select",sessionId:props.sessionId},window.location.origin);
    }
  },[props.sessionId,props.sessionRevision]);
  useEffect(()=>{
    if(props.newSession)void beginNewSession.current?.().catch(error=>navigation.current.onNavigationError?.(error.message));
  },[props.newSession]);
  const onLoad=()=>{
    syncFrameDocument();
    if(!ready.current)frame.current?.contentWindow?.postMessage({type:"localapp:native-selection-request"},window.location.origin);
  };
  return <iframe key={src} ref={frame} onLoad={onLoad} title={props.title} src={src} className="native-conversation-frame" style={{width:"100%",height:"100%",minHeight:0,border:0}} />;
}
