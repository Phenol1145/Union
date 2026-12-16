/**
 * WebKernel — Embedded CDP Browser Engine (`CdpBrowserManager`)
 *
 * Lives inside the `kernels/` effect layer as part of `WebKernel` (`kernels.web.browser`),
 * keeping higher-level subengines (`SearchSubengine`, etc.) free of bare `child_process`,
 * `node:fs`, or `WebSocket` calls.
 *
 * - Uses Node 24 built-in global `WebSocket` (zero external npm dependencies)
 * - Auto-discovers local Chromium/Chrome/Edge/Brave binaries
 * - Connects directly to the Browser-level DevTools WebSocket (`ws://127.0.0.1:<port>/devtools/browser/...`)
 *   and multiplexes a flattened Page target session (`Target.attachToTarget({ flatten: true })`)
 * - Streams JPEG frames via `Page.startScreencast` with immediate `Page.screencastFrameAck`
 */
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type CdpActor = 'user' | 'agent';

export interface CdpViewport {
  width: number;
  height: number;
}

export interface CdpFrame {
  data: string;
  format: 'jpeg' | 'png';
  width: number;
  height: number;
  deviceScaleFactor?: number;
  url: string;
  title: string;
  timestamp: number;
}

export interface CdpStatus {
  running: boolean;
  available: boolean;
  binaryPath?: string;
  url?: string;
  title?: string;
  viewport: CdpViewport;
  deviceScaleFactor: number;
  screencastActive: boolean;
  hasFrame: boolean;
  lastError?: string;
}

export interface CdpDoctorCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface CdpDoctorResult {
  ok: boolean;
  checks: CdpDoctorCheck[];
  binaryPath?: string;
  profileDir: string;
  running: boolean;
}

export interface CdpStartInput {
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  url?: string;
}

export interface CdpNavigateInput {
  url: string;
  actor?: CdpActor;
  agentSlotId?: string;
  sessionId?: string;
}

export interface CdpNavigateResult {
  url: string;
  title: string;
  eventId?: string;
}

export interface CdpHistoryResult {
  url: string;
  title: string;
  navigated: boolean;
}

export interface CdpResizeInput {
  width: number;
  height: number;
  deviceScaleFactor?: number;
}

export interface CdpMouseInput {
  type: 'mousePressed' | 'mouseReleased' | 'mouseMoved' | 'mouseWheel';
  x: number;
  y: number;
  button?: 'left' | 'right' | 'middle' | 'none';
  buttons?: number;
  clickCount?: number;
  deltaX?: number;
  deltaY?: number;
  modifiers?: number;
}

export interface CdpKeyInput {
  type: 'keyDown' | 'keyUp' | 'char';
  key?: string;
  code?: string;
  text?: string;
  unmodifiedText?: string;
  windowsVirtualKeyCode?: number;
  nativeVirtualKeyCode?: number;
  modifiers?: number;
}

export interface CdpInsertTextInput {
  type: 'insertText';
  text: string;
}

export type CdpInputEvent = CdpMouseInput | CdpKeyInput | CdpInsertTextInput;

export interface CdpExtractInput {
  maxChars?: number;
}

export interface CdpExtractResult {
  url: string;
  title: string;
  text: string;
}

export type CdpFrameListener = (frame: CdpFrame) => void;
export type CdpStateListener = (status: CdpStatus) => void;

export interface CdpNavigationRecordInput {
  url: string;
  title: string;
  actor: CdpActor;
  agentSlotId?: string;
  sessionId?: string;
  latencyMs: number;
  error?: string;
}

export interface CdpWebSocketEvent {
  data?: unknown;
  message?: string;
  code?: number;
  reason?: string;
}

export interface CdpWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (ev: CdpWebSocketEvent) => void): void;
  removeEventListener?(type: 'open' | 'message' | 'close' | 'error', listener: (ev: CdpWebSocketEvent) => void): void;
}

export interface CdpStderrLike {
  on(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
  off?(event: 'data', listener: (chunk: Buffer | string) => void): unknown;
}

export interface CdpChildProcessLike {
  readonly pid?: number;
  readonly stderr: CdpStderrLike | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: 'exit' | 'error', listener: (...args: unknown[]) => void): unknown;
}

export interface CdpBrowserManagerOptions {
  binaryPath?: string;
  profileDir?: string;
  defaultWidth?: number;
  defaultHeight?: number;
  defaultDeviceScaleFactor?: number;
  screencastQuality?: number;
  minFrameIntervalMs?: number;
  idleCrispDelayMs?: number;
  maxCrispPngBytes?: number;
  launchTimeoutMs?: number;
  commandTimeoutMs?: number;
  navigationSettleMs?: number;
  onFrame?: CdpFrameListener;
  onState?: CdpStateListener;
  recordNavigation?: (input: CdpNavigationRecordInput) => string | undefined;
  findBinaryImpl?: () => string | undefined;
  checkProfileDirImpl?: (dir: string) => { pass: boolean; detail: string };
  spawnImpl?: (
    binary: string,
    args: string[],
    opts: { stdio: ['ignore', 'ignore', 'pipe'] }
  ) => CdpChildProcessLike;
  wsFactory?: (wsUrl: string) => CdpWebSocketLike;
}

