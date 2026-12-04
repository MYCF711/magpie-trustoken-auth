// tests/darwin-local.test.mjs —— 锁死「本机 AiPy 客户端」这条路在 macOS 上真的走得通
//
//   node --test
//
// 为什么要有这组（issue #37，2026-12-04）：插件原本只有 Windows 实现，三处直接短路：
//   · `aipyDbPath()` 只认 %APPDATA% / %USERPROFILE% ⇒ macOS 返回空串，
//     `readTrustokenToken()` / `readAipyApiKey()` / `readAipyProfile()` 全部读不到 ⇒「本机登录」失败
//   · `findAipyPort()` 开头 `if (!isWin) return null`
//   · `ensureAipyTasks()` 开头 `if (!isWin) return {...跳过}`
// 三个都不报错 —— 症状只是「一直显示 not signed in」「每日任务永远不创建」，
// 用户和作者都看不到一句关于平台的提示。所以这三条要各钉一条，外加进程探测的解析。
//
// 这里的判据都是**纯函数/可注入依赖**的形式，Windows CI 与 macOS 上都跑得出同一个结果。

import assert from "node:assert/strict"
import test from "node:test"
import path from "node:path"
import { readFileSync } from "node:fs"

import {
  aipyDbPath,
  aipyLocalSupported,
  AIPY_MAC_BINARY,
  macLocalPorts,
  winLocalPorts,
} from "../src/aipy-local.mjs"

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8")

// 真实命令输出里的换行 —— 不在源码里写裸的 \n，避免被当成转义吃掉
const LF = "\n"
const CRLF = "\r\n"

// ── ① 数据库路径 ────────────────────────────────────────────────────────

test("aipyDbPath: macOS 走 ~/Library/Application Support/aipy-pro/aipy", () => {
  const home = "/Users/helix"
  assert.equal(
    aipyDbPath("darwin", {}, home),
    path.join(home, "Library", "Application Support", "aipy-pro", "aipy"),
  )
})

test("aipyDbPath: macOS 不看 APPDATA / USERPROFILE（它们是 Windows 的变量）", () => {
  // 有人在 macOS 的 shell 里设了这两个变量（从 Windows 带的 dotfiles），不该被它带偏
  const home = "/Users/helix"
  const got = aipyDbPath("darwin", { APPDATA: "/tmp/nope", USERPROFILE: "/tmp/nope2" }, home)
  assert.equal(got, path.join(home, "Library", "Application Support", "aipy-pro", "aipy"))
})

test("aipyDbPath: Windows 仍走 %APPDATA%\\aipy-pro\\aipy，没 APPDATA 退到 USERPROFILE", () => {
  assert.equal(
    aipyDbPath("win32", { APPDATA: "C:\\Users\\w\\AppData\\Roaming" }, "/c/Users/w"),
    path.join("C:\\Users\\w\\AppData\\Roaming", "aipy-pro", "aipy"),
  )
  assert.equal(
    aipyDbPath("win32", { USERPROFILE: "C:\\Users\\w" }, "/c/Users/w"),
    path.join("C:\\Users\\w", "AppData", "Roaming", "aipy-pro", "aipy"),
  )
  assert.equal(aipyDbPath("win32", {}, "/c/Users/w"), "", "两个变量都没有 ⇒ 空串（调用方降级）")
})

test("aipyDbPath: Linux 返回空串 —— 官方没有 Linux 客户端，不假装试过", () => {
  assert.equal(aipyDbPath("linux", {}, "/home/x"), "")
})

// ── ② 平台判据 ──────────────────────────────────────────────────────────

test("aipyLocalSupported: 只有 win32 / darwin 有本机客户端", () => {
  assert.equal(aipyLocalSupported("win32"), true)
  assert.equal(aipyLocalSupported("darwin"), true)
  for (const p of ["linux", "freebsd", "openbsd", "android"]) {
    assert.equal(aipyLocalSupported(p), false, `${p} 不该被当成有客户端`)
  }
})

test("源码锁：三处短路都改成按平台判断了，没有残留 !isWin", () => {
  const src = read("src/aipy-local.mjs")
  assert.ok(!/const isWin\b/.test(src), "不该再有 isWin 这个只有 Windows 的开关")
  assert.ok(!/if \(!isWin\)/.test(src), "不该再有 `if (!isWin) return` 这类短路（issue #37 的根因）")
  assert.match(src, /aipyLocalSupported\(\)/, "findAipyPort / ensureAipyTasks 应走 aipyLocalSupported()")
  assert.match(src, /process\.platform === "darwin"/, "findAipyPort 应有 darwin 分支")
})

// ── ③ macOS 进程与端口探测 ──────────────────────────────────────────────

test("AIPY_MAC_BINARY 是 app bundle 里的可执行文件（pgrep -f 要能匹配上）", () => {
  assert.equal(AIPY_MAC_BINARY, "AiPy Pro.app/Contents/MacOS/AiPy Pro")
  assert.ok(AIPY_MAC_BINARY.includes(" "), "路径里带空格 —— 所以必须用 argv 传参，不能拼 shell 字符串")
})

