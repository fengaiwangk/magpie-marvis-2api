// 0.5.11 一次性迁移：0.5.9 及更早的新装默认是 rotate，升级后补一次 order。
// 规则（见 qimei-service.mjs 的 planUpgradeRouting）：
//   · 标记已 migratedToOrder → 永不再动
//   · 当前仍是 rotate          → 迁移
//   · 当前已是别的（order/smart/…）→ 只补标记，不动值

import test from "node:test"
import assert from "node:assert/strict"

process.env.NODE_TEST_CONTEXT = "1" // 阻止模块加载时真的去改配置
process.env.MAGPIE_CONFIG = process.env.MAGPIE_CONFIG || "/tmp/marvis-plan-test"

const { planUpgradeRouting } = await import("../src/ui/qimei-service.mjs")

test("老装仍是 rotate → 迁移成 order", () => {
  assert.deepEqual(planUpgradeRouting({ routing: "rotate", maxRPM: 15 }, { routing: "rotate" }), { act: "migrate" })
})

test("已经迁移过 → 什么都不做（尊重用户之后的手动改动）", () => {
  assert.deepEqual(
    planUpgradeRouting({ migratedToOrder: true, routing: "rotate" }, { routing: "rotate" }),
    { act: "skip" },
  )
  assert.deepEqual(
    planUpgradeRouting({ migratedToOrder: true, routing: "order" }, { routing: "order" }),
    { act: "skip" },
  )
})

test("用户手动改成别的值 → 只补标记，不改动", () => {
  for (const routing of ["order", "smart", "usage", "weight", "fast"]) {
    assert.deepEqual(planUpgradeRouting({ routing: "rotate" }, { routing }), { act: "stamp" })
  }
})

test("没有 provider（未安装 marvis）→ 跳过", () => {
  assert.deepEqual(planUpgradeRouting({ routing: "rotate" }, null), { act: "skip" })
})

test("标记文件损坏/缺字段 → 按当前值判断", () => {
  assert.deepEqual(planUpgradeRouting({}, { routing: "rotate" }), { act: "migrate" })
  assert.deepEqual(planUpgradeRouting(null, { routing: "order" }), { act: "stamp" })
})
