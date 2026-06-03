# 自动 Bug 修复 Pipeline（设计草案）

> Status: 📐 设计阶段，未实施
> Date: 2026-06-01
> 触发条件：用户量稳定 >50 + 每天 >10 个诊断报告，**当前 < 50 用户阶段不上**

## 背景

诊断包入库后，目前是 Carl 手动看 + Claude 协助修。
人不在时窗口积压；远期想让大部分修复无人值守。

## 核心原则

1. **不要 AI 共谋盲点**——独立的 Reviewer AI 用不同模型（Claude vs DeepSeek）
2. **Scope isolation**——平台 A 的修复不能 touch 平台 B 或 shared 代码
3. **真实用户成功率 > LLM 自评**——canary 10% 用户跑过的数据，比测试套件更准
4. **共享核心 bug 要人 approve**——大爆炸半径必须有人闸门

## Pipeline 设计

```
诊断包入库
   ↓
[Triage AI]：判断 bug 类型
   ├─ A 类：单平台规则问题 (~90%)  ──→ 快车道（全自动）
   └─ B 类：共享核心 bug (~10%)    ──→ 慢车道（半自动 + 人 approve）
```

### 快车道（A 类：单平台规则）

```
[Fix AI] 只改 rules.ts 里那个平台的条目
  ↓
[Reviewer AI(DeepSeek)] 校验：
  ✅ 改动是否只 touch 这一个平台？
  ❌ 有动到 shared 代码？拦下，转 B 类
  ❌ 有动到其他平台？拦下
  ↓
推 canary 通道（10% 用户）→ 等 24h
  ↓
比较 canary vs stable 该平台的脚本成功率
  ├─ canary ≥ stable → 自动 promote stable
  ├─ canary < stable → 自动 rollback + 通知 Carl
  └─ ±2% 误差范围 → 不动，发邮件让 Carl 决定
```

### 慢车道（B 类：共享核心 bug）

```
[Fix AI(Claude)] 写补丁 + 写回归测试
  ↓
[Reviewer AI(DeepSeek)] 独立 code review：
  - 补丁逻辑是否正确？
  - 测试覆盖是否够？（必须包含真实出错的输入 fixture）
  - 风险评估：影响哪些平台？
  ↓
[CI] 跑全部回归测试（test/）+ typecheck + build
  ↓
打 staging ZIP → 推 10% canary 用户（extension-version.json 加灰度标记）
  ↓
24h 后比较所有平台的成功率
  ├─ 任何平台下降 >2% → 拦下，不推 stable，通知 Carl
  └─ 所有平台都没变差 → 进入下一步
  ↓
📧 Carl 收邮件：
   "准备发 v0.3.5。
    Diff link: ...
    回归测试: 75/75 通过
    Canary 24h: 所有 5 个平台成功率持平或提升
    [👍 Approve & Ship] [👀 看 diff 再决定] [❌ Reject]"
  ↓
Carl 点 Approve（5 秒）
  ↓
推全量 extension-version.json → 用户 popup 弹「有新版」提示
```

## 安全机制对照表

| 机制 | 拦截什么 |
|---|---|
| Scope isolation reviewer | 拆东墙补西墙 |
| 不同模型的 Reviewer AI | AI 共谋盲点 |
| 全平台回归测试 | 既有平台被破坏 |
| Canary 10% + 真实成功率 | 测试通过但生产挂 |
| Stable 推送前 Carl 点 approve（仅慢车道） | 灾难性误判 |
| 卡死 / 异常自动 rollback | 推错后还能撤 |

## 实施工作量估计

| 模块 | 时长 |
|---|---|
| Triage AI（分类 A/B 类）| 4h |
| Fix AI（写补丁 + 测试）| 6h |
| Reviewer AI（独立审）| 4h |
| CI 流水线集成 | 3h |
| Canary 成功率对比逻辑 | 3h |
| Approve 邮件 + 一键 deploy | 4h |
| Extension 端「有新版」提示增强 | 2h |
| **合计** | **26h 实际开发** |

## 何时开始建

不要立刻做。触发条件：

- ✅ ≥50 个付费用户
- ✅ 每天 ≥10 个有效诊断报告
- ✅ Carl 自己感觉「每周花 >2 小时处理 bug 修复」
- ✅ Phase 1 维护 Agent（已建）连续跑 ≥2 个月、判断准确度 ≥80%

任何一条没满足，先专注冷启动。

## 相关代码位置

- 诊断入库：`webxport-site/app/api/diagnostics/report/route.ts`
- 现有规则系统：`webxport-site/lib/rules/`, `webXport/src/shared/rules.ts`
- Canary 灰度：`webxport-site/lib/rules/service.ts`（promoteCanaryToStable / rollbackStable）
- 维护 Agent（Phase 1）：`webxport-site/lib/agent/triage.ts`
- 回归测试：`webXport/test/`（67 个 test 锁定 chain 检测 + URL 提取 + 参数检测）
- 版本更新检查：`webXport/src/background/update-check.ts`
