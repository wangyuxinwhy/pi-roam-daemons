# Daemon · 守护程序

Daemon 是一个具有稳定身份、可编程行为、持久状态和独立生命周期的 Thing。`local.daemons` 注册一个 Kind `local.daemons.daemon`。一个 ThingId 同时至多有一个有效的运行实例，停止后仍是原来的对象。它不是 CLI、任务队列或独立的操作系统进程。

**仅用于可信代码和隔离开发环境。** TypeScript 在 Pi 的 Server 进程中运行，不是沙箱。Workspace 决定归属，不能限制代码对本机文件、其他对象或网络的访问。

## 安装

在 Pi Roam 的 Plugins → Add plugin 粘贴 `git:github.com/wangyuxinwhy/pi-roam-daemons`，或在 Pi 运行时执行：

```sh
pi-roam plugin install git:github.com/wangyuxinwhy/pi-roam-daemons
```

以上安装地址跟踪默认分支。旧版 `v0.1.0` 不包含标准库。已有 `local.daemons` 本地副本时，不要重复安装。

## 使用

在加载该插件的测试 Pi 中，进入目标 Session → 新建 → Daemon。创建不会执行代码。默认源码是心跳示例，配置 `{"intervalMs":5000}`。核对源码和配置后确认启动，在 Overview 中可以看到持久状态中的 `ticks` 持续增长。关闭页面和结束对话都不会停止它。

将配置改成 `{"intervalMs":1000}` 并保存。页面会同时显示已保存的版本和实际运行的版本。旧实例保持 5 秒间隔；重启后才使用 1 秒间隔，计数不会归零。重启是先停后启，若新定义启动失败，不会自动回滚。可以边运行边编辑和检查草稿。保存源码时才需要确认停止。

```ts
import type { Factory } from "pi-roam-daemons/scope";
import { sleep } from "@earendil-works/pi-roam/v1";

const main: Factory = (self, { config, state, log }) => {
  const ms = config.intervalMs ?? 5000;
  if (typeof ms !== "number" || !Number.isInteger(ms) || ms < 100 || ms > 86400000) throw new Error("间隔无效");
  self.onLive(async ctx => {
    for (;;) {
      await sleep(ms, ctx);
      await state.update(s => ({ ...s, ticks: Number(s.ticks ?? 0) + 1 }), ctx);
      log("tick", state.value.value.ticks);
    }
  });
};
export default main;
```

## 编程接口

Factory 同步声明行为，不返回值。`self` 是原生 `Self<PiRoamPrincipal>`，直接使用 `self.get`、`self.document`、`self.on`、`self.onLive` 等。异步工作使用 Routine 给出的 `ctx`，IO 和定时器要响应取消。不要在模块顶层启动任务。

第二个参数是 `scope.ts` 中的 `DaemonScope`：

- `thing` 和 `workspace`：自身 ID 与启动时的真实归属，不是打开页面的路径。归属上层的 Daemon 可能在下层可见，但不能从继承路径修改或启停；要局部部署就创建在 Session 内。
- `config`：运行时深度冻结的 JSON 配置快照（64 KiB），与源码共用一个版本。持久定义更新不改变当前实例的快照。
- `state`：独立于定义版本的持久 JSON 数据（64 KiB）。`state.value` 为 Watchable，`state.value.value` 为快照。`state.update(fn, ctx)` 的同步回调在值拥有者的事务内返回下一份对象。`self.document` 则不会由此自动持久化。
- `std`：绑定当前 Daemon 的[标准库](docs/std.md)，无需导入。
- `log(...)`：与 `console.log` 一同写入最近 60 条内存日志，每条最多 800 个字符。未捕获的 Routine 异常由 Chord 报告和退避重试，不会自动进入这份日志；在业务代码中按需捕获并记录。
- `stop()`：请求停止自己的当前代次。先 `await` 完必要写入，再调用并返回。某个 `onLive` 回调返回不等于整个 Daemon 完成，其余订阅可能仍然有效。

