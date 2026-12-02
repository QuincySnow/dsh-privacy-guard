/**
 * 最小 asar 读取器：按需从安装包里取文件，不整包读进内存。
 *
 * asar 布局（实测 DSH NEXT 0.2.x 的 app.asar）：
 *   [0..3]   UInt32 = 4（pickle 里长度字段自身的字节数）
 *   [4..7]   UInt32 = headerSize（头部区总长，数据区从 8 + headerSize 开始）
 *   [8..11]  UInt32 = headerSize - 4
 *   [12..15] UInt32 = jsonSize
 *   [16..]   UTF-8 JSON 目录树（长度 jsonSize）
 *   每个文件在 JSON 里带 { offset, size }，offset 相对数据区起点
 *
 * @module test/lib/asar
 */

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

/**
 * 打开一个 asar，返回头部与读取句柄。
 * @param {string} asarPath app.asar 路径。
 * @returns {{ header: any, baseOffset: number, list: (prefix: string) => { path: string, size: number }[], read: (innerPath: string) => Buffer, close: () => void }}
 */
export function openAsar(asarPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const pre = Buffer.alloc(16)
    if (readSync(fd, pre, 0, 16, 0) !== 16) throw new Error('asar: 头部被截断')
    if (pre.readUInt32LE(0) !== 4) throw new Error('asar: 不是 asar 归档')
    const headerSize = pre.readUInt32LE(4)
    const jsonSize = pre.readUInt32LE(12)
    const fileSize = fstatSync(fd).size
    if (jsonSize === 0 || jsonSize > 256 * 1024 * 1024 || 8 + headerSize > fileSize) {
      throw new Error('asar: 头部长度非法')
    }
    const jsonBuf = Buffer.alloc(jsonSize)
    if (readSync(fd, jsonBuf, 0, jsonSize, 16) !== jsonSize) throw new Error('asar: 头部读取不完整')
    const header = JSON.parse(jsonBuf.toString('utf8'))
    const baseOffset = 8 + headerSize

    const findNode = (innerPath) => {
      let node = header
      for (const segment of innerPath.split('/').filter((piece) => piece.length > 0)) {
        node = node.files?.[segment]
        if (node === undefined) throw new Error(`asar: ${innerPath} 不存在`)
      }
      return node
    }

    return {
      header,
      baseOffset,
      list(prefix) {
        let node
        try {
          node = findNode(prefix)
        } catch {
          return []
        }
        const out = []
        const walk = (current, path) => {
          for (const [name, child] of Object.entries(current.files ?? {})) {
            const childPath = path.length === 0 ? name : `${path}/${name}`
            if (child.offset === undefined) walk(child, childPath)
            else out.push({ path: childPath, size: Number(child.size), offset: Number(child.offset) })
          }
        }
        walk(node, '')
        return out
      },
      read(innerPath) {
        const node = findNode(innerPath)
        if (node.offset === undefined) throw new Error(`asar: ${innerPath} 是目录`)
        const size = Number(node.size)
        const buffer = Buffer.alloc(size)
        if (size > 0 && readSync(fd, buffer, 0, size, baseOffset + Number(node.offset)) !== size) {
          throw new Error(`asar: ${innerPath} 读取不完整`)
        }
        return buffer
      },
      close() {
        closeSync(fd)
      },
    }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}
