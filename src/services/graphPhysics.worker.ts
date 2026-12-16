/**
 * 图物理模拟 Worker —— 薄协议壳。
 *
 * 力学全部在 graphPhysics/engine（固定核心）+ graphPhysics/operators（算子栈）；
 * 这里只负责：消息收发、帧循环节流、休眠判定、positions transferable 回传。
 * 换力算子/加预设不要改这里。
 *
 * 协议见 graphPhysics/types.ts（GPInMessage/GPOutMessage）。
 */
import { GraphPhysicsEngine } from './graphPhysics/engine'
import type { GPInMessage, GPOutMessage } from './graphPhysics/types'

// 为兼容旧导入路径（GraphViewNode 从这里拿类型），re-export
export type { GPInMessage, GPOutMessage, GPLaw, GPSinkConfig } from './graphPhysics/types'
export { GraphPhysicsEngine } from './graphPhysics/engine'

const FRAME_MS = 16
const SLEEP_ENERGY = 0.004
const SLEEP_FRAMES = 45

const engine = new GraphPhysicsEngine()

const wself = self as unknown as {
  postMessage(msg: GPOutMessage, transfer?: Transferable[]): void
  onmessage: ((e: MessageEvent<GPInMessage>) => void) | null
}

let running = false
let paused = false
let loopTimer: ReturnType<typeof setTimeout> | null = null
let quietFrames = 0

function sendFrame(energy: number): void {
  const n = engine.count
  const out = new Float32Array(n * 2)
  // 交错 (x,y) 对（主线程按 pairs 消费）
  for (let i = 0; i < n; i++) {
    out[i * 2] = engine.px[i]
    out[i * 2 + 1] = engine.py[i]
  }
  wself.postMessage({ t: 'frame', positions: out, energy }, [out.buffer])
}

function tick(): void {
  loopTimer = null
  if (!running || paused) return
  const t0 = performance.now()
  const energy = engine.step()
  if (energy < SLEEP_ENERGY) {
    if (++quietFrames >= SLEEP_FRAMES) {
      running = false
      wself.postMessage({ t: 'sleep', energy })
      return
    }
  } else {
    quietFrames = 0
  }
  sendFrame(energy)
  const dt = performance.now() - t0
  loopTimer = setTimeout(tick, Math.max(0, FRAME_MS - dt))
}

function start(): void {
  quietFrames = 0
  if (paused) return
  if (running) return
  running = true
  if (!loopTimer) loopTimer = setTimeout(tick, 0)
}

wself.onmessage = (e: MessageEvent<GPInMessage>) => {
  const msg = e.data
  switch (msg.t) {
    case 'init':
      engine.init(msg)
      start()
      break
    case 'resize':
      engine.resize(msg.width, msg.height)
      start()
      break
    case 'pin':
      engine.pin(msg.index, msg.x, msg.y)
      start()
      break
    case 'unpin':
      engine.unpin(msg.index)
      start()
      break
    case 'setSinks':
      engine.setSinks(msg.sinks)
      start()
      break
    case 'wake':
      engine.markInteraction()
      start()
      break
    case 'pause':
      // 手动暂停：停帧循环但保留引擎状态（最后一帧留在主线程缓冲）
      paused = true
      running = false
      break
    case 'resume':
      paused = false
      start()
      break
  }
}

export {}