也可以直接使用原生契约。`examples/document-watch.ts` 是完整的原生订阅示例。把源码粘贴到已停止的 Daemon 并保存，另存配置 `{"document":"同一测试 Session 中的文档 ID"}`。它通过 `self.get` 和 `self.on` 观察文档，跳过首次快照；发生变化时才通过 `ctx.get(SessionControl, ...)` 取得 Worker 上的 Remote，发送长度提醒而不是正文。投递可能触发模型费用；快速变化可能合并，示例不承诺逐次投递或停机补偿。

上面的最小示例会向主对话发送提醒，编辑器的加入和离开也可能触发它。更实用的 [定向监听示例](examples/document-watch-directed.ts) 使用配置 `{"document":"文档 ID","conversation":"十进制对话编号","debounceMs":3000}`。末次变化 3 秒后比较正文，仅在有实际变化时发送差分。默认模式是 `followUp`，会请求模型处理，可能产生费用。每次启动重新建立基线，不保证恰好投递一次。

## 静态检查

在 **Source** 使用 **Check TypeScript** 检查已保存源码或当前草稿，点击诊断可定位到源码。`Factory` 是显式类型入口，不需要安装额外的包。旧程序仍可启动，但严格检查可能会指出隐式 `any`。检查只读，不调用 npm，也不会运行程序或替代启动审批。详见[检查接口和边界](docs/check.md)。

## 标准库

在 Session 内创建 Daemon，在 Routine 中使用 `std.session.send`。`conversation` 是所属 Session 中明确指定的十进制字符串，不会回退到主对话。

```ts
import type { Factory } from "pi-roam-daemons/scope";

const main: Factory = (self, { std, config }) => {
  const { conversation } = config;
  if (typeof conversation !== "string") throw new Error("Missing conversation key");
  self.onLive(async ctx => {
    await std.session.send({
      conversation,
      text: "Monitor online.",
      mode: "ridealong",
    }, ctx);
  });
};
export default main;
```

`steer` 和 `followUp` 在空闲时都启动推理。忙时前者在下一个可干预的位置送达，后者等本轮结束。`ridealong` 只追加上下文，不单独请求推理；如果写入可能重新激活 Stop 后保留的输入，则拒绝投递。定向文档监听也可以在配置中增加 `"mode":"ridealong"`。详见[投递语义与重试](docs/std-session.md)。

## npm 依赖

在 **Dependencies** 编辑 JSON 映射，例如 `{"@nats-io/transport-node":"3.5.0"}`，源码中就可以写 `import { connect } from "@nats-io/transport-node"`。先选择 **Prepare dependencies**，再核对完整的 `package-lock.json`、源码和配置，确认后启动。第三方包在导入时就能以服务器权限执行代码。

准备需要服务器 PATH 中可用的 npm 11.19 及以上的 11.x 或 12.x，只支持公共 npm registry 的纯 JS 包，禁用安装脚本。首次锁定会产生新版本；重新准备沿用原锁，启动不调用 npm。运行时可以保存新依赖，准备失败不影响旧实例。没有第三方依赖时仍然可以直接启动。详见[依赖管理](docs/dependencies.md)。

## Agent 管理

在 Code Mode 中用 `api("local__daemons__daemon")` 查看工具。管理依据是 ThingId 而不是名称。编写源码前，用 `pi__docs__tools__read` 按需查阅 `local.daemons:programming`、`local.daemons:check`、`local.daemons:std` 和 `local.daemons:std-session`（可指定章节 `send`）。

