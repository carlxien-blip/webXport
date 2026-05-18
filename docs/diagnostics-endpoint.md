# 失败诊断上报 endpoint

扩展端在 `src/background/platform-report.ts` 的 `reportFailedRun()` 会调这个接口。
本文档给后端实现者用。

## 接口

`POST /api/diagnostics/report`

- Host：`webxport.cn`（开发期：`http://39.105.33.77:8080`，与 `/api/platforms/report` 同源）
- Content-Type：`application/json`
- 鉴权：不需要（同 `/api/platforms/report` 设计，纯匿名上报）
- CORS：允许 `chrome-extension://*` Origin

## 请求体

```ts
{
  reportedAt: string,         // ISO 8601 UTC
  extensionVersion: string,   // e.g. "0.2.3"
  domain: string,             // target site hostname only, e.g. "qianchuan.jinritemai.com"
  error: string,              // up to 1000 chars
  chains: [
    {
      confidence: "high" | "medium" | "low",
      submit?: {
        host: string,
        path: string,
        method: string,
        contentType?: string,
        bodyKeys?: string[],     // JSON body 顶层 key 名（不含 value）
        queryKeys?: string[],    // URL query key 名（不含 value）
      },
      polls: [/* 同 submit shape */],
      final: /* 同 submit shape */,
      reasons: string[],         // detectChain 写的判定原因，调试用
    }
  ],
  logs: [
    {
      level: "log" | "warn" | "error",
      ts: string,                // ISO 8601 UTC
      message: string,           // 已被扩展端截断到 ≤2000 字符
    }
  ]
}
```

## 响应

任何 2xx 都算成功——扩展端 fire-and-forget。建议返回：

```json
{ "ok": true }
```

## 数据敏感度

设计目标：**绝不传请求 body 内容、不传响应数据、不传账号信息**。
扩展端 `sanitizeReq()` 已做处理；后端可视为已脱敏，直接落库即可。

## 建议表结构

```sql
CREATE TABLE error_reports (
  id              BIGSERIAL PRIMARY KEY,
  reported_at     TIMESTAMPTZ NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  extension_ver   TEXT NOT NULL,
  domain          TEXT NOT NULL,
  error_message   TEXT NOT NULL,
  payload         JSONB NOT NULL,        -- chains + logs 原样存
  source_ip_hash  TEXT,                  -- IP 的 sha256 取前 16 位即可，用于去重不还原
  resolved        BOOLEAN DEFAULT FALSE  -- Carl 处理过就标 true
);

CREATE INDEX ON error_reports (domain, received_at DESC);
CREATE INDEX ON error_reports (resolved, received_at DESC);
```

## 节流

扩展端按 `(scriptId, error 前 80 字符)` 1 小时内只上报 1 次。后端**无需**再节流，但
可加每 IP 每分钟硬上限（如 10 条）防恶意刷。

## 验证

后端跑起来后，扩展端打个失败：

```sh
curl -X POST http://localhost:8080/api/diagnostics/report \
  -H 'Content-Type: application/json' \
  -d '{
    "reportedAt": "2026-05-18T10:00:00Z",
    "extensionVersion": "0.2.3",
    "domain": "test.example.com",
    "error": "poll exhausted",
    "chains": [],
    "logs": []
  }'
```

返回 `{"ok": true}` 即可。
