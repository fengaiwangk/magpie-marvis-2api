// tests/system-downgrade.test.mjs —— system_downgrade 开关（issue #37）
//
// 2026-12-28 起上游拒绝任何非空 system / developer / instructions / 顶层 system
// （403 4100406 非法请求），换首行兜底不再有效。开关默认开：
//   · messages 里的 system / developer 抽出来，合并成一条独立的前置 user 消息
//   · /v1/responses 的顶层 instructions、/v1/messages 的顶层 system 同样处理
//   · 原字段删掉，其余消息顺序不变
//   · 开关关掉 = 回到 0.5.8 原生行为（原样转发）
//
// 全部离线：mock 掉 globalThis.fetch，不碰真实上游。

import test from "node:test"
import assert from "node:assert/strict"

import { loaderHook } from "../src/hooks/loader.mjs"

const CHAT_URL = "https://yybadaccess.3g.qq.com/v1/chat/completions"

const AUTH = Object.freeze({
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: {
    openid: "fedcba9876543210fedcba9876543210",
    guid: "0".repeat(32),
    loginType: "1",
  },
})

function stubFetch(handler) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: typeof input === "string" ? input : String(input), init: init ?? {} })
    return handler(input, init ?? {})
  }
  return {
    calls,
    restore: () => {
      globalThis.fetch = real
    },
  }
}

function upstreamOk() {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      model: "DeepSeek-V4.1flash-1017",
      choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  )
}

async function loaderOf(options, switches) {
  const input = {
    magpie: {
      option: (_provider, key) => (switches && key in switches ? switches[key] : undefined),
    },
  }
  const describe = await loaderHook(input, options)(async () => AUTH)
  assert.equal(typeof describe.fetch, "function", "loader 必须返回 fetch")
  return describe
}

function requestWithBody(fields) {
  return {
    url: CHAT_URL,
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "DeepSeek-V4.1flash-1017", stream: false, ...fields }),
    },
  }
}

async function sentBody(loader, req, restore) {
  try {
    await loader.fetch(req.url, req.init)
    assert.equal(restore.calls.length, 1, "必须转发一次上游")
    return JSON.parse(restore.calls[0].init.body)
  } finally {
    restore.restore()
  }
}

test("默认开：messages 里的 system 变成一条独立的前置 user 消息", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({
    messages: [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "ping" },
    ],
  })
  const sent = await sentBody(await loaderOf(), req, s)
  assert.deepEqual(sent.messages, [
    { role: "user", content: "You are a helpful assistant." },
    { role: "user", content: "ping" },
  ])
  assert.ok(!sent.messages.some((m) => m.role === "system" || m.role === "developer"))
})

test("developer 角色也降级，且夹在中间的 system 也能抽出来", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({
    messages: [
      { role: "user", content: "u1" },
      { role: "developer", content: "dev rules" },
      { role: "assistant", content: "a1" },
      { role: "system", content: "sys rules" },
      { role: "user", content: "u2" },
    ],
  })
  const sent = await sentBody(await loaderOf(), req, s)
  assert.deepEqual(sent.messages, [
    { role: "user", content: "dev rules\n\nsys rules" },
    { role: "user", content: "u1" },
    { role: "assistant", content: "a1" },
    { role: "user", content: "u2" },
  ])
})

test("system 是内容块数组时，各 text 块合并成一条前置 user", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({
    messages: [
      {
        role: "system",
        content: [
          { type: "text", text: "first block" },
          { type: "text", text: "second block" },
        ],
      },
      { role: "user", content: "ping" },
    ],
  })
  const sent = await sentBody(await loaderOf(), req, s)
  assert.deepEqual(sent.messages[0], { role: "user", content: "first block\nsecond block" })
  assert.deepEqual(sent.messages[1], { role: "user", content: "ping" })
})

test("Anthropic 顶层 system（字符串）→ 前置 user，顶层字段删除", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({
    system: "You are Claude Code.",
    messages: [{ role: "user", content: "ping" }],
  })
  const sent = await sentBody(await loaderOf(), req, s)
  assert.equal("system" in sent, false)
  assert.deepEqual(sent.messages, [
    { role: "user", content: "You are Claude Code." },
    { role: "user", content: "ping" },
  ])
})

test("Anthropic 顶层 system（数据块数组）→ 只取 text 块", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({
    system: [
      { type: "text", text: "block one" },
      { type: "text", text: "block two" },
    ],
    messages: [{ role: "user", content: "ping" }],
  })
  const sent = await sentBody(await loaderOf(), req, s)
  assert.equal("system" in sent, false)
  assert.equal(sent.messages[0].content, "block one\n\nblock two")
})

test("/v1/responses 顶层 instructions → 前置 user，instructions 删除", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({
    instructions: "You are Codex.",
    input: "ping",
  })
  const sent = await sentBody(await loaderOf(), req, s)
  assert.equal("instructions" in sent, false)
  assert.deepEqual(sent.messages, [{ role: "user", content: "You are Codex." }])
})

test("没有 system / developer / instructions → 请求体不变", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({ messages: [{ role: "user", content: "ping" }] })
  const sent = await sentBody(await loaderOf(), req, s)
  assert.deepEqual(sent.messages, [{ role: "user", content: "ping" }])
  assert.equal("instructions" in sent, false)
})

test("开关关掉：原样保留 system（0.5.8 行为）", async () => {
  const s = stubFetch(() => upstreamOk())
  const req = requestWithBody({
    messages: [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "ping" },
    ],
  })
  const sent = await sentBody(await loaderOf(undefined, { system_downgrade: false }), req, s)
  assert.deepEqual(sent.messages, [
    { role: "system", content: "You are a helpful assistant." },
    { role: "user", content: "ping" },
  ])
})
