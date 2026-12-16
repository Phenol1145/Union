#!/usr/bin/env node

/**
 * UniMCP - Stdio MCP Bridge Server
 * Relays MCP standard stdio JSON-RPC protocol to the local VSCode UniMCP extension IPC server.
 */

const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const readline = require('readline');

const DISCOVERY_FILE = path.join(os.tmpdir(), 'unimcp-bridge-info.json');

function getBridgeInfo() {
  try {
    if (fs.existsSync(DISCOVERY_FILE)) {
      const data = fs.readFileSync(DISCOVERY_FILE, 'utf-8');
      return JSON.parse(data);
    }
  } catch {
    // Ignore
  }
  return null;
}

let activeSocket = null;
let pendingRequests = new Map();

function connectToExtension(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ port, host }, () => {
      resolve(socket);
    });

    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const res = JSON.parse(trimmed);
          if (res.id !== undefined && pendingRequests.has(res.id)) {
            const { resolve: reqResolve } = pendingRequests.get(res.id);
            pendingRequests.delete(res.id);
            reqResolve(res);
          } else {
            // Forward unsolicited response or notification directly to stdout
            process.stdout.write(trimmed + '\n');
          }
        } catch (e) {
          console.error('[UniMCP Bridge] Error parsing response from extension:', e);
        }
      }
    });

    socket.on('error', (err) => {
      activeSocket = null;
      for (const [, { reject: reqReject }] of pendingRequests) {
        reqReject(err);
      }
      pendingRequests.clear();
      reject(err);
    });

    socket.on('close', () => {
      activeSocket = null;
    });
  });
}

async function forwardRequest(req) {
  let bridgeInfo = getBridgeInfo();
  if (!bridgeInfo) {
    throw new Error('UniMCP VSCode extension is not currently running or active.');
  }

  if (!activeSocket) {
    activeSocket = await connectToExtension(bridgeInfo.port, bridgeInfo.host);
  }

  return new Promise((resolve, reject) => {
    if (req.id !== undefined) {
      pendingRequests.set(req.id, { resolve, reject });
    }
    activeSocket.write(JSON.stringify(req) + '\n');
    if (req.id === undefined) {
      resolve(null);
    }
  });
}

// Fallback tool list when VSCode is offline
const FALLBACK_TOOLS = [
  {
    name: 'unimcp_get_companion_context',
    description: 'Get real-time companion developer context snapshot from VSCode (active document, cursor, selections, layout, git status).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'unimcp_diagnose_environment',
    description: 'Diagnose workspace development environment, compilers, and VSCode settings.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'unimcp_tune_settings',
    description: 'Read or update VSCode settings (workspace or global level).',
    inputSchema: { type: 'object', properties: { action: { type: 'string' } }, required: ['action'] }
  },
  {
    name: 'unimcp_apply_preset',
    description: 'Apply curated configuration preset to optimize VSCode for specific engineering workflows.',
    inputSchema: { type: 'object', properties: { presetId: { type: 'string' } }, required: ['presetId'] }
  },
  {
    name: 'unimcp_execute_vscode_command',
    description: 'Execute any VSCode command in the running editor.',
    inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] }
  }
];

async function handleFallback(req) {
  const { id, method } = req;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'unimcp-offline-fallback', version: '0.1.0' }
      }
    };
  }
  if (method === 'notifications/initialized') {
    return null;
  }
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: FALLBACK_TOOLS }
    };
  }
  if (method === 'tools/call') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{
          type: 'text',
          text: 'VSCode with UniMCP extension is currently not running. Please start VSCode or open this workspace to use live companion and environment tuning tools.'
        }]
      }
    };
  }
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  try {
    const req = JSON.parse(trimmed);
    try {
      const res = await forwardRequest(req);
      if (res) {
        process.stdout.write(JSON.stringify(res) + '\n');
      }
    } catch {
      // Fallback
      const fallbackRes = await handleFallback(req);
      if (fallbackRes) {
        process.stdout.write(JSON.stringify(fallbackRes) + '\n');
      }
    }
  } catch (err) {
    const parseErr = {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: `Parse error: ${err.message}` }
    };
    process.stdout.write(JSON.stringify(parseErr) + '\n');
  }
});
