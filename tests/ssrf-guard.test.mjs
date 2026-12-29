// isPrivateIp —— 图片外链的 SSRF 闸门
//
// 2026-12-30 重写 IPv6 分支后的回归测试。重点不是「哪些地址该拦」，
// 而是「十六进制写法的 IPv4-mapped 与 NAT64 曾经全放行」这条真实漏洞：
//   ::ffff:7f00:1        → 127.0.0.1
//   ::ffff:a9fe:a9fe     → 169.254.169.254（云元数据）
//   64:ff9b::7f00:1      → NAT64 到 127.0.0.1
// 老实现只匹配 `::ffff:1.2.3.4` 这种点分写法，以上三条都能打到本机面板/网关。

import test from "node:test"
import assert from "node:assert/strict"
import { isPrivateIp } from "../src/marvis/images.mjs"

const priv = [
  // IPv6 基本形态
  "::",
  "::1",
  "0:0:0:0:0:0:0:1",
  "0:0:0:0:0:0:0:0",
  // IPv4-mapped（点分 + 十六进制）
  "::ffff:127.0.0.1",
  "::ffff:7f00:1",
  "::ffff:169.254.169.254",
  "::ffff:a9fe:a9fe",
  "::ffff:10.0.0.1",
  "::ffff:192.168.1.1",
  // NAT64
  "64:ff9b::7f00:1",
  "64:ff9b::a9fe:a9fe",
  "64:ff9b::c0a8:1",
  "64:ff9b:1::1",
  // 6to4 / Teredo / 文档 / 丢弃
  "2002:7f00:1::",
  "2002:c0a8:101::1",
  "2001:0:1234:5678:9abc:def0:1234:5678",
  "2001:db8::1",
  "3fff::1",
  "100::1",
  // 唯一本地 / 链路本地 / 站点本地 / 组播
  "fc00::1",
  "fd12:3456:789a::1",
  "fe80::1",
  "fec0::1",
  "ff02::1",
  "ff00::",
  // 畸形：展不开的一律不放行
  ":::",
  "1:2:3:4:5:6:7:8:9",
  "gggg::1",
  // IPv4 既有规则（不应被这次改动影响）
  "0.0.0.0",
  "10.1.2.3",
  "127.0.0.1",
  "100.64.0.1",
  "169.254.169.254",
  "172.16.0.1",
  "172.31.255.255",
  "192.168.0.1",
  "192.0.2.1",
  "198.18.0.1",
  "203.0.113.1",
  "224.0.0.1",
  "255.255.255.255",
]

const pub = [
  // 公网 IPv6
  "2001:4860:4860::8888", // Google DNS
  "2606:4700:4700::1111", // Cloudflare DNS
  "2400:3200::1", // 阿里 DNS
  // IPv4-mapped / NAT64 指向公网，必须放行
  "::ffff:8.8.8.8",
  "::ffff:808:808",
  "64:ff9b::808:808",
  "64:ff9b::101:101",
  // 公网 IPv4
  "8.8.8.8",
  "1.1.1.1",
  "172.15.0.1",
  "172.32.0.1",
  "192.169.0.1",
  "100.63.255.255",
  "100.128.0.1",
]

test("私网 / 保留 / 内嵌私网 IPv4 的 IPv6 地址一律拦截", () => {
  for (const ip of priv) {
    assert.equal(isPrivateIp(ip), true, `${ip} 应被拦截`)
  }
})

test("公网地址（含 IPv4-mapped / NAT64 到公网）放行", () => {
  for (const ip of pub) {
    assert.equal(isPrivateIp(ip), false, `${ip} 应放行`)
  }
})

test("zone id 与大小写不影响判定", () => {
  assert.equal(isPrivateIp("FE80::1%eth0"), true)
  assert.equal(isPrivateIp("::FFFF:7F00:1"), true)
  assert.equal(isPrivateIp("2606:4700:4700::1111%wlan0"), false)
})
