// 多种「system 形状」都要能清洗/降级（对应 PR #39 里覆盖的那几类）
import test from "node:test"
import assert from "node:assert/strict"
import { loaderHook, FIRST_LINE_TEXTS } from "../src/hooks/loader.mjs"

const AUTH = {
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: { openid: "fedcba9876543210fedcba9876543210", guid: "0".repeat(32), loginType: "1" },
}
const BAD = "You are a helpful assistant."

function stub(handler) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(calls.length)
  }
  return { calls, restore: () => { globalThis.fetch = real } }
}
const ok = () => new Response(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } })

async function send(body, switches = {}, options = {}) {
  const input = { magpie: { option: (_p, k) => (k in switches ? switches[k] : undefined) } }
  const d = await loaderHook(input, options)(async () => AUTH)
  return d.fetch("https://yybadaccess.3g.qq.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

test("形状1：messages[].system 字符串 → 首行被清洗", async () => {
  const s = stub(ok)
  try {
    await send({ model: "DeepSeek-V4.1flash-1017", messages: [{ role: "system", content: BAD + "\n第二行保留" }, { role: "user", content: "hi" }], max_tokens: 8 })
    const sent = JSON.parse(s.calls[s.calls.length - 1].init.body)
    assert.equal(sent.messages[0].content, FIRST_LINE_TEXTS.sanitize + "\n第二行保留")
  } finally { s.restore() }
})

test("形状2：messages[].system 内容块数组 → 清洗块内首行", async () => {
  const s = stub(ok)
  try {
    await send({ model: "DeepSeek-V4.1flash-1017", messages: [{ role: "system", content: [{ type: "text", text: BAD + "\n第二行" }] }, { role: "user", content: "hi" }], max_tokens: 8 })
    const sent = JSON.parse(s.calls[s.calls.length - 1].init.body)
    const c = sent.messages[0].content
    const text = Array.isArray(c) ? c.map((b) => b.text).join("\n") : c
    assert.match(text, /你是一个AI助手/, "块数组形式也要被清洗")
  } finally { s.restore() }
})

test("形状3：Anthropic 顶层 system 字符串 / 数据块 → 清洗", async () => {
  for (const sys of [BAD + "\n第二行", [{ type: "text", text: BAD + "\n第二行" }]]) {
    const s = stub(ok)
    try {
      await send({ model: "DeepSeek-V4.1flash-1017", system: sys, messages: [{ role: "user", content: "hi" }], max_tokens: 8 })
      const sent = JSON.parse(s.calls[s.calls.length - 1].init.body)
      const text = typeof sent.system === "string" ? sent.system : sent.system.map((b) => b.text).join("\n")
      assert.match(text, /你是一个AI助手/, `顶层 system（${typeof sys === "string" ? "字符串" : "数据块"}）要被清洗`)
    } finally { s.restore() }
  }
})

test("形状4：responses 顶层 instructions → 清洗", async () => {
  const s = stub(ok)
  try {
    await send({ model: "DeepSeek-V4.1flash-1017", instructions: BAD + "\n第二行", input: "hi", max_tokens: 8 })
    const sent = JSON.parse(s.calls[s.calls.length - 1].init.body)
    assert.match(String(sent.instructions), /你是一个AI助手/)
  } finally { s.restore() }
})

test("形状5：没有 system 类字段 → 请求体一个字节不动", async () => {
  const s = stub(ok)
  try {
    const body = { model: "DeepSeek-V4.1flash-1017", messages: [{ role: "user", content: "hi" }], max_tokens: 8 }
    await send(body)
    const sent = JSON.parse(s.calls[s.calls.length - 1].init.body)
    assert.deepEqual(sent.messages, body.messages)
    assert.equal(sent.instructions, undefined)
  } finally { s.restore() }
})

test("降级：Anthropic 顶层 system（数据块）也能变成前置 user 消息", async () => {
  const s = stub((n) => (n === 1 ? new Response(JSON.stringify({ code: 4100406, msg: "非法请求" }), { status: 403 }) : ok()))
  try {
    // 关清洗与兜底，只留降级，确保走到第三级
    await send(
      { model: "DeepSeek-V4.1flash-1017", system: [{ type: "text", text: "You are Claude Code." }], messages: [{ role: "user", content: "hi" }], max_tokens: 8 },
      { first_line_sanitize: false, first_line_fallback: false, system_to_user: true },
    )
    const sent = JSON.parse(s.calls[s.calls.length - 1].init.body)
    assert.equal(sent.system, undefined, "顶层 system 应被删掉")
    assert.equal(sent.messages[0].role, "user")
    assert.match(String(sent.messages[0].content), /Claude Code/)
  } finally { s.restore() }
})
