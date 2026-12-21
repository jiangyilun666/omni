# Security Self-Assessment — `omni`

> **日期**：2026-12-21（UTC 基线） · **分支**：`main` · **扫描时提交**：`c4e91cb60401`（短哈希）
> **工具**：semgrep 1.190.0 · gitleaks 8.30.1 · trivy 0.77.0 · osv-scanner 2.8.0 · pip-audit 2.10.1（适用时）
> **性质**：自动化自检，**不是第三方审计、渗透测试、认证或 LLM 红队**。聚合报告（14 个仓库）：https://github.com/jiangyilun666/jiangyilun666/blob/main/SECURITY-REPORT.md

## 结果摘要

| 检查 | 结果 |
| --- | --- |
| semgrep（`p/security-audit`） | 0 |
| gitleaks（完整历史 + 工作区，redacted） | 0 条（复扫） |
| trivy（vuln + misconfig） | 0 漏洞 / 0 配置错误 |
| osv-scanner（lockfile/manifest） | **81 advisories / 10 packages — 开放**（见下） |
| pip-audit（Python，隔离 venv） | N/A（无 pyproject.toml） |

## 发现与处置

- **开放依赖债（必须如实记录）**：OSV-Scanner 在 `pnpm-lock.yaml` 上报告 **81 条 advisory / 10 个包**，其中 `electron 33.4.11` 46 条、`tar 7.5.24` 22 条，其余为 `extract-zip`(2)、`minimatch`(2×2 个版本)、`@vitest/mocker`(2)、`tinypool`(2)、`glob`(1)、`semver`(1)、`vitest`(1)。OpenSSF Scorecard 的独立快照显示 78 条（统计聚合不同）；两者都说明**开放依赖债**。
- 这些是 `devDependencies`（Electron/Vitest/构建链）为主；OMNI 仍是未发布 alpha，但桌面端会打包 Electron，不能视为"无风险"。Dependabot 已开 PR：#2 electron 33→42（CI 通过）、#1 vitest 3→4（CI 失败）、#4 npm group 7 项（CI 失败）。**没有自动合并**任何 major 升级；需要维护者评估/回归后再合。
- semgrep 0 / gitleaks 0（沿用仓库既有 `.gitleaks.toml`）/ trivy 0（Trivy 未复现 pnpm 告警，以 OSV 为准）/ pip-audit N/A。
- 这是本次 14 个仓库中**唯一有实质开放漏洞**的仓库；修复它是下一步，不在扫描 harness 里掩盖。

## 覆盖范围与限制

- 覆盖范围：semgrep（`p/security-audit` 规则）、gitleaks（完整 Git 历史 + 工作区，redacted）、trivy（依赖漏洞 + 配置错误；未启用 secret 扫描器，避免与 gitleaks 重复）、osv-scanner（lockfile/manifest）、pip-audit（仅 Python 项目、隔离 venv）。
- **没有做**：DAST、模糊测试、LLM/prompt-injection 红队、人工逐行审计、依赖升级的运行时回归；**不是第三方审计、不是认证、不是渗透测试**。
- 依赖覆盖受 lockfile 限制：仅 `omni` 提交了锁文件；Python 仓库只有 `pyproject.toml`（`pip-audit` 审计隔离环境里解析出的依赖）；多个 JS 仓库没有 lockfile，OSV/Trivy 可能找不到包源——"扫描无发现"不等于"依赖干净"。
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
