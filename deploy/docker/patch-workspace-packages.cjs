#!/usr/bin/env node
/** Docker build 阶段：将 workspace 包入口指向 dist，便于 Nest CJS 运行时 require */
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '../..')
const packages = ['packages/shared/package.json', 'packages/agent/package.json']

for (const rel of packages) {
  const file = path.join(root, rel)
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete pkg.type
  pkg.main = './dist/index.js'
  pkg.types = './dist/index.d.ts'
  pkg.exports = {
    '.': {
      types: './dist/index.d.ts',
      default: './dist/index.js',
    },
    // B1 S1-1：探活服务 import '@lnkpi/shared/upstreamReconciliation'（复用 shared 的
    // diff 纯函数，禁第二套）。与 src 侧 package.json 的子路径导出一一对应——
    // 这里漏掉会让生产镜像运行时 ERR_PACKAGE_PATH_NOT_EXPORTED。
    './upstreamReconciliation': {
      types: './dist/upstreamReconciliation.d.ts',
      default: './dist/upstreamReconciliation.js',
    },
    // B1 S1-2：model-health 控制器 import '@lnkpi/shared/modelHealth'（聚合/告警
    // 纯函数，禁第二套）。与 src 侧 package.json 的子路径导出一一对应。
    './modelHealth': {
      types: './dist/modelHealth.d.ts',
      default: './dist/modelHealth.js',
    },
    // D-1 (#900)：agent-canvas-tools.service 运行时 import
    // '@lnkpi/shared/canvas/lineage.server'（node:crypto 版 computeContentHash）。
    // 与 src 侧 package.json 的子路径导出一一对应——漏掉会在生产镜像运行时
    // ERR_PACKAGE_PATH_NOT_EXPORTED（#900 Deploy 失败根因）。
    './canvas/lineage.server': {
      types: './dist/canvas/lineage.server.d.ts',
      default: './dist/canvas/lineage.server.js',
    },
    // 跨端共用 HTML 模板：与 src 侧 package.json 的 exports 一一对应，防止未来
    // server 侧 import 时 ERR_PACKAGE_PATH_NOT_EXPORTED。
    './shareTemplate': {
      types: './dist/shareTemplate.d.ts',
      default: './dist/shareTemplate.js',
    },
    // #1170 七步链路 P0：chainPlanDigest 依赖 node:crypto，从 barrel 下沉到
    // `@lnkpi/shared/creationChain.server`（web-safe 契约同 lineage.server）。
    // 漏登记会让生产镜像容器启动即 ERR_PACKAGE_PATH_NOT_EXPORTED 无限重启。
    './creationChain.server': {
      types: './dist/creationChain.server.d.ts',
      default: './dist/creationChain.server.js',
    },
  }
  fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`)
  console.log(`patched ${rel}`)
}
