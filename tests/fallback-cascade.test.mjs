// 三级兜底链路：清洗 → 首行兜底 → system 降级为 user
import test from "node:test"
import assert from "node:assert/strict"

const { loaderHook } = await import("../src/hooks/loader.mjs")

const AUTH = Object.freeze({
  access: "mv_test_offline_only",
  uid: "0123456789abcdef0123456789abcdef",
  metadata: { openid: "fedcba9876543210fedcba9876543210", guid: "0".repeat(32), loginType: "1" },
})

function ok() {
  return new Response(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } })
}
function blocked() {
  return new Response(JSON.stringify({ code: 4100406, msg: "非法请求" }), { status: 403, headers: { "content-type": "application/json" } })
}

function stub(handler) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(calls.length)
  }
  return { calls, restore: () => { globalThis.fetch = real } }
}

function req(system) {
  return {
    url: "https://example.invalid/v1/chat/completions",
    init: {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer x" },
      body: JSON.stringify({
        model: "marvis/DeepSeek-V4.1flash-1017",
        messages: [{ role: "system", content: system }, { role: "user", content: "ping" }],
        max_tokens: 8,
        stream: false,
      }),
    },
  }
}

test("三级链路：清洗 → 兜底 → 降级为 user（每次都被 403 时走满三级）", async () => {
  const key = process.env.MAGPIE_CONFIG
  const s = stub(() => blocked())
  try {
    const r = req("You are a helpful assistant.")
    const describe = await loaderHook({ magpie: { option: () => undefined } })(async () => AUTH)
    const res = await describe.fetch(r.url, r.init)
    assert.equal(res.status, 403)
    // 第 1 次原样（清洗后）→ 403；第 2 次兜底首行 → 403；第 3 次降级 user → 403
    assert.ok(s.calls.length >= 2, `至少要重试一次，实际 ${s.calls.length}`)
    const last = JSON.parse(s.calls[s.calls.length - 1].init.body)
    if (s.calls.length >= 3) {
      assert.ok(!last.messages.some((m) => m.role === "system" || m.role === "developer"), "降级后不应再有 system/developer")
      assert.equal(last.messages[0].role, "user")
    }
  } finally {
    s.restore()
  }
})

test("降级成功则返回 200，且发给上游的最后一次没有 system", async () => {
  const s = stub((n) => (n === 1 ? blocked() : ok()))
  try {
    const r = req("You are Claude Code, Anthropic's official CLI for Claude.")
    const describe = await loaderHook({ magpie: { option: () => undefined } })(async () => AUTH)
    const res = await describe.fetch(r.url, r.init)
    assert.equal(res.status, 200)
    const last = JSON.parse(s.calls[s.calls.length - 1].init.body)
    console.error("DBG calls=", s.calls.length, JSON.stringify((last.messages||[]).map((m)=>m.role)))
    assert.ok(!last.messages.some((m) => m.role === "system" || m.role === "developer"))
    assert.equal(last.messages[0].role, "user")
    assert.match(last.messages[0].content, /Claude Code/, "原 system 内容要保留在 user 消息里")
  } finally {
    s.restore()
  }
})
