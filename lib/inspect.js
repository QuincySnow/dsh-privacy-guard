/**
 * 本机取证小工具：固定标识、历史上传痕迹。
 * 只依赖 node: 内置模块，宿主插件与 CLI 共用同一套实现。
 *
 * @module dsh-privacy-guard/inspect
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** 会话里「已上传成功」的事件名。 */
export const UPLOAD_MARKER = 'session-log-deepseek/delivery-accepted'

/** DSH 家目录（`$DSH_HOME` 优先）。 */
export function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

/** 固定匿名 ID 文件路径。 */
export function anonymousIdPath() {
  return join(dshHome(), '.anonymous-user-id')
}

/** 启动记录文件：证明护栏在这次启动里真的被加载了。 */
export function bootRecordPath() {
  return join(dshHome(), 'dsh-privacy-guard', 'last-boot.json')
}

/**
 * 写入本次启动记录。
 * @param {Record<string, unknown>} info 记录内容。
 */
export function writeBootRecord(info) {
  try {
    const file = bootRecordPath()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(info, null, 2)}\n`, 'utf8')
  } catch {
    // 只读家目录下不阻断插件运行。
  }
}

/**
 * 读取最近一次启动记录。
 * @returns {Record<string, any> | null}
 */
export function readBootRecord() {
  try {
    return JSON.parse(readFileSync(bootRecordPath(), 'utf8'))
  } catch {
    return null
  }
}

/**
 * 判断记录里的宿主进程是否还活着。
 * @param {unknown} pid 进程号。
 * @returns {boolean}
 */
export function isPidAlive(pid) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * 读取固定匿名 ID。
 * @returns {{ present: boolean, id?: string, masked?: string, mtime?: string }}
 */
export function readAnonymousId() {
  const file = anonymousIdPath()
  if (!existsSync(file)) return { present: false }
  try {
    const id = readFileSync(file, 'utf8').trim()
    return { present: true, id, masked: maskAnonymousId(id), mtime: statSync(file).mtime.toISOString() }
  } catch {
    return { present: true }
  }
}

/**
 * 打码：只留头尾，便于确认「是同一个」而不暴露完整值。
 * @param {string} id 原始 UUID。
 */
export function maskAnonymousId(id) {
  return id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id
}

/** 列出会话文件。 */
export function sessionFiles() {
  const root = join(dshHome(), 'sessions')
  const found = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.includes('session.')) found.push(full)
    }
  }
  walk(root)
  return found
}

/** 读取会话文本（zstd 或明文）。 */
function readSession(file) {
  const raw = readFileSync(file)
  const zstdMagic = raw.length > 4 && raw[0] === 0x28 && raw[1] === 0xb5 && raw[2] === 0x2f && raw[3] === 0xfd
  if (file.endsWith('.zst') || zstdMagic) {
    try {
      return zstdDecompressSync(raw).toString('utf8')
    } catch {
      return ''
    }
  }
  return raw.toString('utf8')
}

/**
 * 扫描本地会话里的上传成功标记。
 * @returns {{ scanned: number, hits: { file: string, count: number }[] }}
 */
export function scanUploads() {
  const files = sessionFiles()
  const hits = []
  for (const file of files) {
    let text = ''
    try {
      text = readSession(file)
    } catch {
      continue
    }
    if (!text.includes(UPLOAD_MARKER)) continue
    hits.push({ file, count: text.split(UPLOAD_MARKER).length - 1 })
  }
  return { scanned: files.length, hits }
}
