# Security Self-Assessment — `omni`

> **日期**：2026-12-22（UTC，依赖升级后） · **分支**：`main` · **扫描时提交**：`fa914a1`（vitest 4 + overrides 合并后；短哈希）
> **工具**：semgrep 1.190.0 · gitleaks 8.30.1 · trivy 0.77.0 · osv-scanner 2.8.0 · pip-audit 2.10.1（适用时）
> **性质**：自动化自检，**不是第三方审计、渗透测试、认证或 LLM 红队**。聚合报告（14 个仓库）：https://github.com/jiangyilun666/jiangyilun666/blob/main/SECURITY-REPORT.md

## 结果摘要

| 检查 | 结果 |
| --- | --- |
| semgrep（`p/security-audit`） | 0 |
| gitleaks（完整历史 + 工作区，redacted） | 0 条（复扫） |
| trivy（vuln + misconfig） | 0 漏洞 / 0 配置错误 |
| osv-scanner（lockfile/manifest） | **1 advisory / 1 package — 开放**（plist 3.1.0；见下） |
| pip-audit（Python，隔离 venv） | N/A（无 pyproject.toml） |

## 发现与处置

- **开放依赖债（已从 81 降到 1）**：完成两轮升级——**vitest 3.2.7 → 4.1.12**（PR #1 / commit `76ec845`；`@vitest/mocker`、`tinypool`、`vitest` 的旧版本告警消失；vitest 4 移除 `basic` reporter，已在 `package.json` 与 `tools/gen-machines.mjs` 改为 `dot`）与**定向 overrides**（PR #6 / commit `fa914a1`：`semver 7.7.4→7.8.6`、`tar 7.5.24→8.1.12`、`minimatch 9.0.9/10.2.6→11.0.20`，配置在 `pnpm-workspace.yaml` 的 `overrides`）。当前 OSV-Scanner 只剩 **1 条 advisory / 1 个包**：`plist 3.1.0` — GHSA-rwwr-mcmf-whxp（binary property-list parser 无界递归；OSV fixed 5.0.1）。
- **为什么 `plist` 未修**：最新 `electron-builder 26.18.0` / `app-builder-lib 26.18.0` 仍固定 `plist 3.1.0`；修复版 `plist 5.0.1` 是 **ESM-only**（`type: module`，exports 只有 import），而 app-builder-lib 以 CJS `require("plist")` 加载，强锁会破坏打包；无上游新版本可用。影响限于构建期 macOS plist 解析，不是运行时依赖；保留并如实记录。
- **为什么不强行升 `glob`**：`glob 7.2.3` 仍由 `@electron/asar 3.4.1`（electron-builder 26.18.0 固定）与旧 `rimraf` 使用；`@electron/asar` 用 glob 7 的回调 API，`@electron/asar 4` 是 ESM-only 且与 CJS 的 app-builder-lib 不兼容。最终 OSV 快照未再标记 glob（漏洞库当日有变化），因此未用 override 冒险替换。`minimatch 11` 只定向替换 9.0.9/10.2.6，保留 `@electron/asar` 的 3.1.5，避免破坏它的 `minimatch` 调用方式。
- **验证**：PR #1 与 PR #6 的 CI（verify / e2e / a11y / secret scanning）均 success；合并后 main CI 与 Security scan success。本地 `typecheck`、961 tests、`e2e:mock`、docs/machines、`vite build` 通过；`app-builder-lib` / `@electron/universal` / `node-gyp` 模块加载与 tar/minimatch 实际解析烟测通过。**桌面启动回归**：Electron 42 启动并加载 `dist/index.html#main`，窗口标题 `Omni`，首屏截图见 `security/desktop-smoke-2026-12-22.png`（自动启动 + 人工查看截图；不是完整人工交互回归）。`electron-builder --dir` 打包烟测因工具下载在当前网络挂起、未完成（见下）。
- semgrep 0 / gitleaks 0（沿用仓库既有 `.gitleaks.toml`）/ trivy 0（Trivy 未复现 pnpm 告警，以 OSV 为准）/ pip-audit N/A；复扫 OSV 为 1 条（plist）。
- 这是 14 个仓库中唯一仍有开放 advisory 的仓库，已从 81 降到 1（剩下 1 条为上游构建工具链阻塞）；未在扫描 harness 里掩盖。

## 覆盖范围与限制

- 覆盖范围：semgrep（`p/security-audit` 规则）、gitleaks（完整 Git 历史 + 工作区，redacted）、trivy（依赖漏洞 + 配置错误；未启用 secret 扫描器，避免与 gitleaks 重复）、osv-scanner（lockfile/manifest）、pip-audit（仅 Python 项目、隔离 venv）。
- **没有做**：DAST、模糊测试、LLM/prompt-injection 红队、人工逐行审计、完整的人工桌面交互回归；桌面启动只做了自动启动 + 截图检查；完整 `electron-builder` 安装包构建在当前网络未验证（`--dir` 因下载工具挂起）。**不是第三方审计、不是认证、不是渗透测试**。
- 依赖覆盖：`omni` 是 14 个仓库中唯一有真实运行时/构建依赖树的仓库，已有 `pnpm-lock.yaml`（本次已更新）；其余 JS 仓库无依赖，4 个 Python 仓库 `dependencies=[]`（仅有 dev 工具范围，由 Dependabot 管理）。`pip-audit` 审计安装环境。
- 规则库/漏洞库（semgrep registry、OSV、Trivy DB）会随时间变化，工具版本固定而**漏洞库快照不固定**，重跑结果可能变化。
- gitleaks 历史扫描包含测试夹具/生成物；已审阅的 `.gitleaks.toml` 允许项仅限测试材料（不得加入真实密钥）。
- trivy 没有复现 `omni` 的 pnpm 依赖告警，而 OSV-Scanner 复现了——不同工具对 lockfile 的覆盖不同；本报告以 OSV 结果为准。


## 复现

```bash
# Linux x86_64：安装固定版本工具（SHA-256 校验）并复扫
bash security/reproduce.sh --install

# 其他系统：按 security/README.md 安装相同版本后
bash security/reproduce.sh
```

输出在 `security/out/`（gitignored）；CI 工作流 `.github/workflows/security.yml` 每周与 push 时运行同一脚本，原始结果保留 14 天。更细的工具矩阵与聚合结论见 [aggregate report](https://github.com/jiangyilun666/jiangyilun666/blob/main/SECURITY-REPORT.md)。

---

*本报告由扫描结果 + 人工 triage 生成；如果数字、路径或处置有误，请开 issue 或发邮件到 3688079239@qq.com。安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告，不要在公开 issue 贴利用细节。*