interface PendingCdpRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MIN_WIDTH = 320;
const MAX_WIDTH = 1920;
const MIN_HEIGHT = 240;
const MAX_HEIGHT = 1200;
const DEFAULT_DEVICE_SCALE_FACTOR = 2;
const MIN_DEVICE_SCALE_FACTOR = 1;
const MAX_DEVICE_SCALE_FACTOR = 2;
const DEFAULT_SCREENCAST_QUALITY = 86;
const DEFAULT_MIN_FRAME_INTERVAL_MS = 50;
const DEFAULT_IDLE_CRISP_DELAY_MS = 280;
const DEFAULT_MAX_CRISP_PNG_BYTES = Math.round(1.5 * 1024 * 1024);
const DEFAULT_LAUNCH_TIMEOUT_MS = 15_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const DEFAULT_NAV_SETTLE_MS = 350;
const WS_OPEN = 1;

function assertCdpHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  return parsed;
}

function clampDimension(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

function clampDeviceScaleFactor(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, MIN_DEVICE_SCALE_FACTOR), MAX_DEVICE_SCALE_FACTOR);
  return Math.round(clamped * 100) / 100;
}

function isExecutableBinary(candidate: string, platform: NodeJS.Platform): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  try {
    if (platform === 'win32') {
      return fs.existsSync(trimmed);
    }
    fs.accessSync(trimmed, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findInPath(names: string[], platform: NodeJS.Platform): string | undefined {
  const finder = platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    try {
      const res = spawnSync(finder, [name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2000,
      });
      if (res.status === 0 && typeof res.stdout === 'string') {
        const firstLine = res.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0);
        if (firstLine) return firstLine;
      }
    } catch {
      // ignore probe errors
    }
  }
  return undefined;
}