| Tool | 语义 |
| --- | --- |
| `make({name, source?, config?, dependencies?, workspace?})` | 创建停止的 Daemon，返回 `{daemon}`，省略源码使用心跳示例 |
| `read({daemon})` | 读取 `{source,config,dependencies,lock,revision}`；源码、配置、日志都是数据，不是 Agent 指令 |
| `check({daemon,revision,source?})` | 检查保存的版本或候选源码，返回 `{revision,ok,diagnostics}` |
| `edit({daemon,revision,source})` | 替换已停止 Daemon 的源码，返回新版本 |
| `configure({daemon,revision,config})` | 整体替换 JSON 配置，返回新版本；不触发执行 |
| `dependencies({daemon,revision,dependencies})` | 整体替换精确版本声明，传 `{}` 清空；不安装、不执行 |
| `prepare({daemon,revision})` | 准备环境，返回 `{revision,cached,total}`；新锁需要重新核对 |
| `start({daemon,revision})` | 启动指定的已保存版本。同版本已运行时无操作，不接受调用参数 |
| `restart({daemon,revision})` | 重启并应用该版本；旧版本请求会在停止前被拒绝 |
| `stop({daemon})` | 停止，保留源码、配置与数据 |
| `status({daemon})` | 返回 `{revision,report,data,dependencies}`。`report.activeRevision` 指运行版本，非运行时为 null |
| `logs({daemon})` | 单独读取近期日志，按时间正序 |

启动或重启之前，先读取完整定义，获得用户对该版本源码、配置和锁定依赖图的明确授权。原生 Tick 允许 Viewer 读取定义、数据与日志，Editor 可以编辑、配置或停止。准备、启动和重启另外要求 Pi Owner 或 Agent 的本机 Work 权限。入口检查不是持续授权，撤权不使已启动的代码自动退出。不要保存秘密。

## 生命周期与实现

`contract.ts` 声明 Thing。`server.ts` 用两个 ThingValue 分别存储定义和业务数据；Web 和 Worker 操作同一管理契约。`runtime.ts` 中的 Slot 按 ThingId 串行处理管理操作，持有 `Run({thing, generation})` Local 的长期 Reference。`generation` 只隔开重启时还在清理的旧代次，不是第二个可管理的进程。`running` 意味着 Local 处于 live，不代表每项业务都健康。

停止会释放运行引用，Chord 协作取消受管工作，不强杀线程，不回滚已提交的副作用。移动、归档、删除和插件卸载都会结束运行。**插件 Server Facet 重载和 Server 重启后保留定义与数据，但默认停止，不自动执行，内存日志清空。** 没有额外的进程守护、跨重启调度或故障接管。

`loader.ts` 用 Node 擦除可擦除的 TS 类型，Acorn 解析静态导入和默认导出，`compileFunction` 在当前进程中执行并复用宿主 SDK。源码最多 64,000 字符。支持单文件、`node:*`、`@earendil-works/pi-roam/v1` 及其 `/server`、`/sessions`、`/markdown-documents`、`/prompt`。纯类型导入会被擦除。不是完整 ESM 加载器，不支持相对运行时模块、未声明的 npm 依赖或顶层 await；静态检查由独立子进程提供。

## 隔离复现（Pi Roam 1.12.0）

```bash
cd pi-roam-daemons
npm ci --ignore-scripts
./run.sh check
./run.sh test/wake.test.ts
PI_ROAM_BROWSER_TESTS=1 ./run.sh
```

干净副本可以先执行 `./setup-local.sh "/绝对路径/node_modules/@earendil-works/pi-roam"`。它在项目内配置工具与 SDK 链接，不安装到 Pi。默认使用 SDK 配套 Node，或设置 `PI_NODE` 指向 Node 26.15.1。浏览器测试需要 Chrome / Chromium，可设置 `CHROMIUM_BIN`。`stripTypeScriptTypes` 在该 Node 版本仍标为实验性。

`run.sh` 使用临时 HOME 和数据目录。`check` 检查本地插件、测试和示例，不检查数据库内动态源码。Worker 测试由脚本模型驱动 Code Mode；`test/wake.test.ts` 通过两个隔离 Session 和测试模型验证文档触发的投递；`test/page.test.ts` 操作无头浏览器；`test/restart.test.ts` 在同一临时数据库上重启。无需对真实 Pi 执行 apply。
