import * as vscode from 'vscode';
import { CompanionContextManager } from '../companion/contextManager';
import { EnvironmentDiagnostics } from '../environment/diagnostics';
import { EnvironmentConfigManager } from '../environment/configManager';
import { CONFIG_PRESETS } from '../environment/presets';
import { McpToolDefinition, McpToolCallResult } from './protocol';
import { MatrixRunner } from '../execution/matrixRunner';
import { UniMcpScheduler } from '../temporal/scheduler';
import { ToolLibraryManager } from '../evolution/toolLibraryManager';
import { SystemReminder } from '../temporal/systemReminder';
import {
  dispatchPtcExecute,
  queryPtcHealth,
  RemoteAgentCoordinator,
  type PtcGatewayLike,
  type PtcRequestLanguage,
  type WorkerType,
} from './agentGateway';

export interface ToolCallRecord {
  tool: string;
  timestamp: number;
  durationMs: number;
  ok: boolean;
  error?: string;
}

export interface ToolCallStats {
  totalCalls: number;
  counts: Record<string, number>;
  lastCalls: Record<string, ToolCallRecord>;
  recent: ToolCallRecord[];
}

const MAX_RECENT_TOOL_CALLS = 50;

export class McpToolsRegistry {
  private companion: CompanionContextManager;
  private diagnostics: EnvironmentDiagnostics;
  private configManager: EnvironmentConfigManager;
  private matrixRunner: MatrixRunner;
  private scheduler: UniMcpScheduler;
  private toolLibraryManager: ToolLibraryManager;
  private agentCoordinator: RemoteAgentCoordinator;
  private ptcGatewayClient?: PtcGatewayLike;
  private callCounts: Map<string, number> = new Map();
  private lastCalls: Map<string, ToolCallRecord> = new Map();
  private recentCalls: ToolCallRecord[] = [];

  constructor(
    companion: CompanionContextManager,
    diagnostics: EnvironmentDiagnostics,
    configManager: EnvironmentConfigManager,
    matrixRunner?: MatrixRunner,
    scheduler?: UniMcpScheduler,
    toolLibraryManager?: ToolLibraryManager,
    agentCoordinator?: RemoteAgentCoordinator,
    ptcGatewayClient?: PtcGatewayLike
  ) {
    this.companion = companion;
    this.diagnostics = diagnostics;
    this.configManager = configManager;
    this.matrixRunner = matrixRunner || new MatrixRunner();
    this.scheduler = scheduler || new UniMcpScheduler();
    this.toolLibraryManager = toolLibraryManager || new ToolLibraryManager();
    this.agentCoordinator = agentCoordinator || new RemoteAgentCoordinator();
    this.ptcGatewayClient = ptcGatewayClient;
  }

  public getMatrixRunner(): MatrixRunner { return this.matrixRunner; }
  public getScheduler(): UniMcpScheduler { return this.scheduler; }
  public getToolLibraryManager(): ToolLibraryManager { return this.toolLibraryManager; }
  public getAgentCoordinator(): RemoteAgentCoordinator { return this.agentCoordinator; }

