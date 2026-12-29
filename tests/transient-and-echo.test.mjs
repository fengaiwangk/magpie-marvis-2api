// 2026-12-30 三项移植的回归测试：
//   1. 上游 3000101（瞬时 invalid parameter）→ 必须回 503 让宿主换号，不当硬错误
//   2. model 回显收窄：只改「本槽位应返回的名字 / 请求名 / default / 同族」，
//      真的被换成别的模型时**必须原样透出**（否则面板永远看不到 swapped）
//   3. normalizeStreaming 只在请求 stream:true 时改 content-type

import test from "node:test"
import assert from "node:assert/strict"

import { loaderHook } from "../src/hooks/loader.mjs"
import { DISPLAY_BY_SLOT } from "../src/context.mjs"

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

async function loaderOf(options, switches) {
  const input = {
    magpie: {
      option: (_p, key) => (switches && key in switches ? switches[key] : undefined),
    },
  }
  const describe = await loaderHook(input, options)(async () => AUTH)
  assert.equal(typeof describe.fetch, "function")
  return describe
}

function send(server, model, stream = false) {
  return server.fetch(CHAT_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream, messages: [{ role: "user", content: "ping" }] }),
  })
}

function okJson(model) {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      model,
      choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  )
}

test("3000101 瞬时错误 → 503 可重试（不是 4xx 硬错误）", async () => {
  const stub = stubFetch(
    () =>
      new Response(JSON.stringify({ code: 3000101, msg: "invalid parameter" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
  )
  try {
    const s = await loaderOf()
    const res = await send(s, "hy4")
    assert.equal(res.status, 503, "3000101 必须回可重试的 503")
    const body = await res.json()
    assert.equal(body.error.code, "upstream_transient_invalid_parameter")
    assert.match(body.error.message, /换下一个账号/)
  } finally {
    stub.restore()
  }
})

test("本槽位应返回的名字会被回显成展示名", async () => {
  // deepseek-v4-pro-external 的实测落点就是 deepseek-v4.1-flash-external
  const stub = stubFetch(() => okJson("deepseek-v4.1-flash-external"))
  try {
    const s = await loaderOf()
    const res = await send(s, "deepseek-v4-pro-external")
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.model, DISPLAY_BY_SLOT["deepseek-v4-pro-external"])
  } finally {
    stub.restore()
  }
})

test("标签 default 占位符回显成请求的模型", async () => {
  const stub = stubFetch(() => okJson("default"))
  try {
    const s = await loaderOf()
    const res = await send(s, "hy4")
    const body = await res.json()
    assert.equal(body.model, DISPLAY_BY_SLOT["hy4"] ?? "hy4")
  } finally {
    stub.restore()
  }
})

test("真的被换成别的模型时原样透出（不抹掉 swapped 信号）", async () => {
  // 请求 hy4，上游回 hy4-flash —— 老实现会把这条改成 hy4，面板从此看不到换模型
  const stub = stubFetch(() => okJson("hy4-flash"))
  try {
    const s = await loaderOf()
    const res = await send(s, "hy4")
    const body = await res.json()
    assert.equal(body.model, "hy4-flash", "真换模型必须留着，不能被回显抹掉")
  } finally {
    stub.restore()
  }
})

test("非流式请求：上游 text/plain 不被改写成 text/event-stream", async () => {
  const stub = stubFetch(
    () =>
      new Response(JSON.stringify({ model: "hy4", choices: [] }), {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
  )
  try {
    const s = await loaderOf()
    const res = await send(s, "hy4", false)
    assert.equal(res.headers.get("content-type"), "text/plain")
  } finally {
    stub.restore()
  }
})

test("流式请求：上游 text/plain 仍归一成 text/event-stream", async () => {
  const stub = stubFetch(
    () =>
      new Response('data: {"model":"hy4","choices":[]}\n\n', {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
  )
  try {
    const s = await loaderOf()
    const res = await send(s, "hy4", true)
    assert.match(res.headers.get("content-type") ?? "", /event-stream/)
    await res.text()
  } finally {
    stub.restore()
  }
})