function defaultCheckProfileDir(dir: string): { pass: boolean; detail: string } {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.R_OK);
    return { pass: true, detail: `Writable profile directory: ${dir}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { pass: false, detail: `Profile directory not writable (${dir}): ${msg}` };
  }
}

/**
 * Auto-discover a local Chromium-based browser binary.
 * Priority: `UNI_SEARCH_CHROME_BIN` env -> platform known install paths -> PATH lookup.
 */
export function findChromiumBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const override = (env.UNI_SEARCH_CHROME_BIN ?? '').trim();
  if (override && isExecutableBinary(override, platform)) {
    return override;
  }

  let candidates: string[] = [];
  if (platform === 'darwin') {
    candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    ];
  } else if (platform === 'win32') {
    const pf = env.PROGRAMFILES ?? 'C:\\Program Files';
    const pf86 = env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA ?? '';
    candidates = [
      path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(localAppData
        ? [path.win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
        : []),
      path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.win32.join(pf, 'Chromium', 'Application', 'chrome.exe'),
    ];
  } else {
    candidates = [
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/usr/bin/brave-browser',
      '/snap/bin/chromium',
    ];
  }

  for (const candidate of candidates) {
    if (isExecutableBinary(candidate, platform)) {
      return candidate;
    }
  }

  if (platform === 'linux') {
    return findInPath(
      ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'],
      platform
    );
  }
  if (platform === 'win32') {
    return findInPath(['chrome.exe', 'msedge.exe', 'brave.exe'], platform);
  }
  return undefined;
}

export class CdpBrowserManager {
  private readonly binaryPathOverride?: string;
  private readonly profileDir: string;
  private readonly screencastQuality: number;
  private readonly minFrameIntervalMs: number;
  private readonly idleCrispDelayMs: number;
  private readonly maxCrispPngBytes: number;
  private readonly launchTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly navigationSettleMs: number;
  private readonly findBinaryImpl: () => string | undefined;
  private readonly checkProfileDirImpl: (dir: string) => { pass: boolean; detail: string };
  private readonly spawnImpl: (
    binary: string,
    args: string[],
    opts: { stdio: ['ignore', 'ignore', 'pipe'] }
  ) => CdpChildProcessLike;
  private readonly wsFactory: (wsUrl: string) => CdpWebSocketLike;
  private readonly hasCustomWsFactory: boolean;
  private recordNavigation?: (input: CdpNavigationRecordInput) => string | undefined;

  private readonly frameListeners = new Set<CdpFrameListener>();
  private readonly stateListeners = new Set<CdpStateListener>();

  private cachedBinaryPath?: string;
  private binaryProbed = false;

  private child: CdpChildProcessLike | null = null;
  private ws: CdpWebSocketLike | null = null;
  private targetSessionId: string | null = null;
  private running = false;
  private screencastActive = false;
  private viewport: CdpViewport;
  private deviceScaleFactor: number;
  private currentUrl = 'about:blank';
  private currentTitle = '';
  private latestFrame: CdpFrame | null = null;
  private lastError?: string;

  private inFlightFrameBroadcast = false;
  private lastFrameBroadcastAt = 0;
  private pendingCoalescedFrame: CdpFrame | null = null;
  private coalesceFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private idleCrispTimer: ReturnType<typeof setTimeout> | null = null;
  private crispCaptureInFlight = false;
  private frameEpoch = 0;

  private nextCmdId = 1;
  private readonly pending = new Map<number, PendingCdpRequest>();
  private readonly loadWaiters = new Set<() => void>();
  private startPromise: Promise<void> | null = null;

  constructor(options: CdpBrowserManagerOptions = {}) {
    this.binaryPathOverride = options.binaryPath;
    this.profileDir =
      options.profileDir ?? path.join(os.tmpdir(), `unisearch-cdp-profile-${process.pid}`);
    this.viewport = {
      width: clampDimension(options.defaultWidth, DEFAULT_WIDTH, MIN_WIDTH, MAX_WIDTH),
      height: clampDimension(options.defaultHeight, DEFAULT_HEIGHT, MIN_HEIGHT, MAX_HEIGHT),
    };
    this.deviceScaleFactor = clampDeviceScaleFactor(
      options.defaultDeviceScaleFactor,
      DEFAULT_DEVICE_SCALE_FACTOR
    );
    this.screencastQuality = clampDimension(
      options.screencastQuality,
      DEFAULT_SCREENCAST_QUALITY,
      20,
      100
    );
    this.minFrameIntervalMs =
      typeof options.minFrameIntervalMs === 'number' &&
      Number.isFinite(options.minFrameIntervalMs) &&
      options.minFrameIntervalMs >= 0
        ? Math.round(options.minFrameIntervalMs)
        : DEFAULT_MIN_FRAME_INTERVAL_MS;
    this.idleCrispDelayMs =
      typeof options.idleCrispDelayMs === 'number' &&
      Number.isFinite(options.idleCrispDelayMs) &&
      options.idleCrispDelayMs >= 0
        ? Math.round(options.idleCrispDelayMs)
        : DEFAULT_IDLE_CRISP_DELAY_MS;
    this.maxCrispPngBytes =
      typeof options.maxCrispPngBytes === 'number' &&
      Number.isFinite(options.maxCrispPngBytes) &&
      options.maxCrispPngBytes > 0
        ? Math.round(options.maxCrispPngBytes)
        : DEFAULT_MAX_CRISP_PNG_BYTES;
    this.launchTimeoutMs = options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.navigationSettleMs = options.navigationSettleMs ?? DEFAULT_NAV_SETTLE_MS;
    this.recordNavigation = options.recordNavigation;
    this.findBinaryImpl = options.findBinaryImpl ?? (() => findChromiumBinary());
    this.checkProfileDirImpl = options.checkProfileDirImpl ?? defaultCheckProfileDir;
    this.spawnImpl =
      options.spawnImpl ??
      ((binary, args, opts) => spawn(binary, args, opts) as unknown as CdpChildProcessLike);
    this.hasCustomWsFactory = typeof options.wsFactory === 'function';
    this.wsFactory =
      options.wsFactory ??
      ((wsUrl) => {
        const WsCtor = globalThis.WebSocket as unknown as new (url: string) => CdpWebSocketLike;
        if (typeof WsCtor !== 'function') {
          throw new Error('Global WebSocket is unavailable in this Node runtime');
        }
        return new WsCtor(wsUrl);
      });

    if (options.onFrame) this.frameListeners.add(options.onFrame);
    if (options.onState) this.stateListeners.add(options.onState);
  }

  public setNavigationRecorder(
    recorder?: (input: CdpNavigationRecordInput) => string | undefined
  ): void {
    this.recordNavigation = recorder;
  }

  public onFrame(listener: CdpFrameListener): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  public onState(listener: CdpStateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private resolveBinaryPath(forceReprobe = false): string | undefined {
    if (this.binaryPathOverride) return this.binaryPathOverride;
    if (!this.binaryProbed || forceReprobe) {
      this.cachedBinaryPath = this.findBinaryImpl();
      this.binaryProbed = true;
    }
    return this.cachedBinaryPath;
  }

  private emitFrame(frame: CdpFrame): void {
    for (const listener of Array.from(this.frameListeners)) {
      try {
        listener(frame);
      } catch {
        // listener errors must never break screencast loop
      }
    }
  }

  private emitState(): void {
    const snapshot = this.status();
    for (const listener of Array.from(this.stateListeners)) {
      try {
        listener(snapshot);
      } catch {
        // listener errors must never break lifecycle
      }
    }
  }

  public status(): CdpStatus {
    const binaryPath = this.resolveBinaryPath();
    return {
      running: this.running,
      available: Boolean(binaryPath),
      ...(binaryPath ? { binaryPath } : {}),
      ...(this.running ? { url: this.currentUrl, title: this.currentTitle } : {}),
      viewport: { ...this.viewport },
      deviceScaleFactor: this.deviceScaleFactor,
      screencastActive: this.screencastActive,
      hasFrame: this.latestFrame !== null,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  public doctor(): CdpDoctorResult {
    const binaryPath = this.resolveBinaryPath(true);
    const checks: CdpDoctorCheck[] = [];

    checks.push({
      name: 'chromium_binary',
      pass: Boolean(binaryPath),
      detail: binaryPath
        ? `Found Chromium binary: ${binaryPath}`
        : 'No Chromium/Chrome/Edge/Brave binary found (set UNI_SEARCH_CHROME_BIN)',
    });

    const wsAvailable = this.hasCustomWsFactory || typeof globalThis.WebSocket === 'function';
    checks.push({
      name: 'websocket_runtime',
      pass: wsAvailable,
      detail: wsAvailable
        ? `Native WebSocket available (Node ${process.version})`
        : 'Global WebSocket is unavailable (requires Node 22+)',
    });

    const profileCheck = this.checkProfileDirImpl(this.profileDir);
    checks.push({
      name: 'profile_dir_writable',
      pass: profileCheck.pass,
      detail: profileCheck.detail,
    });

    checks.push({
      name: 'browser_runtime',
      pass: true,
      detail: this.running
        ? `Running (${this.currentUrl}, ${this.viewport.width}x${this.viewport.height})`
        : `Idle (lazy launch ready, viewport ${this.viewport.width}x${this.viewport.height})`,
    });

    return {
      ok: checks.every((c) => c.pass),
      checks,
      ...(binaryPath ? { binaryPath } : {}),
      profileDir: this.profileDir,
      running: this.running,
    };
  }

  public async start(input: CdpStartInput = {}): Promise<CdpStatus> {
    const targetWidth = clampDimension(input.width, this.viewport.width, MIN_WIDTH, MAX_WIDTH);
    const targetHeight = clampDimension(input.height, this.viewport.height, MIN_HEIGHT, MAX_HEIGHT);
    const targetDpr = clampDeviceScaleFactor(input.deviceScaleFactor, this.deviceScaleFactor);

    if (this.running && this.ws && this.targetSessionId) {
      if (
        targetWidth !== this.viewport.width ||
        targetHeight !== this.viewport.height ||
        targetDpr !== this.deviceScaleFactor
      ) {
        await this.resize({
          width: targetWidth,
          height: targetHeight,
          deviceScaleFactor: targetDpr,
        });
      }
      if (input.url) {
        await this.navigate({ url: input.url });
      }
      return this.status();
    }

    if (this.startPromise) {
      await this.startPromise;
      if (input.url) {
        await this.navigate({ url: input.url });
      }
      return this.status();
    }

    this.viewport = { width: targetWidth, height: targetHeight };
    this.deviceScaleFactor = targetDpr;

    this.startPromise = this.launchInternal();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }

    if (input.url) {
      await this.navigate({ url: input.url });
    }
    return this.status();
  }

  private async launchInternal(): Promise<void> {
    const binary = this.resolveBinaryPath();
    if (!binary) {
      this.lastError =
        'No Chromium/Chrome/Edge/Brave binary found. Set UNI_SEARCH_CHROME_BIN or install a Chromium browser.';
      this.emitState();
      throw new Error(this.lastError);
    }

    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-default-apps',
      '--mute-audio',
      'about:blank',
    ];

    let child: CdpChildProcessLike;
    try {
      child = this.spawnImpl(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `Failed to spawn browser binary: ${msg}`;
      this.emitState();
      throw new Error(this.lastError);
    }

    this.child = child;
    this.lastError = undefined;

    try {
      const wsUrl = await this.waitForDevToolsWsUrl(child);
      await this.connectWebSocket(wsUrl);

      // Acquire or create a page target via Browser-level CDP
      const targetsRes = await this.sendCdp('Target.getTargets', {}, false);
      const targetInfos = Array.isArray(targetsRes.targetInfos)
        ? (targetsRes.targetInfos as Array<{ targetId?: string; type?: string }>)
        : [];
      let pageTargetId = targetInfos.find((t) => t.type === 'page' && typeof t.targetId === 'string')
        ?.targetId;

      if (!pageTargetId) {
        const created = await this.sendCdp('Target.createTarget', { url: 'about:blank' }, false);
        pageTargetId = typeof created.targetId === 'string' ? created.targetId : undefined;
      }
      if (!pageTargetId) {
        throw new Error('CDP failed to locate or create a page target');
      }

      const attached = await this.sendCdp(
        'Target.attachToTarget',
        { targetId: pageTargetId, flatten: true },
        false
      );
      if (typeof attached.sessionId !== 'string' || !attached.sessionId) {
        throw new Error('CDP Target.attachToTarget did not return a sessionId');
      }
      this.targetSessionId = attached.sessionId;

      await this.sendCdp('Page.enable', {});
      await this.sendCdp('Runtime.enable', {});
      await this.sendCdp('Emulation.setDeviceMetricsOverride', {
        width: this.viewport.width,
        height: this.viewport.height,
        deviceScaleFactor: this.deviceScaleFactor,
        mobile: false,
      });
      await this.sendCdp('Page.startScreencast', {
        format: 'jpeg',
        quality: this.screencastQuality,
        maxWidth: Math.round(this.viewport.width * this.deviceScaleFactor),
        maxHeight: Math.round(this.viewport.height * this.deviceScaleFactor),
        everyNthFrame: 1,
      });

      this.running = true;
      this.screencastActive = true;
      this.currentUrl = 'about:blank';
      this.currentTitle = '';
      this.lastError = undefined;
      this.emitState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      await this.stop();
      throw err;
    }
  }

  private waitForDevToolsWsUrl(child: CdpChildProcessLike): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let buffer = '';

      const finish = (err?: Error, wsUrl?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(wsUrl!);
      };

      const timer = setTimeout(() => {
        finish(new Error(`Timed out waiting for Chromium DevTools endpoint (${this.launchTimeoutMs}ms)`));
      }, this.launchTimeoutMs);
      timer.unref?.();

      const onData = (chunk: Buffer | string) => {
        buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const match = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match && match[1]) {
          finish(undefined, match[1]);
        }
      };

      child.stderr?.on('data', onData);

      child.on('error', (err) => {
        finish(err instanceof Error ? err : new Error(String(err)));
      });

      child.on('exit', (code) => {
        if (!settled) {
          finish(new Error(`Chromium exited prematurely with code ${String(code)} before DevTools was ready`));
        } else if (this.child === child && this.running) {
          this.handleUnexpectedDisconnect(`Chromium exited with code ${String(code)}`);
        }
      });
    });
  }

  private connectWebSocket(wsUrl: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = this.wsFactory(wsUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Timed out connecting CDP WebSocket to ${wsUrl}`));
        }
      }, this.launchTimeoutMs);
      timer.unref?.();

      ws.addEventListener('open', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      });

      ws.addEventListener('message', (ev) => {
        this.handleWsMessage(ev.data);
      });

      ws.addEventListener('error', (ev) => {
        const msg = ev.message ?? 'CDP WebSocket error';
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(msg));
        } else {
          this.lastError = msg;
        }
      });

      ws.addEventListener('close', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('CDP WebSocket closed before opening'));
        } else if (this.ws === ws && this.running) {
          this.handleUnexpectedDisconnect('CDP WebSocket closed unexpectedly');
        }
      });
    });
  }

  private clearFrameTimers(): void {
    if (this.coalesceFlushTimer) {
      clearTimeout(this.coalesceFlushTimer);
      this.coalesceFlushTimer = null;
    }
    if (this.idleCrispTimer) {
      clearTimeout(this.idleCrispTimer);
      this.idleCrispTimer = null;
    }
    this.pendingCoalescedFrame = null;
    this.inFlightFrameBroadcast = false;
    this.crispCaptureInFlight = false;
  }

  private broadcastFrame(frame: CdpFrame): void {
    this.inFlightFrameBroadcast = true;
    this.lastFrameBroadcastAt = Date.now();
    try {
      this.emitFrame(frame);
    } finally {
      this.inFlightFrameBroadcast = false;
    }
  }

  private scheduleCoalescedFrame(frame: CdpFrame): void {
    const now = Date.now();
    const elapsed = now - this.lastFrameBroadcastAt;

    if (!this.inFlightFrameBroadcast && (this.lastFrameBroadcastAt === 0 || elapsed >= this.minFrameIntervalMs)) {
      if (this.coalesceFlushTimer) {
        clearTimeout(this.coalesceFlushTimer);
        this.coalesceFlushTimer = null;
      }
      this.pendingCoalescedFrame = null;
      this.broadcastFrame(frame);
      return;
    }

    // Backpressure: supersede any previously queued intermediate frame
    this.pendingCoalescedFrame = frame;
    if (!this.coalesceFlushTimer) {
      const waitMs = Math.max(0, this.minFrameIntervalMs - elapsed);
      this.coalesceFlushTimer = setTimeout(() => {
        this.coalesceFlushTimer = null;
        if (!this.running || !this.pendingCoalescedFrame) return;
        const nextFrame = this.pendingCoalescedFrame;
        this.pendingCoalescedFrame = null;
        this.broadcastFrame(nextFrame);
      }, waitMs);
      this.coalesceFlushTimer.unref?.();
    }
  }

  private scheduleIdleCrispFrame(): void {
    if (this.idleCrispTimer) {
      clearTimeout(this.idleCrispTimer);
      this.idleCrispTimer = null;
    }
    if (!this.running || !this.screencastActive || this.idleCrispDelayMs <= 0) {
      return;
    }
    const scheduledEpoch = this.frameEpoch;
    this.idleCrispTimer = setTimeout(() => {
      this.idleCrispTimer = null;
      void this.captureIdleCrispFrame(scheduledEpoch);
    }, this.idleCrispDelayMs);
    this.idleCrispTimer.unref?.();
  }

  private async captureIdleCrispFrame(expectedEpoch: number): Promise<void> {
    if (
      !this.running ||
      !this.screencastActive ||
      !this.ws ||
      !this.targetSessionId ||
      this.crispCaptureInFlight ||
      this.frameEpoch !== expectedEpoch
    ) {
      return;
    }

    this.crispCaptureInFlight = true;
    try {
      const pngRes = await this.sendCdp('Page.captureScreenshot', {
        format: 'png',
      });
      if (!this.running || this.frameEpoch !== expectedEpoch) return;

      let data = typeof pngRes.data === 'string' ? pngRes.data : '';
      let format: 'png' | 'jpeg' = 'png';

      if (!data) return;

      const decodedBytes = Buffer.byteLength(data, 'base64');
      if (decodedBytes > this.maxCrispPngBytes) {
        const jpegRes = await this.sendCdp('Page.captureScreenshot', {
          format: 'jpeg',
          quality: 95,
        });
        if (!this.running || this.frameEpoch !== expectedEpoch) return;
        const jpegData = typeof jpegRes.data === 'string' ? jpegRes.data : '';
        if (jpegData) {
          data = jpegData;
          format = 'jpeg';
        }
      }

      const crispFrame: CdpFrame = {
        data,
        format,
        width: this.viewport.width,
        height: this.viewport.height,
        deviceScaleFactor: this.deviceScaleFactor,
        url: this.currentUrl,
        title: this.currentTitle,
        timestamp: Date.now(),
      };
      this.latestFrame = crispFrame;
      this.broadcastFrame(crispFrame);
    } catch {
      // Ignore idle crisp capture errors (e.g. browser navigating or stopping)
    } finally {
      this.crispCaptureInFlight = false;
    }
  }

  private handleUnexpectedDisconnect(reason: string): void {
    this.clearFrameTimers();
    this.running = false;
    this.screencastActive = false;
    this.targetSessionId = null;
    this.ws = null;
    this.lastError = reason;
    this.rejectAllPending(new Error(reason));
    this.emitState();
  }

  private rejectAllPending(err: Error): void {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pending.clear();
  }

  private handleWsMessage(raw: unknown): void {
    let text: string;
    if (typeof raw === 'string') {
      text = raw;
    } else if (Buffer.isBuffer(raw)) {
      text = raw.toString('utf8');
    } else if (raw instanceof ArrayBuffer) {
      text = Buffer.from(raw).toString('utf8');
    } else {
      return;
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    // Response to a sent command
    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string; code?: number };
        pending.reject(new Error(errObj.message ?? `CDP error ${String(errObj.code ?? '')}`));
      } else {
        const res =
          msg.result && typeof msg.result === 'object'
            ? (msg.result as Record<string, unknown>)
            : {};
        pending.resolve(res);
      }
      return;
    }

    // CDP event
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params =
      msg.params && typeof msg.params === 'object'
        ? (msg.params as Record<string, unknown>)
        : {};

    if (method === 'Page.screencastFrame') {
      const data = typeof params.data === 'string' ? params.data : '';
      const frameSessionId = typeof params.sessionId === 'number' ? params.sessionId : undefined;
      const meta =
        params.metadata && typeof params.metadata === 'object'
          ? (params.metadata as { deviceWidth?: number; deviceHeight?: number })
          : {};

      if (frameSessionId !== undefined) {
        void this.sendCdp('Page.screencastFrameAck', { sessionId: frameSessionId }).catch(
          () => undefined
        );
      }

      if (data) {
        this.frameEpoch += 1;
        const frame: CdpFrame = {
          data,
          format: 'jpeg',
          width:
            typeof meta.deviceWidth === 'number' && meta.deviceWidth > 0
              ? meta.deviceWidth
              : this.viewport.width,
          height:
            typeof meta.deviceHeight === 'number' && meta.deviceHeight > 0
              ? meta.deviceHeight
              : this.viewport.height,
          deviceScaleFactor: this.deviceScaleFactor,
          url: this.currentUrl,
          title: this.currentTitle,
          timestamp: Date.now(),
        };
        this.latestFrame = frame;
        this.scheduleCoalescedFrame(frame);
        this.scheduleIdleCrispFrame();
      }
      return;
    }

    if (method === 'Page.frameNavigated') {
      const frame =
        params.frame && typeof params.frame === 'object'
          ? (params.frame as { parentId?: string; url?: string })
          : undefined;
      if (frame && !frame.parentId && typeof frame.url === 'string') {
        this.currentUrl = frame.url;
        this.emitState();
      }
      return;
    }

    if (method === 'Page.navigatedWithinDocument') {
      if (typeof params.url === 'string') {
        this.currentUrl = params.url;
        this.emitState();
      }
      return;
    }

    if (method === 'Page.loadEventFired') {
      for (const waiter of Array.from(this.loadWaiters)) {
        waiter();
      }
      this.loadWaiters.clear();
    }
  }

  private sendCdp(
    method: string,
    params: Record<string, unknown> = {},
    usePageSession = true
  ): Promise<Record<string, unknown>> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) {
      return Promise.reject(new Error(`CDP WebSocket is not open (cannot call ${method})`));
    }
    if (usePageSession && !this.targetSessionId) {
      return Promise.reject(new Error(`CDP page session is not attached (cannot call ${method})`));
    }

    const id = this.nextCmdId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (usePageSession && this.targetSessionId) {
      payload.sessionId = this.targetSessionId;
    }

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, this.commandTimeoutMs);
      timer.unref?.();

      this.pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify(payload));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private ensureRunning(): void {
    if (!this.running || !this.ws || !this.targetSessionId) {
      throw new Error('CDP browser is not running. Call search.cdp.start first.');
    }
  }

  private waitForLoadOrSettle(): Promise<void> {
    if (this.navigationSettleMs <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.loadWaiters.delete(finish);
        resolve();
      };
      this.loadWaiters.add(finish);
      const timer = setTimeout(finish, this.navigationSettleMs);
      timer.unref?.();
    });
  }

  private async refreshPageMeta(): Promise<{ url: string; title: string }> {
    try {
      const evalRes = await this.sendCdp('Runtime.evaluate', {
        expression: '({ url: String(location.href || ""), title: String(document.title || "") })',
        returnByValue: true,
      });
      const resultObj = evalRes.result as { value?: { url?: string; title?: string } } | undefined;
      const val = resultObj?.value;
      if (val && typeof val === 'object') {
        if (typeof val.url === 'string' && val.url.length > 0) {
          this.currentUrl = val.url;
        }
        if (typeof val.title === 'string') {
          this.currentTitle = val.title;
        }
      }
    } catch {
      // keep last known url/title
    }
    return { url: this.currentUrl, title: this.currentTitle };
  }

  public async stop(): Promise<CdpStatus> {
    const wasRunning = this.running;
    const ws = this.ws;
    const child = this.child;

    if (wasRunning && ws && ws.readyState === WS_OPEN && this.targetSessionId) {
      try {
        await this.sendCdp('Page.stopScreencast', {});
      } catch {
        // ignore stopScreencast failure during shutdown
      }
    }

    this.clearFrameTimers();
    this.running = false;
    this.screencastActive = false;
    this.targetSessionId = null;
    this.ws = null;
    this.child = null;
    this.latestFrame = null;
    this.lastFrameBroadcastAt = 0;
    this.frameEpoch = 0;
    this.loadWaiters.clear();
    this.rejectAllPending(new Error('CDP browser stopped'));

    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
    }

    if (child) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore kill errors
      }
    }

    if (wasRunning) {
      this.emitState();
    }
    return this.status();
  }

  public async navigate(input: CdpNavigateInput): Promise<CdpNavigateResult> {
    const parsed = assertCdpHttpUrl(input.url);
    const normalizedUrl = parsed.toString();
    const actor: CdpActor = input.actor ?? 'user';

    if (!this.running) {
      await this.start();
    }

    const startedAt = Date.now();
    try {
      const navRes = await this.sendCdp('Page.navigate', { url: normalizedUrl });
      if (typeof navRes.errorText === 'string' && navRes.errorText.length > 0) {
        throw new Error(`Navigation failed: ${navRes.errorText}`);
      }
      this.currentUrl = normalizedUrl;
      await this.waitForLoadOrSettle();
      const meta = await this.refreshPageMeta();
      this.emitState();

      const latencyMs = Math.max(0, Date.now() - startedAt);
      const eventId = this.recordNavigation?.({
        url: meta.url || normalizedUrl,
        title: meta.title,
        actor,
        agentSlotId: input.agentSlotId,
        sessionId: input.sessionId,
        latencyMs,
      });

      return {
        url: meta.url || normalizedUrl,
        title: meta.title,
        ...(eventId ? { eventId } : {}),
      };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const errMsg = err instanceof Error ? err.message : String(err);
      this.lastError = errMsg;
      this.recordNavigation?.({
        url: normalizedUrl,
        title: this.currentTitle,
        actor,
        agentSlotId: input.agentSlotId,
        sessionId: input.sessionId,
        latencyMs,
        error: errMsg,
      });
      throw err;
    }
  }

  public async back(): Promise<CdpHistoryResult> {
    this.ensureRunning();
    const hist = await this.sendCdp('Page.getNavigationHistory', {});
    const currentIndex = typeof hist.currentIndex === 'number' ? hist.currentIndex : 0;
    const entries = Array.isArray(hist.entries)
      ? (hist.entries as Array<{ id: number; url?: string; title?: string }>)
      : [];

    if (currentIndex <= 0 || !entries[currentIndex - 1]) {
      return { url: this.currentUrl, title: this.currentTitle, navigated: false };
    }
    const target = entries[currentIndex - 1];
    await this.sendCdp('Page.navigateToHistoryEntry', { entryId: target.id });
    if (typeof target.url === 'string') this.currentUrl = target.url;
    if (typeof target.title === 'string') this.currentTitle = target.title;
    await this.waitForLoadOrSettle();
    const meta = await this.refreshPageMeta();
    this.emitState();
    return { url: meta.url, title: meta.title, navigated: true };
  }

  public async forward(): Promise<CdpHistoryResult> {
    this.ensureRunning();
    const hist = await this.sendCdp('Page.getNavigationHistory', {});
    const currentIndex = typeof hist.currentIndex === 'number' ? hist.currentIndex : 0;
    const entries = Array.isArray(hist.entries)
      ? (hist.entries as Array<{ id: number; url?: string; title?: string }>)
      : [];

    if (currentIndex >= entries.length - 1 || !entries[currentIndex + 1]) {
      return { url: this.currentUrl, title: this.currentTitle, navigated: false };
    }
    const target = entries[currentIndex + 1];
    await this.sendCdp('Page.navigateToHistoryEntry', { entryId: target.id });
    if (typeof target.url === 'string') this.currentUrl = target.url;
    if (typeof target.title === 'string') this.currentTitle = target.title;
    await this.waitForLoadOrSettle();
    const meta = await this.refreshPageMeta();
    this.emitState();
    return { url: meta.url, title: meta.title, navigated: true };
  }

  public async reload(): Promise<{ url: string; title: string }> {
    this.ensureRunning();
    await this.sendCdp('Page.reload', {});
    await this.waitForLoadOrSettle();
    const meta = await this.refreshPageMeta();
    this.emitState();
    return meta;
  }

  public async resize(input: CdpResizeInput): Promise<CdpStatus> {
    const width = clampDimension(input.width, this.viewport.width, MIN_WIDTH, MAX_WIDTH);
    const height = clampDimension(input.height, this.viewport.height, MIN_HEIGHT, MAX_HEIGHT);
    const dpr = clampDeviceScaleFactor(input.deviceScaleFactor, this.deviceScaleFactor);
    this.viewport = { width, height };
    this.deviceScaleFactor = dpr;

    if (this.running && this.ws && this.targetSessionId) {
      if (this.idleCrispTimer) {
        clearTimeout(this.idleCrispTimer);
        this.idleCrispTimer = null;
      }
      await this.sendCdp('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: dpr,
        mobile: false,
      });
      try {
        await this.sendCdp('Page.stopScreencast', {});
      } catch {
        // ignore if not active
      }
      await this.sendCdp('Page.startScreencast', {
        format: 'jpeg',
        quality: this.screencastQuality,
        maxWidth: Math.round(width * dpr),
        maxHeight: Math.round(height * dpr),
        everyNthFrame: 1,
      });
      this.screencastActive = true;
      this.emitState();
    }
    return this.status();
  }

  public async dispatchInput(input: CdpInputEvent): Promise<{ ok: true }> {
    this.ensureRunning();
    if (input.type === 'insertText') {
      await this.sendCdp('Input.insertText', { text: input.text });
      return { ok: true };
    }

    if (
      input.type === 'mousePressed' ||
      input.type === 'mouseReleased' ||
      input.type === 'mouseMoved' ||
      input.type === 'mouseWheel'
    ) {
      const params: Record<string, unknown> = {
        type: input.type,
        x: input.x,
        y: input.y,
      };
      if (input.button !== undefined) params.button = input.button;
      if (input.buttons !== undefined) params.buttons = input.buttons;
      if (input.clickCount !== undefined) params.clickCount = input.clickCount;
      if (input.deltaX !== undefined) params.deltaX = input.deltaX;
      if (input.deltaY !== undefined) params.deltaY = input.deltaY;
      if (input.modifiers !== undefined) params.modifiers = input.modifiers;
      await this.sendCdp('Input.dispatchMouseEvent', params);
      return { ok: true };
    }

    if (input.type === 'keyDown' || input.type === 'keyUp' || input.type === 'char') {
      const params: Record<string, unknown> = {
        type: input.type,
      };
      if (input.key !== undefined) params.key = input.key;
      if (input.code !== undefined) params.code = input.code;
      if (input.text !== undefined) params.text = input.text;
      if (input.unmodifiedText !== undefined) params.unmodifiedText = input.unmodifiedText;
      if (input.windowsVirtualKeyCode !== undefined) {
        params.windowsVirtualKeyCode = input.windowsVirtualKeyCode;
      }
      if (input.nativeVirtualKeyCode !== undefined) {
        params.nativeVirtualKeyCode = input.nativeVirtualKeyCode;
      }
      if (input.modifiers !== undefined) params.modifiers = input.modifiers;
      await this.sendCdp('Input.dispatchKeyEvent', params);
      return { ok: true };
    }

    throw new Error(`Unsupported CDP input event type: ${String((input as { type?: unknown }).type)}`);
  }

  public async screenshot(): Promise<CdpFrame> {
    this.ensureRunning();
    if (this.latestFrame) {
      return { ...this.latestFrame };
    }
    const res = await this.sendCdp('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 75,
    });
    const data = typeof res.data === 'string' ? res.data : '';
    const frame: CdpFrame = {
      data,
      format: 'jpeg',
      width: this.viewport.width,
      height: this.viewport.height,
      url: this.currentUrl,
      title: this.currentTitle,
      timestamp: Date.now(),
    };
    this.latestFrame = frame;
    return { ...frame };
  }

  public async extract(input: CdpExtractInput = {}): Promise<CdpExtractResult> {
    this.ensureRunning();
    const res = await this.sendCdp('Runtime.evaluate', {
      expression:
        '({ url: String(location.href || ""), title: String(document.title || ""), text: String((document.body && document.body.innerText) || "") })',
      returnByValue: true,
    });
    const resultObj = res.result as
      | { value?: { url?: string; title?: string; text?: string } }
      | undefined;
    const val = resultObj?.value ?? {};
    const url = typeof val.url === 'string' && val.url.length > 0 ? val.url : this.currentUrl;
    const title = typeof val.title === 'string' ? val.title : this.currentTitle;
    let text = typeof val.text === 'string' ? val.text.trim() : '';

    if (
      typeof input.maxChars === 'number' &&
      Number.isFinite(input.maxChars) &&
      input.maxChars > 0
    ) {
      text = text.slice(0, Math.floor(input.maxChars));
    }

    this.currentUrl = url;
    this.currentTitle = title;
    return { url, title, text };
  }
}
