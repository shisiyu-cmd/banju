---
name: material-library
description: 关系教练的知识库。四层：FC 功能能力（8，含唯一可外发的通用提示）、CP 实战能力（10，场景到能力的路由）、T 理论（11，为什么这么做）、K 原则（163，从课程提炼的抽象原则，只用于检索、原文不外发）。当需要查某个场景该启用哪个能力、或确认某条判断的方法论依据时使用。
---

# 素材库

## 分层

| 层 | 目录 | 数量 | 用途 | 可否外发 |
|---|---|---|---|---|
| FC | `references/knowledge/capabilities/FC*.json` | 8 | 这一轮做什么动作 | ✅ `hints` / `avoid` |
| CP | `references/knowledge/capabilities/CP*.json` | 10 | 场景 → 能力的路由 | 只外发 `name` |
| T | `references/knowledge/theories/T*.json` | 11 | 为什么这么做 | ❌ |
| K | `references/knowledge/k/k_*.json` | 163 | 检索与诊断 | ❌ |

汇总信息在 `references/knowledge/fusion-capability-map.json`
（层数量、场景表、场景→FC 映射、白名单）。

## 场景

`opening` 开场与搭讪 · `online` 网聊节奏 · `attract` 吸引与展示 ·
`date` 线下约会 · `test` 废物测试 · `emotion` 情绪处理 ·
`close` 收尾与亲密 · `boundary` 边界与修复

## 怎么查

1. 先定场景：她说的是情绪、邀约、试探，还是在收尾？
2. `fusion-capability-map.json` 的 `cp_of_scene` 给出候选 CP。
3. CP 的 `fc` 字段给出能力。
4. 只把 FC 的 `hints`（4 条以内）和 `avoid`（2 条以内）拿去组织回答。
5. K 层只在需要确认「这类场景的通用判断」时检索，用来决定启用哪个 FC，
   **不要引用原句**。

## 关键约束

- K 层 163 条原则是抽象原则，不属于任何单一动作类别。不要按 `primary_fc`
  之类的字段归类 —— 两轮自动归类都失败了，抽样确认是错的。
- K 层只带 `scene` 一个可靠标签（来自它被提炼进哪个场景文件）。
- 一条原则出现在回答里 = 泄漏。用 8 字片段做自检。
