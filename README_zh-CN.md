# ClawTools · 本地模型配置工作台

想把 OpenClaw 的默认模型从 `lab/small` 换成 `lab/large`，又不想让程序输出密钥或重写整份配置？先用 `inspect` 看本地声明，`plan` 生成变更单，确认了再 `apply`。不调用模型，不联网，运行时无第三方依赖。需要 Node.js 20 或以上。

## 已切换默认模型，旧会话还显示原来的模型吗？

**ClawTools 只提示，切不切由使用这个会话的人自己决定。** 在对应的 OpenClaw 对话里查看 `/model status`。如果本来就想用当前模型，不用做任何事。如果确实要换，自己在 [OpenClaw 的模型选择器](https://docs.openclaw.ai/tools/slash-commands)里切换；使用命令时加 `-s` 限定当前会话。不会自动重置会话、修改全局设置或通知项目开发者。

把 `main` 和 `lab/large` 换成要核对的 Agent 和目标模型。下面这条命令从 OpenClaw 获取会话列表，不读聊天正文，也不会重置会话。

```sh
openclaw sessions --agent main --limit all --json | clawtools audit-sessions --model lab/large
```

**如果显示的模型和单独指定的模型互相矛盾**，报告会标出 `Conflicting selection rows`（JSON 字段 `selectionConflictRows`）。即使显示的模型全都符合预期，`--check` 也会返回 5，工作流停在 `hold`，原因是 `selection-conflict`。只有供应商和模型两个字段都明确才比较，单个标记不推测。请在 OpenClaw 对应会话里用 `/model status` 核实，是否切换由你决定。

如果输出是 `Different rows: 2, 4` 和 `Override markers: 2`，说明**第 2、4 行显示的模型与预期不同，只有第 2 行带有单独指定模型或供应商的标记**。不要把这两行都当成错误，也不要因此重置所有会话。

- 先核对那一行对应的会话，发送 `/model status`。如果要定位，请在本机保留同一次导出的数组顺序（序号从 1 开始）；重新导出时顺序可能已经改变。ClawTools 不打印会话、Agent、模型名或路径。**原始导出含隐私信息，不要发给他人。**
- 如果是**新建**聊天仍记得旧选择，先看 [OpenClaw 内置选项](https://docs.openclaw.ai/gateway/config-gateway) `gateway.controlUi.newSessionModelDefaults`。默认 `last-used` 记住上次选择，`configured` 跟随配置；不影响已有聊天。本工具不改这个选项。
- 需要自动化时加 `--check --json`。0 表示本次导出范围内全部相同；4 表示有差异；5 表示列表为空、被截断或有无法判断的行，即使已发现差异也返回 5。三种结果从标准输出读取，错误仍走标准错误。若只关注近期会话，可在上游加 `--active 120`，结论也仅针对这两小时。
- 这是**列表核对**，不是账单或实际执行证明。渠道映射或路由回退可能使实际模型不同。不要把未验证的账单节省额作为结论。输入上限 8 MiB，须为 UTF-8 且包含完整分页字段；详见[选型依据和验证方法](ROADMAP.md#why-check-session-lists)。

## 给工作流调用，不必每次请模型读日志

本地安装包除了命令行，还提供 `clawtools/session-harness`。宿主只负责调用可信的原版 OpenClaw，检查逻辑不依赖任何大模型。示例中将绝对路径和预期模型替换成自己的：

```js
import { reviewSessions } from 'clawtools/session-harness';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const result = await reviewSessions({
  agent: 'main', model: 'lab/large',
  read: async ({args, signal}) => (await run(process.execPath,
    ['/path/to/openclaw.mjs', ...args],
    {signal, encoding:'buffer', maxBuffer:8 * 1024 * 1024})).stdout
});
console.log(JSON.stringify(result));
```

工作流按 `action` 分支，不解析自然语言：

- `accept-list`：该 Agent 的列表齐全且显示一致，结束这次核对。不能据此认定推理或计费正常。
- `inspect-rows`：列出待核对的行，保留单独指定标记，不修改原会话。
- `hold`：列表为空、覆盖不全、Agent 不符、源不可用或超时。按 `reasons` 定位，别把缺数据当通过。

从 0.7 起，[官方会话列表](https://docs.openclaw.ai/cli/sessions)缺少 `modelProvider` 就判为未知，不再猜测。因为模型名本身也可以带斜杠，`a/b` 不能证明供应商是 `a`。

命令行返回的 `result.handoff`（出错时为 `error.handoff`）和工作流返回的 `handoff` 只用于本地展示。值为 `null` 时无需操作；`review-selection` 提醒使用者自行决定；`verify-evidence` 提醒先核对来源，不要根据不完整的信息切换。提示中明确标注 `recipient: "end-user"`、`surface: "OpenClaw"` 和 `automaticChange: false`。不要执行提示文案，也不要把这些分支接到自动改配置或给开发者建工单的操作。

如果第一页被截断，程序自动用 `--limit all` 重读**一次**，只采用第二次完整结果判定是否通过。读失败不重放旧结论，不无限重试。每次默认超时 30 秒，宿主必须响应取消信号。程序不从原始数据中拼接命令，也不需要把会话内容发给模型。完整接口见[英文说明](README.md#deterministic-session-review-for-a-workflow)。

## 已安装 OpenClaw？直接读 JSON5 和包含文件

```sh
node src/cli.mjs inspect-native --config /绝对路径/openclaw.json --json
# Windows 若安装的是 npm 版，可显式指定受信任安装目录中的 openclaw.mjs
node src/cli.mjs inspect-native --config /绝对路径/openclaw.json --native-bin /绝对路径/node_modules/openclaw/openclaw.mjs --json
```

这里由官方 CLI 验证配置、解析 `$include`，只返回主模型、后备模型及从中提取的标识。不会把 API Key、请求头、服务地址或原生诊断原文输出。验证成功不代表模型在线，也不是完整供应商模型清单。它不调用模型、不启动网关、不写配置，且不把宿主进程中无关环境变量或密钥传给子进程；依赖这些变量的配置可能与真实部署表现不同。如果显式传原生 `.mjs` 入口，当前 Node 还须满足它自己的版本要求；实测的 OpenClaw 2026.12.8 需要 Node 24.16 至低于 25、或 26.1 及以上。多个引用文件不是原子快照：原生校验与读取之间如果有人改了子文件，需重新检查。请只选择可信安装和可信配置，不需要安装原生 CLI 也可以继续用离线命令。

## 两台机器的默认模型和备用顺序一样吗？

旧的 `compare` 看的是配置中声明的模型清单。即使清单相同，备用模型的先后顺序也可能不同。0.4 版的 `compare-native` 用本机 OpenClaw 解析两份配置，分别比较默认主模型和**有顺序的备用模型列表**，重复项也保留。

```sh
# 同一台机器有两份配置：直接看改了什么
clawtools compare-native --config baseline.json5 --against candidate.json5 --json

# 两台机器：在 A 上只生成一行指纹，不复制原配置
clawtools inspect-native --config baseline.json5 --digest
# 在 B 上把 BASELINE 换成 A 的输出。结果不显示路径和模型名
clawtools compare-native --config candidate.json5 --against-digest "$BASELINE" --check --json
```

加 `--check` 后，一致返回 0，不一致返回 4，**两种情况都从标准输出读结果**。1、2、3 分别表示检查失败、参数错误、文件冲突，不能当成模型配置不同。未加该选项时，两种有效检查都返回 0。原生 CLI 不在搜索路径时，两条命令都可加 `--native-bin`。

指纹只覆盖默认模型标识和备用顺序，不比较别名实际指向、单个 Agent 覆盖规则、鉴权、模型可用性或正在运行的会话。两次读取前后会复核两份主文件，无法锁住所有引用文件。指纹不是加密，常见模型组合可以猜出，请勿公开生产环境指纹。

## 先试一份样例

Linux，在仓库根目录运行：

```sh
node src/cli.mjs inspect --config examples/openclaw.json
work=$(mktemp -d); work=$(cd "$work" && pwd -P)
cp examples/openclaw.json "$work/config.json" && chmod 600 "$work/config.json"
node src/cli.mjs plan --config "$work/config.json" --model lab/large --out "$work/plan.json"
cat "$work/plan.json"
node src/cli.mjs apply --config "$work/config.json" --plan "$work/plan.json"
node src/cli.mjs compare --config examples/openclaw.json --against "$work/config.json"
```

最后应看到默认模型变成 `lab/large`。如果计划生成后文件被改动，应用会拒绝，不覆盖别人的修改。macOS 和 Windows 也能盘点、对比和生成计划，但本版只在符合权限要求的 Linux 本地文件系统上替换配置文件，实际写入请用 OpenClaw 自带的配置命令。

| 想做什么 | 命令 | 会动什么 |
| --- | --- | --- |
| 看某份配置实际声明了哪些模型 | `inspect --config FILE` | 只读；不输出鉴权字段 |
| 看两份模型清单有何不同 | `compare --config A --against B` | 只读，不是完整配置差异 |
| 换模型前先看结果 | `plan --config FILE --model PROVIDER/ID --out NEW_FILE` | 只创建一份新计划，不覆盖旧计划；不带 `--out` 不落盘 |
| 应用审核过的计划 | `apply --config FILE --plan PLAN` | 检查原文件没变，再只改默认模型 |

脚本调用可以加 `--json`。成功的 JSON 在标准输出，失败的错误信息在标准错误；退出码 0 成功、1 失败、2 参数有误、3 文件冲突、4 带 `--check` 比较时发现差异、5 带 `--check` 核对会话列表时证据不全。`inspect` 不传路径时优先读 `OPENCLAW_CONFIG_PATH`，其次 `OPENCLAW_STATE_DIR/openclaw.json`，然后根据 `OPENCLAW_PROFILE` 和 `OPENCLAW_HOME` 选择默认或具名配置，通常是 `~/.openclaw/openclaw.json`。不确定时运行原生 `openclaw config file` 后显式传 `--config`。

**哪些情况不要用它来写？** 本地声明不等于能实际调用；需要验证厂商 API 或运行时实际模型，请用 [OpenClaw 官方工具](https://docs.openclaw.ai/gateway/config-agents/models)。含 JSON5 注释、`$include`、软硬链接、特殊共享权限或 ACL 时，请用[原生配置命令](https://docs.openclaw.ai/cli/config)。本工具维护自己的写锁，但不能锁住别的编辑器；应用前请关闭其他编辑器。写入仅支持受信任目录下由当前用户持有、权限为 `0600` 的普通 Linux 本地文件。需要保留扩展 ACL、xattr 或 SELinux 标签时使用原生工具。遇到 `directorySynced: false`，表示替换成功，但不能保证突然掉电后的持久性，应先重新检查结果。显式启用 `OPENCLAW_CONFIG_READONLY=1` 或 `OPENCLAW_NIX_MODE=1` 时绝不修改文件。变更单不含密钥，但包含路径与模型名，请在本地保存。

验证：`npm ci --offline --ignore-scripts` 后运行 `npm run check`，会实际打包、安装和运行生成的可执行入口。旧版 TUI 仅留在 `legacy/v0.1/`，不要按历史脚本安装。GitHub Actions 验收成功后提供 `clawtools-npm-tarball`（含 `.tgz` 与 SHA256SUMS），可核验后从本地安装，无需访问 npm 发布包。更多边界见[英文说明](README.md)。
