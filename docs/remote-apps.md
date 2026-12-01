# LocalApp 远程应用

此模式由 Server 运维人员登记。登记的前端模块和它加载的脚本会在 LocalApp 网站同源运行，权限与该站点的其他前端代码相同。只能登记可审查、由可信团队维护的上游。上游需隔离用户上传和可执行静态资源，并保护签名密钥。生产环境用 HTTPS 连接上游，或让 HTTP 仅在可信私网内传输。

将配置文件挂载到 Server 容器，通过 `LOCALAPP_REMOTE_APPS_FILE` 指定绝对路径，重启 Server 后生效。每项使用独立密钥，内容为至少 32 个随机字节的 base64url 编码。密钥文件只供 LocalApp 和对应上游读取。

```json
[
  {
    "id": "example-app",
    "title": "示例应用",
    "upstream": "https://upstream.example/example-app/",
    "entry": "assets/localapp-entry.mjs",
    "userIds": ["stable-localapp-user-id"],
    "signingKeyFile": "/run/secrets/example-app-signing-key",
    "directoryKeyFile": "/run/secrets/example-app-directory-key"
  }
]
```

访问 `/remote/example-app`。LocalApp 显示顶部导航，将模块挂载到其下方的容器。入口模块示例：

```js
export async function mount(element, { baseUrl, apiBaseUrl, wsBaseUrl, directoryUrl }) {
  const controller = new AbortController();
  const response = await fetch(new URL("api/overview", apiBaseUrl), { signal: controller.signal });
  if (!response.ok) throw new Error("Overview request failed");
  const overview = await response.json();
  element.textContent = overview.title;
  return () => {
    controller.abort();
    element.replaceChildren();
  };
}
```

应用应以传入容器为根管理样式、弹窗、事件和资源。`baseUrl` 和 `apiBaseUrl` 都指向绝对地址 `/remote/example-app/proxy/`，`wsBaseUrl` 为同一路径换成 WS 协议，`directoryUrl` 为站点内的用户目录路径。静态模块可使用相对导入；根相对 URL 应改用传入的 base URL。卸载函数应停止订阅、关闭连接并清理应用 DOM。

### 标题栏通知

应用可以通过 SDK 的 `platform.notify({ message, level })` 在 LocalApp 标题栏显示短提示。远程应用的 `mount` 参数也提供同样签名的 `notify` 函数。

```ts
await platform.notify({ level: "error", message: "删除未完成，请确认网络连接后重试。" });
```

`message` 为 1–500 字的纯文本，`level` 支持 `info`、`success`、`warning` 和 `error`，默认 `info`。新消息替换当前消息，相同提示不会延长显示时间。错误提示保留 8 秒，其他提示保留 5 秒。点击标题栏提示可以展开、复制全文，展开期间暂停自动消失。调用成功返回 `{ success: true }`。提示只显示在当前页面，不写入通知中心。

代理将前缀之后的子路径和查询串传给固定上游，支持 HTTP、上传、下载、SSE 和基础 WebSocket 消息。连接期间每 5 秒检查平台会话，断开后可重连。签名有效期用于建立请求，不作为已建立连接的时限。指向登记上游的重定向会改写到应用代理前缀。当前不支持 WebSocket 子协议。浏览器缓存遵从上游缓存指令，并按登录 Cookie 和压缩协商结果分别保存，禁止共享缓存。每次实际到达代理的请求都会重新鉴权；上游应对身份、工作区和任务等动态响应设置 `Cache-Control: no-store`。反向代理需要保留原 Host、关闭流式缓冲并支持 WebSocket Upgrade。请求应保持同源，不传浏览器凭据给上游。

LocalApp 使用浏览器会话及登记中的用户 ID 判断能否访问，管理员也需列在名单中。每个转发请求带 `X-LocalApp-Identity`，格式为 `base64url(JSON).base64url(HMAC-SHA256)`。签名输入是点号前的 ASCII 字符串。JSON 字段是 `iss`（固定 `localapp`）、`aud`（登记 ID）、`sub`（稳定用户 ID）、`username`、`displayName`、`method`、`path`（上游路径和查询串）、`iat`、`exp`（Unix 秒）、`jti`。上游应恒定时间比较签名，检查 issuer、audience、请求方法和路径，并拒绝过期或签发时间不合理的断言。域、变更和角色权限由上游根据 `sub` 决定。

`GET /remote/example-app/users` 供已登录且有访问权的嵌入前端读取可选成员，返回 `{ users: [{ id, username, displayName }] }`，只包含配置允许访问该应用的现存账号。如上游后端也需要查询目录，可选配 `directoryKeyFile`，使用另一个独立随机密钥，通过 `Authorization: Bearer <directory-key>` 调用同一目录。目录密钥只允许读取该应用的目录，不能访问页面或业务代理。不要在浏览器使用此密钥。

本地 Agent 脚本和 MCP 继续请求 示例应用 自有服务地址，沿用 示例应用 任务凭据。LocalApp 代理仅支持已登录的浏览器会话，不转发浏览器 Cookie、Authorization 或客户端声明的身份头，也不会将上游 Set-Cookie 写进平台会话。

`allUsers: true` 可让所有已登录的 LocalApp 用户访问该远程应用，用户目录也会返回所有平台用户（包括之后新增的用户）。默认值为 `false`，继续按 `userIds` 筛选。此选项不会开放匿名访问，也不会把普通用户变成应用管理员。