  public getToolDefinitions(): McpToolDefinition[] {
    return [
      {
        name: 'unimcp_get_companion_context',
        description: 'Get the real-time companion developer context snapshot from VSCode: active document, cursor coordinates, selections, visible split editors, debugging session, terminal status, and recent development actions.',
        inputSchema: {
          type: 'object',
          properties: {
            format: {
              type: 'string',
              description: 'Format of output: "markdown" (human/LLM readable) or "json" (structured raw data). Defaults to "markdown".',
              enum: ['markdown', 'json'],
              default: 'markdown',
            },
            maxEvents: {
              type: 'number',
              description: 'Maximum number of recent developer events to include. Defaults to 20.',
              default: 20,
            },
          },
        },
      },
      {
        name: 'unimcp_diagnose_environment',
        description: 'Diagnose workspace development environment, including language toolchains (Node/pnpm/npm/Git/Docker/Python/Rust/Go), .vscode configuration files health, and team recommended extensions.',
        inputSchema: {
          type: 'object',
          properties: {
            format: {
              type: 'string',
              description: 'Format of output: "markdown" or "json". Defaults to "markdown".',
              enum: ['markdown', 'json'],
              default: 'markdown',
            },
          },
        },
      },
      {
        name: 'unimcp_tune_settings',
        description: 'Read or safely update VSCode settings (workspace or global level). Supports batch updating multiple configuration keys.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: 'Action to perform: "get" to read a setting, "set" to update a setting, or "batch" to update multiple settings.',
              enum: ['get', 'set', 'batch'],
            },
            key: {
              type: 'string',
              description: 'Setting key to read or write (e.g., "editor.formatOnSave"). Required for "get" and "set".',
            },
            value: {
              type: 'string',
              description: 'JSON-serialized value or string value to write. Required for "set".',
            },
            items: {
              type: 'string',
              description: 'JSON-serialized array of { key: string, value: any, target?: "Global"|"Workspace" } for "batch" action.',
            },
            target: {
              type: 'string',
              description: 'Target configuration scope: "Workspace" (default) or "Global".',
              enum: ['Workspace', 'Global'],
              default: 'Workspace',
            },
          },
          required: ['action'],
        },
      },
      {
        name: 'unimcp_apply_preset',
        description: 'Apply a curated configuration preset to optimize VSCode for specific engineering workflows (e.g. TypeScript strict dev, Zen minimal focus, High observability, AI pair programming).',
        inputSchema: {
          type: 'object',
          properties: {
            presetId: {
              type: 'string',
              description: `Preset ID to apply. Available options: ${CONFIG_PRESETS.map((p) => `"${p.id}" (${p.label})`).join(', ')}`,
              enum: CONFIG_PRESETS.map((p) => p.id),
            },
            target: {
              type: 'string',
              description: 'Configuration scope to apply to ("Workspace" or "Global"). Defaults to "Workspace".',
              enum: ['Workspace', 'Global'],
              default: 'Workspace',
            },
          },
          required: ['presetId'],
        },
      },
      {
        name: 'unimcp_execute_vscode_command',
        description: 'Execute any VSCode command via vscode.commands.executeCommand (e.g., "editor.action.formatDocument", "workbench.action.reloadWindow", "workbench.view.scm", etc.).',
        inputSchema: {
          type: 'object',
          properties: {
            command: {
              type: 'string',
              description: 'The internal VSCode command identifier to trigger.',
            },
            args: {
              type: 'string',
              description: 'Optional JSON-serialized array of arguments passed to the command.',
            },
          },
          required: ['command'],
        },
      },
      {
        name: 'unimcp_manage_vscode_files',
        description: 'Read or write files inside the .vscode directory (extensions.json, tasks.json, launch.json, settings.json).',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: 'Action: "read", "write", or "add_recommended_extension".',
              enum: ['read', 'write', 'add_recommended_extension'],
            },
            fileName: {
              type: 'string',
              description: 'File name relative to .vscode/ (e.g., "extensions.json", "tasks.json", "launch.json").',
            },
            content: {
              type: 'string',
              description: 'JSON-serialized object content to write. Required when action is "write".',
            },
            extensionIds: {
              type: 'string',
              description: 'JSON-serialized array of extension IDs (e.g. ["dbaeumer.vscode-eslint"]) for "add_recommended_extension".',
            },
          },
          required: ['action'],
        },
      },
      {
        name: 'unimcp_ptc_execute',
        description: 'Proxy programmatic code execution (PTC) to UniEngine Gateway (`ptc.execute`). Does not execute code locally in the VSCode extension host; requires UniEngine Server (`uni server start`). Supports bash, python, and node ("typescript" maps to "node"). For standalone external agents, use `@uni/uni-mcp`.',
        inputSchema: {
          type: 'object',
          properties: {
            language: {
              type: 'string',
              enum: ['bash', 'python', 'node', 'typescript'],
              description: 'Target execution language/runtime on UniEngine Gateway ("typescript" is normalized to "node").'
            },
            code: {
              type: 'string',
              description: 'Command or multi-line script block to execute via UniEngine Gateway.'
            },
            stateful: {
              type: 'boolean',
              description: 'Whether to attach to a persistent stateful session on UniEngine Gateway. Defaults to false.',
              default: false
            },
            batch: {
              type: 'boolean',
              description: 'Whether code is a multi-line batch scriptlet or single command. Defaults to true.',
              default: true
            },
            blocking: {
              type: 'boolean',
              description: 'Whether to wait for synchronous execution (UniEngine Gateway enforces blocking=true). Defaults to true.',
              default: true
            },
            sessionId: {
              type: 'string',
              description: 'Optional ID of the persistent session on UniEngine Gateway.'
            },
            timeoutMs: {
              type: 'number',
              description: 'Timeout in milliseconds (bounded by UniEngine Gateway PTC limits, default 10000ms, max 60000ms).'
            }
          },
          required: ['language', 'code']
        }
      },
      {
        name: 'unimcp_ptc_health',
        description: 'Query UniEngine Gateway PTC runtime health (`ptc.health`): node/python/bash runtime availability and versions, active session IDs, and timeout bounds.',
        inputSchema: {
          type: 'object',
          properties: {}
        }
      },
      {
        name: 'unimcp_scheduler',
        description: '[Legacy IDE-Local Companion] Schedule a local IDE temporal wakeup, watchdog, or list active companion jobs and scheduled tasks. Retained for backward compatibility; for full workspace capabilities, use standalone `@uni/uni-mcp`.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['schedule_once', 'cancel', 'list'],
              description: 'Scheduling action.'
            },
            delay: {
              type: 'string',
              description: 'Relative delay span (e.g. "30s", "2m", "1h"). Required for schedule_once.'
            },
            targetPointer: {
              type: 'string',
              description: 'Optional SessionPointer (e.g. unisess://job/...) to monitor.'
            },
            prompt: {
              type: 'string',
              description: 'Reminder prompt message to format into SystemReminder upon wakeup.'
            },
            taskId: {
              type: 'string',
              description: 'Task ID to cancel.'
            }
          },
          required: ['action']
        }
      },
      {
        name: 'unimcp_tool_library',
        description: '[Legacy IDE-Local Companion] Manage self-evolved local tool libraries in .unimap/tools/, run AST permission chain audits, and discover available modules. Retained for backward compatibility; for full workspace capabilities, use standalone `@uni/uni-mcp`.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'register', 'audit'],
              description: 'Action to perform on tool libraries.'
            },
            fileName: {
              type: 'string',
              description: 'File name relative to .unimap/tools/ (e.g. "crawler.py"). Required for register.'
            },
            code: {
              type: 'string',
              description: 'Source code content to register. Required for register.'
            }
          },
          required: ['action']
        }
      },
      {
        name: 'uniagents_dispatch',
        description: 'Proxy autonomous specialist task dispatch to UniEngine Gateway (`agents.dispatch`: coding, research, design, verification) and receive a trackable unisess pointer.',
        inputSchema: {
          type: 'object',
          properties: {
            worker: {
              type: 'string',
              enum: ['coding', 'research', 'design', 'verification'],
              description: 'Specialist worker to handle the task.'
            },
            objective: {
              type: 'string',
              description: 'High-level goal or production requirement.'
            },
            contextPointers: {
              type: 'string',
              description: 'Optional JSON array of UniPointer URIs (e.g. ["unimap://...", "literature://..."]).'
            },
            blocking: {
              type: 'boolean',
              description: 'Whether to wait for completion (true) or return running task handle immediately (false). Defaults to false.',
              default: false
            }
          },
          required: ['worker', 'objective']
        }
      },
      {
        name: 'uniagents_status',
        description: 'Query status and output pointers of a UniAgents task via UniEngine Gateway by ID or taskPointer (unisess://agent_task/...).',
        inputSchema: {
          type: 'object',
          properties: {
            taskPointer: {
              type: 'string',
              description: 'Task ID or full unisess pointer.'
            }
          },
          required: ['taskPointer']
        }
      },
    ];
  }

  public async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    const startedAt = Date.now();
    const result = await this.dispatchTool(name, args);
    const ok = !result.isError;
    const errorText = ok
      ? undefined
      : result.content
          .map((c) => c.text)
          .join(' ')
          .slice(0, 200);
    this.recordToolCall(name, Date.now() - startedAt, ok, errorText);
    return result;
  }

  public getToolCallStats(): ToolCallStats {
    const counts: Record<string, number> = {};
    for (const [tool, count] of this.callCounts.entries()) {
      counts[tool] = count;
    }
    const lastCalls: Record<string, ToolCallRecord> = {};
    for (const [tool, record] of this.lastCalls.entries()) {
      lastCalls[tool] = record;
    }
    return {
      totalCalls: this.recentCalls.length,
      counts,
      lastCalls,
      recent: [...this.recentCalls].reverse(),
    };
  }

  private recordToolCall(tool: string, durationMs: number, ok: boolean, error?: string): void {
    const record: ToolCallRecord = { tool, timestamp: Date.now(), durationMs, ok, error };
    this.callCounts.set(tool, (this.callCounts.get(tool) ?? 0) + 1);
    this.lastCalls.set(tool, record);
    this.recentCalls.push(record);
    if (this.recentCalls.length > MAX_RECENT_TOOL_CALLS) {
      this.recentCalls.shift();
    }
  }

  private async dispatchTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    try {
      switch (name) {
        case 'unimcp_get_companion_context': {
          const format = (args.format as string) || 'markdown';
          if (format === 'json') {
            const snapshot = await this.companion.getSnapshot();
            return {
              content: [{ type: 'text', text: JSON.stringify(snapshot, null, 2) }],
            };
          } else {
            const markdown = await this.companion.formatContextMarkdown();
            return {
              content: [{ type: 'text', text: markdown }],
            };
          }
        }

        case 'unimcp_diagnose_environment': {
          const format = (args.format as string) || 'markdown';
          const report = await this.diagnostics.runFullDiagnosis();
          if (format === 'json') {
            return {
              content: [{ type: 'text', text: JSON.stringify(report, null, 2) }],
            };
          } else {
            const markdown = this.diagnostics.formatReportMarkdown(report);
            return {
              content: [{ type: 'text', text: markdown }],
            };
          }
        }

        case 'unimcp_tune_settings': {
          const action = args.action as string;
          const targetStr = (args.target as string) || 'Workspace';
          const target = targetStr === 'Global' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;

          if (action === 'get') {
            const key = args.key as string;
            if (!key) {
              return { isError: true, content: [{ type: 'text', text: 'Missing required argument "key".' }] };
            }
            const val = this.configManager.getSetting(key);
            return {
              content: [{ type: 'text', text: JSON.stringify({ key, value: val }, null, 2) }],
            };
          }

          if (action === 'set') {
            const key = args.key as string;
            if (!key) {
              return { isError: true, content: [{ type: 'text', text: 'Missing required argument "key".' }] };
            }
            let rawVal = args.value;
            let parsedVal = rawVal;
            if (typeof rawVal === 'string') {
              try {
                parsedVal = JSON.parse(rawVal);
              } catch {
                parsedVal = rawVal;
              }
            }
            await this.configManager.updateSetting(key, parsedVal, target);
            return {
              content: [{ type: 'text', text: `Successfully updated setting "${key}" in ${targetStr} scope.` }],
            };
          }

          if (action === 'batch') {
            const rawItems = args.items;
            if (!rawItems) {
              return { isError: true, content: [{ type: 'text', text: 'Missing required argument "items".' }] };
            }
            const items = typeof rawItems === 'string' ? JSON.parse(rawItems) : rawItems;
            const res = await this.configManager.batchUpdateSettings(items, target);
            return {
              content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
            };
          }

          return { isError: true, content: [{ type: 'text', text: `Unknown action "${action}".` }] };
        }

        case 'unimcp_apply_preset': {
          const presetId = args.presetId as string;
          const targetStr = (args.target as string) || 'Workspace';
          const target = targetStr === 'Global' ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;
          const result = await this.configManager.applyPreset(presetId, target);
          return {
            content: [
              {
                type: 'text',
                text: `Successfully applied preset "${result.preset.label}" (${result.updatedKeys.length} settings updated).`,
              },
            ],
          };
        }

        case 'unimcp_execute_vscode_command': {
          const command = args.command as string;
          if (!command) {
            return { isError: true, content: [{ type: 'text', text: 'Missing required argument "command".' }] };
          }
          let cmdArgs: unknown[] = [];
          if (args.args) {
            cmdArgs = typeof args.args === 'string' ? JSON.parse(args.args) : args.args;
          }
          const commandResult = await vscode.commands.executeCommand(command, ...cmdArgs);
          return {
            content: [
              {
                type: 'text',
                text: `Executed command "${command}". Result: ${JSON.stringify(commandResult) ?? 'null'}`,
              },
            ],
          };
        }

        case 'unimcp_manage_vscode_files': {
          const action = args.action as string;
          const fileName = (args.fileName as string) || '';

          if (action === 'read') {
            if (!fileName) {
              return { isError: true, content: [{ type: 'text', text: 'Missing required argument "fileName".' }] };
            }
            const res = await this.configManager.readVsCodeJsonFile(fileName);
            return {
              content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
            };
          }

          if (action === 'write') {
            if (!fileName || !args.content) {
              return { isError: true, content: [{ type: 'text', text: 'Missing required arguments "fileName" or "content".' }] };
            }
            const content = typeof args.content === 'string' ? JSON.parse(args.content) : args.content;
            await this.configManager.writeVsCodeJsonFile(fileName, content as Record<string, unknown>);
            return {
              content: [{ type: 'text', text: `Successfully wrote .vscode/${fileName}.` }],
            };
          }

          if (action === 'add_recommended_extension') {
            const rawExts = args.extensionIds;
            if (!rawExts) {
              return { isError: true, content: [{ type: 'text', text: 'Missing required argument "extensionIds".' }] };
            }
            const ids: string[] = typeof rawExts === 'string' ? JSON.parse(rawExts) : rawExts;
            const added = await this.configManager.addRecommendedExtensions(ids);
            return {
              content: [{ type: 'text', text: `Added recommended extensions: ${JSON.stringify(added)}` }],
            };
          }

          return { isError: true, content: [{ type: 'text', text: `Unknown action "${action}".` }] };
        }

        case 'unimcp_ptc_execute': {
          const language = (args.language as PtcRequestLanguage) || 'bash';
          const code = typeof args.code === 'string' ? args.code : '';
          const stateful = Boolean(args.stateful);
          const batch = args.batch !== undefined ? Boolean(args.batch) : true;
          const blocking = args.blocking !== undefined ? Boolean(args.blocking) : true;
          const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined;
          const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined;

          const res = await dispatchPtcExecute(
            {
              language,
              code,
              stateful,
              batch,
              blocking,
              sessionId,
              timeoutMs,
            },
            this.ptcGatewayClient
          );

          return {
            isError: !res.ok,
            content: [{
              type: 'text',
              text: JSON.stringify(res, null, 2)
            }]
          };
        }

        case 'unimcp_ptc_health': {
          const res = await queryPtcHealth(this.ptcGatewayClient);
          return {
            isError: !res.ok,
            content: [{
              type: 'text',
              text: JSON.stringify(res, null, 2)
            }]
          };
        }

        case 'unimcp_scheduler': {
          const action = (args.action as string) || 'list';

          if (action === 'schedule_once') {
            const delay = (args.delay as string) || '30s';
            const prompt = (args.prompt as string) || 'Check status';
            const targetPointer = args.targetPointer as string | undefined;
            const task = this.scheduler.scheduleOnce(delay, prompt, targetPointer);
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({ ok: true, task }, null, 2)
              }]
            };
          }

          if (action === 'cancel') {
            const taskId = args.taskId as string;
            const ok = this.scheduler.cancel(taskId);
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({ ok, cancelledTaskId: taskId })
              }]
            };
          }

          // list action
          const tasks = this.scheduler.listTasks();
          const jobs = this.matrixRunner.listJobs();
          const activeSessions = this.matrixRunner.getSessionPool().listSessions().map(s => `unisess://repl/${s.id}`);
          const libs = this.toolLibraryManager.listLibraries().map(l => ({
            name: l.name,
            tier: l.tier,
            signatures: l.signatures
          }));

          const reminderText = SystemReminder.formatReminder({
            activeSessionPointers: activeSessions,
            backgroundJobs: jobs,
            availableLibraries: libs
          });

          return {
            content: [{
              type: 'text',
              text: reminderText
            }]
          };
        }

        case 'unimcp_tool_library': {
          const action = (args.action as string) || 'list';

          if (action === 'register') {
            const fileName = args.fileName as string;
            const code = args.code as string;
            if (!fileName || !code) {
              return { isError: true, content: [{ type: 'text', text: 'Missing required arguments "fileName" or "code".' }] };
            }
            const meta = this.toolLibraryManager.registerToolFile(fileName, code);
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({ ok: true, registered: meta }, null, 2)
              }]
            };
          }

          if (action === 'audit') {
            const code = (args.code as string) || '';
            const { ChainAuditor } = require('../evolution/chainAuditor');
            const audit = ChainAuditor.auditCode(code);
            return {
              content: [{
                type: 'text',
                text: JSON.stringify(audit, null, 2)
              }]
            };
          }

          // list action
          const libs = this.toolLibraryManager.scanLibraries();
          return {
            content: [{
              type: 'text',
              text: JSON.stringify(libs, null, 2)
            }]
          };
        }

        case 'uniagents_dispatch': {
          const worker = (args.worker as WorkerType) || 'coding';
          const objective = (args.objective as string) || '';
          const blocking = Boolean(args.blocking);
          let contextPointers: string[] | undefined;
          if (args.contextPointers) {
            contextPointers = typeof args.contextPointers === 'string'
              ? JSON.parse(args.contextPointers)
              : (args.contextPointers as string[]);
          }

          const task = await this.agentCoordinator.dispatch({
            worker,
            objective,
            contextPointers,
            blocking
          });

          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: task.status !== 'FAILED',
                taskPointer: task.pointer,
                status: task.status,
                worker: task.request.worker,
                summary: task.summary,
                outputPointers: task.outputPointers,
                error: task.error
              }, null, 2)
            }]
          };
        }

        case 'uniagents_status': {
          const taskPointer = (args.taskPointer as string) || '';
          const task = this.agentCoordinator.getTaskStatus(taskPointer);
          if (!task) {
            return {
              isError: true,
              content: [{ type: 'text', text: `Task ${taskPointer} not found.` }]
            };
          }

          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                taskId: task.id,
                taskPointer: task.pointer,
                worker: task.request.worker,
                status: task.status,
                summary: task.summary,
                outputPointers: task.outputPointers,
                createdAt: task.createdAt,
                startedAt: task.startedAt,
                endedAt: task.endedAt,
                error: task.error
              }, null, 2)
            }]
          };
        }

        default:
          return {
            isError: true,
            content: [{ type: 'text', text: `Tool "${name}" not found.` }],
          };
      }
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Error executing tool "${name}": ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      };
    }
  }
}
