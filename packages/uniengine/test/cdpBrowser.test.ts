import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CdpBrowserManager,
  createEngineKernels,
  SearchSubengine,
  UniGateway,
  type CdpChildProcessLike,
  type CdpFrame,
  type CdpStatus,
  type CdpWebSocketEvent,
  type CdpWebSocketLike,
} from '../dist/index.js';

const EMOJI_RE = /\p{Extended_Pictographic}/u;

interface RecordedCdpCommand {
  id: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

class MockCdpHarness {
  public readonly spawnedCalls: Array<{ binary: string; args: string[] }> = [];
  public readonly commands: RecordedCdpCommand[] = [];
  public readonly killedSignals: Array<NodeJS.Signals | number | undefined> = [];
  public wsClosed = false;
  public currentUrl = 'about:blank';
  public currentTitle = '';
  public currentBodyText = 'Initial page body';
  public history: Array<{ id: number; url: string; title: string }> = [
    { id: 1, url: 'about:blank', title: '' },
  ];
  public historyIndex = 0;
  public screenshotPngData = 'MOCK_SCREENSHOT_PNG_BASE64';
  public screenshotJpegData = 'MOCK_SCREENSHOT_JPEG_BASE64';

  private wsListeners = new Map<string, Set<(ev: CdpWebSocketEvent) => void>>();
  private wsReadyState = 0;

  public readonly spawnImpl = (
    binary: string,
    args: string[]
  ): CdpChildProcessLike => {
    this.spawnedCalls.push({ binary, args });
    const procEmitter = new EventEmitter();
    const stderrEmitter = new EventEmitter();

    queueMicrotask(() => {
      stderrEmitter.emit(
        'data',
        Buffer.from('DevTools listening on ws://127.0.0.1:49152/devtools/browser/mock-guid-1\n')
      );
    });

    return {
      pid: 42424,
      stderr: stderrEmitter,
      kill: (signal?: NodeJS.Signals | number) => {
        this.killedSignals.push(signal);
        procEmitter.emit('exit', 0);
        return true;
      },
      on: (event: 'exit' | 'error', listener: (...a: unknown[]) => void) => {
        procEmitter.on(event, listener);
        return procEmitter;
      },
    };
  };

