import AgentRegistry, { type Agent, type AgentHandle } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";

const nativeOwner = Symbol("LocalApp native session controller");
const nativeHandles = new WeakMap<Agent, AgentHandle>();

export function markNativeAgentOwner(ctx: Context): Context {
  return ctx.extend({ [nativeOwner]: true });
}

export function getNativeAgentHandle(agent: Agent): AgentHandle | undefined {
  return nativeHandles.get(agent);
}

export class NativeAgentRegistry extends AgentRegistry {
  override async create(options: Parameters<AgentRegistry["create"]>[0]) {
    return this.remember(await super.create(options), options.parentAgent !== undefined);
  }

  override async resume(options: Parameters<AgentRegistry["resume"]>[0]) {
    return this.remember(await super.resume(options), options.parentAgent !== undefined);
  }

  private remember(handle: AgentHandle, child: boolean) {
    if (!child && (this.ctx as Context & { [nativeOwner]?: boolean })[nativeOwner]) {
      nativeHandles.set(handle.agent, handle);
    }
    return handle;
  }
}
