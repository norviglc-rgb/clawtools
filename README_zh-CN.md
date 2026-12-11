# ClawTools · 本地模型配置工作台

想把 OpenClaw 的默认模型从 `lab/small` 换成 `lab/large`，又不想让程序输出密钥或重写整份配置？先用 `inspect` 看本地声明，`plan` 生成变更单，确认了再 `apply`。不调用模型，不联网，运行时无第三方依赖。需要 Node.js 20 或以上。

## 已安装 OpenClaw？直接读 JSON5 和包含文件

```sh
node src/cli.mjs inspect-native --config /绝对路径/openclaw.json --json
# Windows 若安装的是 npm 版，可显式指定受信任安装目录中的 openclaw.mjs
node src/cli.mjs inspect-native --config /绝对路径/openclaw.json --native-bin /绝对路径/node_modules/openclaw/openclaw.mjs --json
```

这里由官方 CLI 验证配置、解析 `$include`，只返回主模型、后备模型及从中提取的标识。不会把 API Key、请求头、服务地址或原生诊断原文输出。验证成功不代表模型在线，也不是完整供应商模型清单。它不调用模型、不启动网关、不写配置，且不把宿主进程中无关环境变量或密钥传给子进程；依赖这些变量的配置可能与真实部署表现不同。如果显式传原生 `.mjs` 入口，当前 Node 还须满足它自己的版本要求；实测的 OpenClaw 2026.12.8 需要 Node 24.16 至低于 25、或 26.1 及以上。多个引用文件不是原子快照：原生校验与读取之间如果有人改了子文件，需重新检查。请只选择可信安装和可信配置，不需要安装原生 CLI 也可以继续用离线命令。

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

脚本调用可以加 `--json`。成功的 JSON 在标准输出，失败的错误信息在标准错误；退出码 0 成功、1 失败、2 参数有误、3 文件冲突。`inspect` 不传路径时优先读 `OPENCLAW_CONFIG_PATH`，其次 `OPENCLAW_STATE_DIR/openclaw.json`，然后根据 `OPENCLAW_PROFILE` 和 `OPENCLAW_HOME` 选择默认或具名配置，通常是 `~/.openclaw/openclaw.json`。不确定时运行原生 `openclaw config file` 后显式传 `--config`。

**哪些情况不要用它来写？** 本地声明不等于能实际调用；需要验证厂商 API 或运行时实际模型，请用 [OpenClaw 官方工具](https://docs.openclaw.ai/gateway/config-agents/models)。含 JSON5 注释、`$include`、软硬链接、特殊共享权限或 ACL 时，请用[原生配置命令](https://docs.openclaw.ai/cli/config)。本工具维护自己的写锁，但不能锁住别的编辑器；应用前请关闭其他编辑器。写入仅支持受信任目录下由当前用户持有、权限为 `0600` 的普通 Linux 本地文件。需要保留扩展 ACL、xattr 或 SELinux 标签时使用原生工具。遇到 `directorySynced: false`，表示替换成功，但不能保证突然掉电后的持久性，应先重新检查结果。显式启用 `OPENCLAW_CONFIG_READONLY=1` 或 `OPENCLAW_NIX_MODE=1` 时绝不修改文件。变更单不含密钥，但包含路径与模型名，请在本地保存。

验证：`npm ci --offline --ignore-scripts` 后运行 `npm run check`，会实际打包、安装和运行生成的可执行入口。旧版 TUI 仅留在 `legacy/v0.1/`，不要按历史脚本安装。GitHub Actions 验收成功后提供 `clawtools-npm-tarball`（含 `.tgz` 与 SHA256SUMS），可核验后从本地安装，无需访问 npm 发布包。更多边界见[英文说明](README.md)。