  public readonly wsFactory = (): CdpWebSocketLike => {
    this.wsReadyState = 0;
    this.wsClosed = false;
    this.wsListeners.clear();

    queueMicrotask(() => {
      this.wsReadyState = 1;
      this.dispatchWsEvent('open', {});
    });

    const harnessReadyState = () => this.wsReadyState;

    return {
      get readyState() {
        return harnessReadyState();
      },
      send: (raw: string) => {
        const msg = JSON.parse(raw) as RecordedCdpCommand;
        this.commands.push(msg);
        this.handleCommand(msg);
      },
      close: () => {
        this.wsReadyState = 3;
        this.wsClosed = true;
        this.dispatchWsEvent('close', { code: 1000 });
      },
      addEventListener: (type, listener) => {
        let set = this.wsListeners.get(type);
        if (!set) {
          set = new Set();
          this.wsListeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener: (type, listener) => {
        this.wsListeners.get(type)?.delete(listener);
      },
    };
  };

  private dispatchWsEvent(type: string, ev: CdpWebSocketEvent): void {
    for (const listener of Array.from(this.wsListeners.get(type) ?? [])) {
      listener(ev);
    }
  }

  public sendServerMessage(payload: Record<string, unknown>): void {
    this.dispatchWsEvent('message', { data: JSON.stringify(payload) });
  }

  public emitScreencastFrame(dataBase64: string, frameSessionId: number, width = 1280, height = 800): void {
    this.sendServerMessage({
      method: 'Page.screencastFrame',
      sessionId: 'mock-page-session-1',
      params: {
        data: dataBase64,
        sessionId: frameSessionId,
        metadata: { deviceWidth: width, deviceHeight: height },
      },
    });
  }

  private handleCommand(cmd: RecordedCdpCommand): void {
    const reply = (result: Record<string, unknown>) => {
      queueMicrotask(() => {
        this.sendServerMessage({ id: cmd.id, result });
      });
    };

    switch (cmd.method) {
      case 'Target.getTargets':
        reply({ targetInfos: [{ targetId: 'target-page-1', type: 'page', url: 'about:blank' }] });
        return;
      case 'Target.createTarget':
        reply({ targetId: 'target-page-created' });
        return;
      case 'Target.attachToTarget':
        reply({ sessionId: 'mock-page-session-1' });
        return;
      case 'Page.enable':
      case 'Runtime.enable':
      case 'Emulation.setDeviceMetricsOverride':
      case 'Page.startScreencast':
      case 'Page.stopScreencast':
      case 'Page.screencastFrameAck':
      case 'Input.dispatchMouseEvent':
      case 'Input.dispatchKeyEvent':
      case 'Input.insertText':
        reply({});
        return;
      case 'Page.navigate': {
        const url = String(cmd.params.url ?? '');
        this.currentUrl = url;
        this.currentTitle = `Title for ${new URL(url).hostname}`;
        this.currentBodyText = `Rendered SPA content for ${url}\nLine 2`;
        this.history = this.history.slice(0, this.historyIndex + 1);
        this.history.push({
          id: this.history.length + 1,
          url: this.currentUrl,
          title: this.currentTitle,
        });
        this.historyIndex = this.history.length - 1;
        reply({ frameId: 'frame-main-1' });
        queueMicrotask(() => {
          this.sendServerMessage({
            method: 'Page.frameNavigated',
            sessionId: 'mock-page-session-1',
            params: { frame: { id: 'frame-main-1', url: this.currentUrl } },
          });
          this.sendServerMessage({
            method: 'Page.loadEventFired',
            sessionId: 'mock-page-session-1',
            params: { timestamp: Date.now() / 1000 },
          });
        });
        return;
      }
      case 'Page.getNavigationHistory':
        reply({ currentIndex: this.historyIndex, entries: this.history });
        return;
      case 'Page.navigateToHistoryEntry': {
        const entryId = Number(cmd.params.entryId);
        const idx = this.history.findIndex((e) => e.id === entryId);
        if (idx >= 0) {
          this.historyIndex = idx;
          this.currentUrl = this.history[idx].url;
          this.currentTitle = this.history[idx].title;
        }
        reply({});
        return;
      }
      case 'Page.reload':
        reply({});
        return;
      case 'Page.captureScreenshot':
        if (cmd.params.format === 'png') {
          reply({ data: this.screenshotPngData });
        } else {
          reply({ data: this.screenshotJpegData });
        }
        return;
      case 'Runtime.evaluate': {
        const expr = String(cmd.params.expression ?? '');
        if (expr.includes('innerText')) {
          reply({
            result: {
              type: 'object',
              value: {
                url: this.currentUrl,
                title: this.currentTitle,
                text: this.currentBodyText,
              },
            },
          });
        } else {
          reply({
            result: {
              type: 'object',
              value: {
                url: this.currentUrl,
                title: this.currentTitle,
              },
            },
          });
        }
        return;
      }
      default:
        reply({});
    }
  }
}

describe('CdpBrowserManager (mock CDP transport)', () => {
  it('supports lifecycle start/stop, navigate, history, resize, screencast ack, input dispatch, and DOM extract', async () => {
    const harness = new MockCdpHarness();
    const frames: CdpFrame[] = [];
    const states: CdpStatus[] = [];

    const cdp = new CdpBrowserManager({
      binaryPath: '/mock/bin/chromium',
      navigationSettleMs: 10,
      spawnImpl: harness.spawnImpl,
      wsFactory: harness.wsFactory,
      onFrame: (f) => frames.push(f),
      onState: (s) => states.push(s),
    });

    const s0 = cdp.status();
    assert.equal(s0.running, false);
    assert.equal(s0.available, true);
    assert.equal(s0.binaryPath, '/mock/bin/chromium');
    assert.equal(s0.hasFrame, false);

    // Doctor passes when binary, WebSocket, and profileDir are ready
    const docPass = cdp.doctor();
    assert.equal(docPass.ok, true);
    assert.equal(docPass.binaryPath, '/mock/bin/chromium');
    assert.ok(docPass.checks.every((c) => c.pass));

    // Doctor fails when no binary is found
    const missingBinCdp = new CdpBrowserManager({
      findBinaryImpl: () => undefined,
      checkProfileDirImpl: () => ({ pass: true, detail: 'ok' }),
    });
    const docFail = missingBinCdp.doctor();
    assert.equal(docFail.ok, false);
    assert.equal(
      docFail.checks.find((c) => c.name === 'chromium_binary')?.pass,
      false
    );

    // Start
    const s1 = await cdp.start({ width: 1024, height: 768 });
    assert.equal(s1.running, true);
    assert.equal(s1.screencastActive, true);
    assert.deepEqual(s1.viewport, { width: 1024, height: 768 });
    assert.equal(harness.spawnedCalls.length, 1);
    assert.ok(harness.spawnedCalls[0].args.includes('--headless=new'));
    assert.ok(harness.spawnedCalls[0].args.includes('--remote-debugging-port=0'));

    // Screenshot before any screencast frame falls back to Page.captureScreenshot
    const shot0 = await cdp.screenshot();
    assert.equal(shot0.data, 'MOCK_SCREENSHOT_JPEG_BASE64');
    assert.equal(shot0.format, 'jpeg');

    // Navigate
    const nav1 = await cdp.navigate({ url: 'https://docs.union.dev/phase-s2' });
    assert.equal(nav1.url, 'https://docs.union.dev/phase-s2');
    assert.equal(nav1.title, 'Title for docs.union.dev');

    // Invalid protocol rejected
    await assert.rejects(() => cdp.navigate({ url: 'file:///etc/passwd' }), /Unsupported URL protocol/);

    const nav2 = await cdp.navigate({ url: 'https://example.org/spa' });
    assert.equal(nav2.url, 'https://example.org/spa');

    // History back / forward / reload
    const backRes = await cdp.back();
    assert.equal(backRes.navigated, true);
    assert.equal(backRes.url, 'https://docs.union.dev/phase-s2');

    const fwdRes = await cdp.forward();
    assert.equal(fwdRes.navigated, true);
    assert.equal(fwdRes.url, 'https://example.org/spa');

    const reloadRes = await cdp.reload();
    assert.equal(reloadRes.url, 'https://example.org/spa');

    // Screencast frame arrives -> immediate ack + cached frame + listener callback
    harness.emitScreencastFrame('LIVE_FRAME_JPEG_B64', 77, 1024, 768);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(frames.length, 1);
    assert.equal(frames[0].data, 'LIVE_FRAME_JPEG_B64');
    assert.equal(frames[0].url, 'https://example.org/spa');
    assert.ok(
      harness.commands.some(
        (c) => c.method === 'Page.screencastFrameAck' && c.params.sessionId === 77
      )
    );
    const cachedShot = await cdp.screenshot();
    assert.equal(cachedShot.data, 'LIVE_FRAME_JPEG_B64');

    // Resize clamps bounds and restarts screencast
    const resized = await cdp.resize({ width: 9999, height: 100 });
    assert.deepEqual(resized.viewport, { width: 1920, height: 240 });
    assert.ok(
      harness.commands.some(
        (c) =>
          c.method === 'Emulation.setDeviceMetricsOverride' &&
          c.params.width === 1920 &&
          c.params.height === 240
      )
    );

    // Input dispatch: mouse, keyboard, and Chinese IME insertText
    await cdp.dispatchInput({ type: 'mousePressed', x: 120, y: 240, button: 'left', clickCount: 1 });
    await cdp.dispatchInput({ type: 'mouseWheel', x: 120, y: 240, deltaX: 0, deltaY: 120 });
    await cdp.dispatchInput({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await cdp.dispatchInput({ type: 'insertText', text: '联合搜索测试' });

    assert.ok(
      harness.commands.some(
        (c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed' && c.params.x === 120
      )
    );
    assert.ok(
      harness.commands.some(
        (c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mouseWheel' && c.params.deltaY === 120
      )
    );
    assert.ok(
      harness.commands.some(
        (c) => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyDown' && c.params.key === 'Enter'
      )
    );
    assert.ok(
      harness.commands.some(
        (c) => c.method === 'Input.insertText' && c.params.text === '联合搜索测试'
      )
    );

    // DOM extract with maxChars
    const extracted = await cdp.extract({ maxChars: 25 });
    assert.equal(extracted.url, 'https://example.org/spa');
    assert.equal(extracted.title, 'Title for example.org');
    assert.equal(extracted.text.length, 25);

    // Stop cleanly kills child process and closes WS
    const stopped = await cdp.stop();
    assert.equal(stopped.running, false);
    assert.equal(stopped.screencastActive, false);
    assert.equal(harness.wsClosed, true);
    assert.equal(harness.killedSignals.length, 1);
    assert.ok(states.length >= 2);
  });

  it('uses Retina deviceScaleFactor=2 by default, clamps DPR in start/resize, coalesces burst frames with prompt ack, and emits idle crisp PNG frame', async () => {
    const harness = new MockCdpHarness();
    const frames: CdpFrame[] = [];

    const cdp = new CdpBrowserManager({
      binaryPath: '/mock/bin/chromium',
      navigationSettleMs: 5,
      minFrameIntervalMs: 45,
      idleCrispDelayMs: 90,
      spawnImpl: harness.spawnImpl,
      wsFactory: harness.wsFactory,
      onFrame: (f) => frames.push(f),
    });

    try {
      const s1 = await cdp.start({ width: 1000, height: 600 });
      assert.equal(s1.deviceScaleFactor, 2);

      const metricsCmd = harness.commands.find(
        (c) => c.method === 'Emulation.setDeviceMetricsOverride'
      );
      assert.ok(metricsCmd);
      assert.equal(metricsCmd.params.width, 1000);
      assert.equal(metricsCmd.params.height, 600);
      assert.equal(metricsCmd.params.deviceScaleFactor, 2);

      const startCastCmd = harness.commands.find((c) => c.method === 'Page.startScreencast');
      assert.ok(startCastCmd);
      assert.equal(startCastCmd.params.format, 'jpeg');
      assert.equal(startCastCmd.params.quality, 86);
      assert.equal(startCastCmd.params.everyNthFrame, 1);
      assert.equal(startCastCmd.params.maxWidth, 2000);
      assert.equal(startCastCmd.params.maxHeight, 1200);

      // Resize with out-of-range DPR (clamped to 1..2)
      const s2 = await cdp.resize({ width: 800, height: 500, deviceScaleFactor: 0.5 });
      assert.equal(s2.deviceScaleFactor, 1);
      const resizedMetrics = [...harness.commands]
        .reverse()
        .find((c) => c.method === 'Emulation.setDeviceMetricsOverride');
      assert.equal(resizedMetrics?.params.deviceScaleFactor, 1);
      const resizedCast = [...harness.commands]
        .reverse()
        .find((c) => c.method === 'Page.startScreencast');
      assert.equal(resizedCast?.params.maxWidth, 800);
      assert.equal(resizedCast?.params.maxHeight, 500);

      const s3 = await cdp.resize({ width: 800, height: 500, deviceScaleFactor: 4 });
      assert.equal(s3.deviceScaleFactor, 2);

      // Burst 5 rapid screencast frames: all 5 must be acked promptly, intermediate frames coalesced
      harness.emitScreencastFrame('FRAME_1', 101, 800, 500);
      harness.emitScreencastFrame('FRAME_2', 102, 800, 500);
      harness.emitScreencastFrame('FRAME_3', 103, 800, 500);
      harness.emitScreencastFrame('FRAME_4', 104, 800, 500);
      harness.emitScreencastFrame('FRAME_5', 105, 800, 500);

      await new Promise((r) => setTimeout(r, 15));
      const ackIds = harness.commands
        .filter((c) => c.method === 'Page.screencastFrameAck')
        .map((c) => c.params.sessionId);
      assert.deepEqual(ackIds, [101, 102, 103, 104, 105]);
      // Only FRAME_1 emitted immediately; FRAME_2..4 superseded by FRAME_5
      assert.equal(frames.length, 1);
      assert.equal(frames[0].data, 'FRAME_1');
      assert.equal(frames[0].format, 'jpeg');

      // After minFrameIntervalMs, trailing FRAME_5 flushes
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(frames.length, 2);
      assert.equal(frames[1].data, 'FRAME_5');
      assert.equal(frames[1].format, 'jpeg');

      // After idleCrispDelayMs quiet period, ONE crisp lossless PNG frame is captured & emitted
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(frames.length, 3);
      assert.equal(frames[2].format, 'png');
      assert.equal(frames[2].data, 'MOCK_SCREENSHOT_PNG_BASE64');
      assert.equal(frames[2].deviceScaleFactor, 2);

      // Wait longer to confirm idle crisp capture fires only ONCE per quiet period
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(frames.length, 3);
    } finally {
      await cdp.stop();
    }
  });

  it('falls back to high-quality JPEG (95) when idle crisp PNG exceeds size budget', async () => {
    const harness = new MockCdpHarness();
    // 300 bytes decoded (> maxCrispPngBytes = 100)
    harness.screenshotPngData = Buffer.alloc(300, 1).toString('base64');
    harness.screenshotJpegData = 'HIGH_Q_JPEG_FALLBACK_B64';
    const frames: CdpFrame[] = [];

    const cdp = new CdpBrowserManager({
      binaryPath: '/mock/bin/chromium',
      navigationSettleMs: 5,
      minFrameIntervalMs: 10,
      idleCrispDelayMs: 40,
      maxCrispPngBytes: 100,
      spawnImpl: harness.spawnImpl,
      wsFactory: harness.wsFactory,
      onFrame: (f) => frames.push(f),
    });

    try {
      await cdp.start({ width: 800, height: 600 });
      harness.emitScreencastFrame('SCROLL_FRAME_B64', 201, 800, 600);
      await new Promise((r) => setTimeout(r, 110));

      assert.equal(frames.length, 2);
      assert.equal(frames[0].data, 'SCROLL_FRAME_B64');
      assert.equal(frames[1].format, 'jpeg');
      assert.equal(frames[1].data, 'HIGH_Q_JPEG_FALLBACK_B64');
      const fallbackCmd = [...harness.commands]
        .reverse()
        .find((c) => c.method === 'Page.captureScreenshot' && c.params.format === 'jpeg');
      assert.equal(fallbackCmd?.params.quality, 95);
    } finally {
      await cdp.stop();
    }
  });
});

describe('UniGateway search.cdp.* RPCs & WS frame/state broadcast', () => {
  it('routes all search.cdp.* RPCs, broadcasts search.cdp.frame/state, records agent events, and stops on dispose', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'unisearch-cdp-gw-'));
    const harness = new MockCdpHarness();
    const cdp = new CdpBrowserManager({
      binaryPath: '/mock/bin/edge',
      navigationSettleMs: 10,
      spawnImpl: harness.spawnImpl,
      wsFactory: harness.wsFactory,
    });
    const kernels = createEngineKernels({
      dbPath: ':memory:',
      workspaceRoot: tmpDir,
      webPolicy: { browser: cdp },
    });
    const search = new SearchSubengine({ kernels });
    assert.equal(search.cdp, kernels.web.browser);
    const gateway = await UniGateway.createDefault({
      workspaceRoot: tmpDir,
      kernelsDbPath: ':memory:',
      search,
    });

    const wsEvents: Array<Record<string, unknown>> = [];
    const off = gateway.onGatewayEvent((ev) => wsEvents.push(ev));

    try {
      const call = async (method: string, params: Record<string, unknown> = {}) => {
        const res = await gateway.handle({
          id: `req_${method}`,
          ns: 'search',
          method,
          params,
        });
        assert.equal(res.ok, true, `search.${method} failed: ${res.error?.message}`);
        return res.result;
      };

      const st0 = (await call('cdp.status')) as CdpStatus;
      assert.equal(st0.running, false);
      assert.equal(st0.available, true);

      const doc = (await call('cdp.doctor')) as { ok: boolean; checks: Array<{ name: string; pass: boolean }> };
      assert.equal(doc.ok, true);
      assert.ok(doc.checks.length >= 3);

      const started = (await call('cdp.start', { width: 1100, height: 700 })) as CdpStatus;
      assert.equal(started.running, true);
      assert.deepEqual(started.viewport, { width: 1100, height: 700 });

      const nav = (await call('cdp.navigate', {
        url: 'https://union.dev/cdp-live',
        actor: 'agent',
        agentSlotId: 'slot-cdp-1',
      })) as { url: string; title: string; eventId?: string };
      assert.equal(nav.url, 'https://union.dev/cdp-live');
      assert.ok(nav.eventId?.startsWith('sevt_'));

      // Agent navigation recorded in search events ledger
      const events = (await call('events.list', { actor: 'agent', agentSlotId: 'slot-cdp-1' })) as Array<{
        id: string;
        url: string;
      }>;
      assert.equal(events.length, 1);
      assert.equal(events[0].url, 'https://union.dev/cdp-live');

      // Broadcast screencast frame over Gateway WS
      harness.emitScreencastFrame('GW_FRAME_B64', 99, 1100, 700);
      await new Promise((r) => setTimeout(r, 15));

      const frameEvents = wsEvents.filter((e) => e.type === 'search.cdp.frame');
      const stateEvents = wsEvents.filter((e) => e.type === 'search.cdp.state');
      assert.ok(frameEvents.length >= 1, 'expected search.cdp.frame WS event');
      assert.ok(stateEvents.length >= 1, 'expected search.cdp.state WS event');

      const shot = (await call('cdp.screenshot')) as CdpFrame;
      assert.equal(shot.data, 'GW_FRAME_B64');

      await call('cdp.input', { type: 'insertText', text: 'hello' });
      await call('cdp.resize', { width: 800, height: 600 });
      await call('cdp.reload');
      await call('cdp.back');
      await call('cdp.forward');

      const extracted = (await call('cdp.extract', { maxChars: 100 })) as {
        url: string;
        title: string;
        text: string;
      };
      assert.ok(extracted.text.includes('Rendered SPA content'));
    } finally {
      off();
      await gateway.dispose();
      // Dispose must have stopped the CDP browser cleanly
      assert.equal(cdp.status().running, false);
      assert.equal(harness.killedSignals.length, 1);
      kernels.dispose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('cdpBrowser.ts lives in kernels/ with zero bare fetch and zero colored emojis, and src/search/ has zero child_process/node:fs', async () => {
    const filePath = path.resolve(import.meta.dirname, '../src/kernels/cdpBrowser.ts');
    const content = await fs.readFile(filePath, 'utf8');
    assert.ok(!/\bglobalThis\.fetch\b/.test(content), 'cdpBrowser.ts must not call globalThis.fetch');
    assert.ok(!/(?<![.\w])fetch\s*\(/.test(content), 'cdpBrowser.ts must not call bare fetch()');
    assert.equal(EMOJI_RE.test(content), false, 'cdpBrowser.ts must not contain colored emojis');

    const searchDir = path.resolve(import.meta.dirname, '../src/search');
    const searchFiles = (await fs.readdir(searchDir)).filter((f) => f.endsWith('.ts'));
    for (const sf of searchFiles) {
      const src = await fs.readFile(path.join(searchDir, sf), 'utf8');
      assert.ok(!/from\s+['"]node:child_process/.test(src), `${sf} must not import node:child_process`);
      assert.ok(!/from\s+['"]node:fs/.test(src), `${sf} must not import node:fs`);
    }
  });
});
