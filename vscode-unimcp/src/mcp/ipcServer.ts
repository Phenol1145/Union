import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs/promises';
import { McpToolsRegistry } from './tools';
import { JsonRpcRequest, JsonRpcResponse } from './protocol';

export class McpIpcServer {
  private server: net.Server | undefined;
  private registry: McpToolsRegistry;
  private port: number;
  private discoveryFilePath: string;
  private isRunning: boolean = false;
  private connectionCount: number = 0;

  constructor(registry: McpToolsRegistry, defaultPort: number = 47291) {
    this.registry = registry;
    this.port = defaultPort;
    this.discoveryFilePath = path.join(os.tmpdir(), 'unimcp-bridge-info.json');
  }

  public async start(): Promise<number> {
    if (this.isRunning) {
      return this.port;
    }

    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        this.connectionCount++;
        socket.on('close', () => {
          this.connectionCount = Math.max(0, this.connectionCount - 1);
        });
        let buffer = '';

        socket.on('data', async (chunk) => {
          buffer += chunk.toString('utf-8');
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) {
              continue;
            }
            try {
              const req: JsonRpcRequest = JSON.parse(trimmed);
              const res = await this.handleJsonRpc(req);
              socket.write(JSON.stringify(res) + '\n');
            } catch (err) {
              const errRes: JsonRpcResponse = {
                jsonrpc: '2.0',
                id: undefined,
                error: {
                  code: -32700,
                  message: `Parse error: ${err instanceof Error ? err.message : String(err)}`,
                },
              };
              socket.write(JSON.stringify(errRes) + '\n');
            }
          }
        });

        socket.on('error', (err) => {
          console.warn('[UniMCP IPC] Socket error:', err);
        });
      });

      server.on('error', (err: { code?: string }) => {
        if (err.code === 'EADDRINUSE') {
          // If port occupied, try ephemeral port 0
          console.warn(`[UniMCP IPC] Port ${this.port} in use, trying dynamic port...`);
          server.listen(0, '127.0.0.1');
        } else {
          reject(err);
        }
      });

      server.listen(this.port, '127.0.0.1', async () => {
        const address = server.address() as net.AddressInfo;
        this.port = address.port;
        this.server = server;
        this.isRunning = true;

        try {
          await fs.writeFile(
            this.discoveryFilePath,
            JSON.stringify(
              {
                port: this.port,
                host: '127.0.0.1',
                pid: process.pid,
                startedAt: Date.now(),
              },
              null,
              2
            ),
            'utf-8'
          );
        } catch (e) {
          console.error('[UniMCP IPC] Failed to write discovery file:', e);
        }

        resolve(this.port);
      });
    });
  }

  public async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    this.connectionCount = 0;

    try {
      await fs.unlink(this.discoveryFilePath);
    } catch {
      // Ignore
    }

    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          this.isRunning = false;
          resolve();
        });
      } else {
        this.isRunning = false;
        resolve();
      }
    });
  }

  public async handleJsonRpc(req: JsonRpcRequest): Promise<JsonRpcResponse> {
    const id = req.id;
    const method = req.method;
    const params = req.params || {};

    try {
      switch (method) {
        case 'initialize': {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: {
                tools: {},
              },
              serverInfo: {
                name: 'unimcp',
                version: '0.4.2',
              },
            },
          };
        }

        case 'notifications/initialized': {
          return {
            jsonrpc: '2.0',
            id,
            result: {},
          };
        }

        case 'tools/list': {
          const tools = this.registry.getToolDefinitions();
          return {
            jsonrpc: '2.0',
            id,
            result: {
              tools,
            },
          };
        }

        case 'tools/call': {
          const name = params.name as string;
          const args = (params.arguments as Record<string, unknown>) || {};
          if (!name) {
            return {
              jsonrpc: '2.0',
              id,
              error: {
                code: -32602,
                message: 'Invalid params: "name" is required for tools/call.',
              },
            };
          }
          const callResult = await this.registry.callTool(name, args);
          return {
            jsonrpc: '2.0',
            id,
            result: callResult,
          };
        }

        case 'ping': {
          return {
            jsonrpc: '2.0',
            id,
            result: 'pong',
          };
        }

        default:
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32601,
              message: `Method not found: "${method}".`,
            },
          };
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: `Internal error: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }
  }

  public getPort(): number {
    return this.port;
  }

  public getConnectionCount(): number {
    return this.connectionCount;
  }
}