test("macOS 端口探测：pgrep / lsof 都走 argv 数组，路径里的空格不会被 shell 拆开", () => {
  const src = read("src/aipy-local.mjs")
  // 拼字符串的写法（`pgrep -f "${...}"`）会在 AiPy Pro 的空格处被切断
  assert.match(
    src,
    /run\(\s*"pgrep"\s*,\s*\[/,
    "pgrep 必须用 argv 形式（issue #37 实测：拼 shell 字符串匹配不到 AiPy Pro）",
  )
  assert.match(src, /run\(\s*"lsof"\s*,\s*\[/, "lsof 同样要 argv 形式")
  assert.ok(!/execSync\(\s*`pgrep/.test(src), "不该用 execSync 拼 pgrep 命令串")
  assert.ok(!/execSync\(\s*`lsof/.test(src), "不该用 execSync 拼 lsof 命令串")
})

test("macLocalPorts：真实 lsof 输出解析 —— 去重、只认 127.0.0.1 的 LISTEN", () => {
  // issue #37 的原件形状（macOS 上的 AiPy Pro 2.2.0）
  const calls = []
  const run = (cmd, args) => {
    calls.push({ cmd, args })
    if (cmd === "pgrep") return "18434" + LF
    if (cmd === "lsof") {
      return [
        "AiPy Pro 18434 ssss   40u  IPv4 0x1  0t0  TCP 127.0.0.1:41970 (LISTEN)",
        "AiPy Pro 18434 ssss   41u  IPv4 0x2  0t0  TCP 127.0.0.1:41970 (LISTEN)",
        "AiPy Pro 18434 ssss   42u  IPv6 0x3  0t0  TCP [::1]:41971 (LISTEN)",
        "AiPy Pro 18434 ssss   43u  IPv4 0x4  0t0  TCP *:41972 (LISTEN)",
      ].join(LF)
    }
    return ""
  }
  assert.deepEqual(macLocalPorts(run), [41970], "同一端口出现两次只算一次；IPv6 与 * 监听不算")
  assert.equal(calls[0].cmd, "pgrep")
  assert.deepEqual(calls[0].args, ["-f", AIPY_MAC_BINARY], "pgrep -f 认 app bundle 路径")
  assert.equal(calls[1].cmd, "lsof")
  assert.deepEqual(calls[1].args, ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", "18434"], "lsof 按 pid 过滤，-a 取交集")
})

test("macLocalPorts：pgrep / lsof 没命中（退出码 1）就当没找到，不抛", () => {
  const fail = () => {
    throw Object.assign(new Error("exit 1"), { status: 1 })
  }
  assert.deepEqual(macLocalPorts(fail), [])
  assert.deepEqual(
    macLocalPorts((cmd) => {
      if (cmd === "pgrep") return "999" + LF
      throw Object.assign(new Error("exit 1"), { status: 1 })
    }),
    [],
    "拿到 pid 但这进程没有监听 socket ⇒ 空",
  )
})

test("winLocalPorts：tasklist / netstat 原件形状仍解析得出（Windows 回归锁）", () => {
  const run = (cmd) => {
    if (cmd.startsWith("tasklist")) return '"AiPyPro.exe","7788","Console","1","120,000 K"' + CRLF
    return [
      "  TCP    127.0.0.1:54321        0.0.0.0:0              LISTENING       7788",
      "  TCP    127.0.0.1:1111         0.0.0.0:0              LISTENING       9999",
      "  TCP    0.0.0.0:2222           0.0.0.0:0              LISTENING       7788",
    ].join(CRLF)
  }
  assert.deepEqual(winLocalPorts(run), [54321], "只认 AiPyPro.exe 的 pid、只认 127.0.0.1、不认 0.0.0.0")
})

test("macOS 端口判定：必须是 AiPy 自己的问候语，别把端口猜着用", () => {
  const src = read("src/aipy-local.mjs")
  assert.match(src, /Greetings from AiPy/, "仍靠问候语认服务，不能靠端口号猜")
  const checkin = read("src/hooks/checkin.mjs")
  assert.match(checkin, /ensureAipyTasks/, "checkin 仍会调用（macOS 上现在真的会建任务了）")
})

// ── ④ 剪贴板 ────────────────────────────────────────────────────────────

test("剪贴板：macOS 走 pbcopy、Linux 走 wl-copy/xclip/xsel，且输入走 stdin 不走 shell", () => {
  const src = read("src/hooks/methods.mjs")
  assert.match(src, /"pbcopy"/, "macOS 上「复制邀请码 / 复制登录网址」以前是静默失败（issue #37）")
  assert.match(src, /"wl-copy"|"xclip"|"xsel"/, "Linux 也要有一条")
  assert.match(src, /input: value/, "文本走 stdin —— 登录网址里带 & ，拼进 shell 会被拆开")
  // Windows 那条保持原样（Set-Clipboard 没有 stdin 形态）
  assert.match(src, /Set-Clipboard -Value/, "Windows 分支不能丢")
})
