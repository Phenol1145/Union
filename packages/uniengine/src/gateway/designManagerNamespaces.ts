/**
 * UniEngine Gateway - UniDesign (`design.*`) & UniManager (`manager.*`) RPC namespace mounts
 *
 * Strictly zero colored Unicode emojis.
 */
import type { SessionMetaEngine } from '../agents/index.js';
import { mountAgentRegistry } from '../manager/agentRegistry.js';
import type { AgentDispatchService } from './index.js';
import type {
  DesignBakeInput,
  DesignBakeTarget,
  DesignLayoutMode,
  DesignShapeNode,
  DesignSubengine,
  DesignSyncMode,
  DesignTokenCompileFormat,
  ImportSvgBoardInput,
  InstantiateComponentInput,
  PenpotBridgeConfig,
  PenpotPullInput,
  PenpotPushInput,
  UpsertDesignBoardInput,
  UpsertDesignComponentInput,
  UpsertDesignFileInput,
  UpsertDesignPageInput,
  UpsertTokenSetInput,
  W3CTokenTree,
} from '../design/index.js';
import { WebKernelError } from '../kernels/index.js';
import type {
  AddLinkInput,
  BulkUpdateIssuesInput,
  CreateCommentInput,
  CreateCycleInput,
  CreateIssueInput,
  CreateMilestoneInput,
  CreateModuleInput,
  CreateProjectInput,
  ListIssuesFilter,
  ManagerAgentDispatchFn,
  ManagerBakeInput,
  ManagerBakeKind,
  ManagerCycleStatus,
  ManagerIssueType,
  ManagerMilestoneStatus,
  ManagerModuleStatus,
  ManagerPlaneSyncConfig,
  ManagerPlaneSyncInput,
  ManagerPriority,
  ManagerStateGroup,
  ManagerSubengine,
  ManagerSyncMode,
  ManagerWebhookInput,
  ManagerWorkflowState,
  RemoveLinkInput,
  UpdateCycleInput,
  UpdateIssueInput,
  UpdateMilestoneInput,
  UpdateModuleInput,
  UpdateProjectInput,
} from '../manager/index.js';
import { GatewayError, type UniGateway } from './index.js';
import { WorkflowConflict } from '../manager/workflow.js';

function reqStr(p: Record<string, unknown>, key: string, ...aliases: string[]): string {
  for (const k of [key, ...aliases]) {
    const v = p[k];
    if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  }
  throw GatewayError.invalidParams(`Parameter \`${key}\` must be a non-empty string`);
}

function optStr(p: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = p[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') {
      throw GatewayError.invalidParams(`Parameter \`${k}\` must be a string`);
    }
    if (v.length > 0) return v;
  }
  return undefined;
}

function optNullableStr(p: Record<string, unknown>, key: string): string | null | undefined {
  const v = p[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'string') {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a string or null`);
  }
  return v;
}

function optNum(p: Record<string, unknown>, key: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a finite number`);
  }
  return v;
}

function optNullableNum(p: Record<string, unknown>, key: string): number | null | undefined {
  const v = p[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a finite number or null`);
  }
  return v;
}

function optBool(p: Record<string, unknown>, key: string): boolean | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a boolean`);
  }
  return v;
}

function optObj<T extends Record<string, unknown> = Record<string, unknown>>(
  p: Record<string, unknown>,
  key: string
): T | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be an object`);
  }
  return v as T;
}

function optStrArr(p: Record<string, unknown>, key: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
    throw GatewayError.invalidParams(`Parameter \`${key}\` must be a string array`);
  }
  return v as string[];
}

function mapDesignError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;
  if (err instanceof WebKernelError) {
    if (err.code === 'POLICY_BLOCKED') return new GatewayError('FORBIDDEN', err.message);
    if (err.code === 'INVALID_URL') return GatewayError.invalidParams(err.message);
    if (err.code === 'TIMEOUT') return new GatewayError('TIMEOUT', err.message);
    if (err.code === 'HTTP_ERROR' && err.status === 404) return GatewayError.notFound(err.message);
    return GatewayError.internal(err.message);
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found|不存在|ENOENT/i.test(msg)) return GatewayError.notFound(msg);
  if (/already exists|已存在|环路|cycle|conflict/i.test(msg)) return GatewayError.conflict(msg);
  if (/必须|无效|安全错误|越界|不能为空|不允许|不支持|required|invalid|must be/i.test(msg)) {
    return GatewayError.invalidParams(msg);
  }
  return GatewayError.internal(msg);
}

function mapManagerError(err: unknown): GatewayError {
  if (err instanceof WorkflowConflict) return GatewayError.conflict(err.reason);
  if (err instanceof GatewayError) return err;
  if (err instanceof WebKernelError) {
    if (err.code === 'POLICY_BLOCKED') return new GatewayError('FORBIDDEN', err.message);
    if (err.code === 'INVALID_URL') return GatewayError.invalidParams(err.message);
    if (err.code === 'TIMEOUT') return new GatewayError('TIMEOUT', err.message);
    if (err.code === 'HTTP_ERROR' && err.status === 404) return GatewayError.notFound(err.message);
    return GatewayError.internal(err.message);
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found|不存在|ENOENT/i.test(msg)) return GatewayError.notFound(msg);
  if (/already exists|已存在|cycle|环路|conflict/i.test(msg)) return GatewayError.conflict(msg);
  if (
    /Invalid|Security error|required|must be|cannot|不能为空|必须|无效|不支持/i.test(msg)
  ) {
    return GatewayError.invalidParams(msg);
  }
  return GatewayError.internal(msg);
}

/**
 * Builds the default `dispatchToAgent` callback for ManagerSubengine,
 * routing issue dispatches into SessionMetaEngine (Actor supervision tree)
 * and falling back to AgentDispatchService when needed.
 */
export function createManagerAgentDispatch(deps: {
  getSessionMeta: () => SessionMetaEngine | undefined;
  getAgents: () => AgentDispatchService | undefined;
}): ManagerAgentDispatchFn {
  return async (context, opts) => {
    const agentRef = opts?.agentRef?.trim() || 'agent:default';
    const promptParts = [
      `[${context.issue.identifier}] ${context.issue.title}`,
      context.issue.descriptionMd ? `Description:\n${context.issue.descriptionMd}` : '',
      opts?.instructions ? `Instructions:\n${opts.instructions}` : '',
      context.linkedMaterials.length > 0
        ? `Linked Materials: ${context.linkedMaterials.map((m) => `${m.label} (${m.id})`).join(', ')}`
        : '',
      context.linkedSpecs.length > 0
        ? `Linked Specs: ${context.linkedSpecs.map((s) => `${s.label} (${s.id})`).join(', ')}`
        : '',
      context.blockingIssues.length > 0
        ? `Blocking Issues: ${context.blockingIssues.map((b) => `${b.label} (${b.id})`).join(', ')}`
        : '',
    ].filter(Boolean);
    const prompt = promptParts.join('\n\n');

    const sessionMeta = deps.getSessionMeta();
    if (sessionMeta) {
      const spawned = sessionMeta.spawnSlot({
        name: `${context.issue.identifier}: ${context.issue.title}`.slice(0, 64),
      });
      const delivered = await sessionMeta.deliver(spawned.slot.slotId, {
        content: prompt,
        urgency: 'turn',
        sender: agentRef,
        stepDelayMs: 0,
        awaitRun: true,
      });
      const lastAssistant = [...delivered.activeEpoch.messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      return {
        accepted: true,
        sessionSlotId: spawned.slot.slotId,
        outcome: 'started',
        summary: lastAssistant?.content ?? `Dispatched to SessionSlot ${spawned.slot.slotId}`,
      };
    }

    const agents = deps.getAgents();
    if (agents) {
      const cleanType = agentRef.replace(/^agent:/, '');
      const available = agents.listTypes().types;
      const typeName =
        available.find((t) => t.typeName === cleanType)?.typeName ?? available[0]?.typeName;
      if (typeName) {
        const res = await agents.dispatch({
          typeName,
          objective: `[${context.issue.identifier}] ${context.issue.title}`,
          prompt,
        });
        return {
          accepted: true,
          sessionSlotId: res.agentId,
          outcome: 'started',
          summary: `Dispatched to agent ${res.displayName} (${res.agentId})`,
        };
      }
    }

    return {
      accepted: false,
      outcome: 'failed',
      error: 'Neither SessionMetaEngine nor AgentDispatchService is available',
    };
  };
}

export function mountDesignNamespace(gateway: UniGateway): void {
  const requireDesign = (): DesignSubengine => {
    if (!gateway.services.design) {
      throw GatewayError.internal('DesignSubengine is not mounted');
    }
    return gateway.services.design;
  };

  const emitDesignUpdated = (
    action: string,
    extra: {
      entityKind?: string;
      entityId?: string;
      fileId?: string;
      pointerId?: string;
    } = {}
  ): void => {
    gateway.emitGatewayEvent({
      type: 'design.updated',
      action,
      ...extra,
      ts: Date.now(),
    });
  };

  gateway.registerNamespace('design', {
    health: async () => {
      try {
        return requireDesign().health();
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    info: async () => {
      try {
        return requireDesign().info();
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    fileCreate: async (p) => {
      const input: UpsertDesignFileInput = {
        id: optStr(p, 'id'),
        name: reqStr(p, 'name'),
        schemaVersion: optStr(p, 'schemaVersion'),
        syncMode: optStr(p, 'syncMode') as DesignSyncMode | undefined,
        penpotFileId: optStr(p, 'penpotFileId'),
        penpotTeamId: optStr(p, 'penpotTeamId'),
        lastSyncedRev: optStr(p, 'lastSyncedRev'),
        defaultTokenSetId: optStr(p, 'defaultTokenSetId'),
        vaultRelPath: optStr(p, 'vaultRelPath'),
        derivedFromPtrId: optStr(p, 'derivedFromPtrId'),
      };
      try {
        const record = requireDesign().createFile(input);
        emitDesignUpdated('file.upserted', {
          entityKind: 'file',
          entityId: record.id,
          fileId: record.id,
          pointerId: record.pointerId,
        });
        return record;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    fileGet: async (p) => {
      const idOrPtrOrAlias = reqStr(p, 'idOrPtrOrAlias', 'id', 'fileId');
      try {
        return requireDesign().getFile(idOrPtrOrAlias);
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    fileList: async () => {
      try {
        return requireDesign().listFiles();
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    fileDelete: async (p) => {
      const idOrPtr = reqStr(p, 'idOrPtr', 'id', 'fileId');
      try {
        const res = requireDesign().deleteFile(idOrPtr);
        if (res.deleted) {
          emitDesignUpdated('file.deleted', {
            entityKind: 'file',
            entityId: res.id,
            fileId: res.id,
          });
        }
        return res;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    pageUpsert: async (p) => {
      const input: UpsertDesignPageInput = {
        id: optStr(p, 'id'),
        fileId: reqStr(p, 'fileId'),
        name: reqStr(p, 'name'),
        index: optNum(p, 'index'),
        background: optStr(p, 'background'),
        penpotPageId: optStr(p, 'penpotPageId'),
      };
      try {
        const page = requireDesign().upsertPage(input);
        emitDesignUpdated('page.upserted', {
          entityKind: 'page',
          entityId: page.id,
          fileId: page.fileId,
          pointerId: page.pointerId,
        });
        return page;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    pageList: async (p) => {
      const fileId = reqStr(p, 'fileId');
      try {
        return requireDesign().listPages(fileId);
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    boardUpsert: async (p) => {
      const width = optNum(p, 'width');
      const height = optNum(p, 'height');
      if (width === undefined || height === undefined) {
        throw GatewayError.invalidParams('Parameters `width` and `height` are required numbers');
      }
      const input: UpsertDesignBoardInput = {
        id: optStr(p, 'id'),
        fileId: reqStr(p, 'fileId'),
        pageId: reqStr(p, 'pageId'),
        name: reqStr(p, 'name'),
        width,
        height,
        x: optNum(p, 'x'),
        y: optNum(p, 'y'),
        background: optStr(p, 'background'),
        layoutMode: optStr(p, 'layoutMode') as DesignLayoutMode | undefined,
        cssLayoutProps: optObj<Record<string, string | number>>(p, 'cssLayoutProps'),
        nodes: Array.isArray(p.nodes) ? (p.nodes as DesignShapeNode[]) : undefined,
        tokenSetId: optStr(p, 'tokenSetId'),
        materialPtrIds: optStrArr(p, 'materialPtrIds'),
        exportPresets: Array.isArray(p.exportPresets)
          ? (p.exportPresets as UpsertDesignBoardInput['exportPresets'])
          : undefined,
        penpotBoardId: optStr(p, 'penpotBoardId'),
        derivedFromPtrId: optStr(p, 'derivedFromPtrId'),
      };
      try {
        const board = requireDesign().upsertBoard(input);
        emitDesignUpdated('board.upserted', {
          entityKind: 'board',
          entityId: board.id,
          fileId: board.fileId,
          pointerId: board.pointerId,
        });
        return board;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    boardGet: async (p) => {
      const idOrPtrOrAlias = reqStr(p, 'idOrPtrOrAlias', 'id', 'boardId');
      try {
        return requireDesign().getBoard(idOrPtrOrAlias);
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    boardList: async (p) => {
      try {
        return requireDesign().listBoards({
          fileId: optStr(p, 'fileId'),
          pageId: optStr(p, 'pageId'),
        });
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    boardDelete: async (p) => {
      const idOrPtr = reqStr(p, 'idOrPtr', 'id', 'boardId');
      try {
        const res = requireDesign().deleteBoard(idOrPtr);
        if (res.deleted) {
          emitDesignUpdated('board.deleted', {
            entityKind: 'board',
            entityId: res.id,
          });
        }
        return res;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    boardRenderSvg: async (p) => {
      const boardIdOrPtr = reqStr(p, 'boardIdOrPtr', 'boardId', 'id');
      const tokenSetId = optStr(p, 'tokenSetId');
      try {
        return requireDesign().renderBoardSvg(boardIdOrPtr, { tokenSetId });
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    boardImportSvg: async (p) => {
      const input: ImportSvgBoardInput = {
        fileId: reqStr(p, 'fileId'),
        pageId: optStr(p, 'pageId'),
        boardId: optStr(p, 'boardId'),
        name: reqStr(p, 'name'),
        svgText: reqStr(p, 'svgText'),
        tokenSetId: optStr(p, 'tokenSetId'),
        layoutMode: optStr(p, 'layoutMode') as DesignLayoutMode | undefined,
        cssLayoutProps: optObj<Record<string, string | number>>(p, 'cssLayoutProps'),
      };
      try {
        const board = requireDesign().importSvgBoard(input);
        emitDesignUpdated('board.imported_svg', {
          entityKind: 'board',
          entityId: board.id,
          fileId: board.fileId,
          pointerId: board.pointerId,
        });
        return board;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    componentUpsert: async (p) => {
      const input: UpsertDesignComponentInput = {
        id: optStr(p, 'id'),
        fileId: reqStr(p, 'fileId'),
        name: reqStr(p, 'name'),
        variantGroup: optStr(p, 'variantGroup'),
        variants: Array.isArray(p.variants)
          ? (p.variants as UpsertDesignComponentInput['variants'])
          : undefined,
        propsSchema: optObj<UpsertDesignComponentInput['propsSchema'] & Record<string, unknown>>(
          p,
          'propsSchema'
        ) as UpsertDesignComponentInput['propsSchema'],
        nodes: Array.isArray(p.nodes) ? (p.nodes as DesignShapeNode[]) : undefined,
        cssRules: optObj<Record<string, string | number>>(p, 'cssRules'),
        penpotComponentId: optStr(p, 'penpotComponentId'),
      };
      try {
        const cmp = requireDesign().upsertComponent(input);
        emitDesignUpdated('component.upserted', {
          entityKind: 'component',
          entityId: cmp.id,
          fileId: cmp.fileId,
          pointerId: cmp.pointerId,
        });
        return cmp;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    componentList: async (p) => {
      try {
        return requireDesign().listComponents(optStr(p, 'fileId'));
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    componentInstantiate: async (p) => {
      const input: InstantiateComponentInput = {
        boardId: reqStr(p, 'boardId'),
        componentId: reqStr(p, 'componentId'),
        instanceId: optStr(p, 'instanceId'),
        name: optStr(p, 'name'),
        x: optNum(p, 'x'),
        y: optNum(p, 'y'),
        width: optNum(p, 'width'),
        height: optNum(p, 'height'),
        overrides: optObj(p, 'overrides'),
      };
      try {
        const res = requireDesign().instantiateComponent(input);
        emitDesignUpdated('component.instantiated', {
          entityKind: 'board',
          entityId: res.board.id,
          fileId: res.board.fileId,
          pointerId: res.board.pointerId,
        });
        return res;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    tokensList: async (p) => {
      try {
        return requireDesign().listTokenSets(optStr(p, 'fileId'));
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    tokensGet: async (p) => {
      const key = optStr(p, 'idOrSlugOrPtr', 'tokenSetId', 'id', 'slug');
      const fileId = optStr(p, 'fileId');
      try {
        const design = requireDesign();
        if (key) {
          return design.getTokenSet(key, fileId);
        }
        if (fileId) {
          const file = design.getFile(fileId);
          if (file?.defaultTokenSetId) {
            const def = design.getTokenSet(file.defaultTokenSetId, file.id);
            if (def) return def;
          }
          const sets = design.listTokenSets(fileId);
          return sets[0] ?? null;
        }
        const sets = design.listTokenSets();
        return sets[0] ?? null;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    tokensSet: async (p) => {
      const tokens = optObj<W3CTokenTree>(p, 'tokens');
      if (!tokens) {
        throw GatewayError.invalidParams('Parameter `tokens` must be a W3C token tree object');
      }
      const input: UpsertTokenSetInput = {
        id: optStr(p, 'id'),
        fileId: reqStr(p, 'fileId'),
        slug: optStr(p, 'slug'),
        name: reqStr(p, 'name'),
        tokens,
        parentSetId: optStr(p, 'parentSetId'),
        themeGroup: optStr(p, 'themeGroup'),
        derivedFromPtrId: optStr(p, 'derivedFromPtrId'),
      };
      try {
        const record = requireDesign().upsertTokenSet(input);
        emitDesignUpdated('tokens.upserted', {
          entityKind: 'token_set',
          entityId: record.id,
          fileId: record.fileId,
          pointerId: record.pointerId,
        });
        return record;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    tokensResolve: async (p) => {
      const tokenSetIdOrSlug = reqStr(p, 'tokenSetIdOrSlug', 'tokenSetId', 'id', 'slug');
      const fileId = optStr(p, 'fileId');
      const strict = optBool(p, 'strict');
      const contrastChecks = Array.isArray(p.contrastChecks)
        ? (p.contrastChecks as Array<[string, string]>)
        : undefined;
      try {
        return requireDesign().tokens.resolve(tokenSetIdOrSlug, {
          fileId,
          strict,
          contrastChecks,
        });
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    tokensProject: async (p) => {
      const tokenSetIdOrSlug = reqStr(p, 'tokenSetIdOrSlug', 'tokenSetId', 'id', 'slug');
      const format = reqStr(p, 'format') as DesignTokenCompileFormat;
      if (!['w3c', 'css', 'tailwind', 'ts'].includes(format)) {
        throw GatewayError.invalidParams(`Unsupported token format: ${format}`);
      }
      const fileId = optStr(p, 'fileId');
      const strict = optBool(p, 'strict');
      try {
        return requireDesign().tokens.project(tokenSetIdOrSlug, format, { fileId, strict });
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    tokensContrast: async (p) => {
      const fgHex = reqStr(p, 'fgHex');
      const bgHex = reqStr(p, 'bgHex');
      try {
        return requireDesign().tokens.contrast(fgHex, bgHex);
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    whereUsed: async (p) => {
      const ptrOrId = reqStr(p, 'ptrOrId', 'idOrAlias', 'id');
      try {
        return requireDesign().whereUsed(ptrOrId);
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    penpotConfigure: async (p) => {
      const cfg: PenpotBridgeConfig = {
        baseUrl: optStr(p, 'baseUrl'),
        mcpUrl: optStr(p, 'mcpUrl'),
        pluginWsUrl: optStr(p, 'pluginWsUrl'),
        teamId: optStr(p, 'teamId'),
        timeoutMs: optNum(p, 'timeoutMs'),
      };
      try {
        const res = requireDesign().penpot.configure(cfg);
        emitDesignUpdated('penpot.configured', { entityKind: 'penpot' });
        return res;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    penpotStatus: async () => {
      try {
        return await requireDesign().penpot.status();
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    penpotPull: async (p) => {
      const input: PenpotPullInput = {
        penpotFileId: reqStr(p, 'penpotFileId'),
        fileId: optStr(p, 'fileId'),
        name: optStr(p, 'name'),
      };
      try {
        const res = await requireDesign().penpot.pull(input);
        if (res.ok) {
          emitDesignUpdated('penpot.pulled', {
            entityKind: 'file',
            entityId: res.file?.id,
            fileId: res.file?.id,
          });
        }
        return res;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    penpotPush: async (p) => {
      const input: PenpotPushInput = {
        fileId: reqStr(p, 'fileId'),
        penpotFileId: optStr(p, 'penpotFileId'),
        comment: optStr(p, 'comment'),
      };
      try {
        const res = await requireDesign().penpot.push(input);
        if (res.ok) {
          emitDesignUpdated('penpot.pushed', {
            entityKind: 'file',
            entityId: res.fileId,
            fileId: res.fileId,
          });
        }
        return res;
      } catch (e) {
        throw mapDesignError(e);
      }
    },

    bake: async (p) => {
      const input: DesignBakeInput = {
        fileId: reqStr(p, 'fileId'),
        boardIds: optStrArr(p, 'boardIds'),
        tokenSetId: optStr(p, 'tokenSetId'),
        outDirRelPath: optStr(p, 'outDirRelPath'),
        targets: optStrArr(p, 'targets') as DesignBakeTarget[] | undefined,
        title: optStr(p, 'title'),
        stripAnchors: optBool(p, 'stripAnchors'),
      };
      try {
        const res = requireDesign().bake(input);
        emitDesignUpdated('baked', {
          entityKind: 'file',
          entityId: res.fileId,
          fileId: res.fileId,
        });
        return res;
      } catch (e) {
        throw mapDesignError(e);
      }
    },
  });
}

export function mountManagerNamespace(gateway: UniGateway): void {
  mountAgentRegistry(gateway);
  const requireManager = (): ManagerSubengine => {
    if (!gateway.services.manager) {
      throw GatewayError.internal('ManagerSubengine is not mounted');
    }
    return gateway.services.manager;
  };

  const emitManagerUpdated = (
    action: string,
    extra: {
      entityKind?: string;
      entityId?: string;
      projectKey?: string;
      identifier?: string;
    } = {}
  ): void => {
    gateway.emitGatewayEvent({
      type: 'manager.updated',
      action,
      ...extra,
      ts: Date.now(),
    });
  };

  gateway.registerNamespace('manager', {
    health: async (p) => {
      try {
        return await requireManager().health({ checkRemote: optBool(p, 'checkRemote') });
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    info: async () => {
      try {
        return requireManager().info();
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    projectCreate: async (p) => {
      const input: CreateProjectInput = {
        key: reqStr(p, 'key'),
        name: reqStr(p, 'name'),
        description: optStr(p, 'description'),
        workflowStates: Array.isArray(p.workflowStates)
          ? (p.workflowStates as ManagerWorkflowState[])
          : undefined,
        labels: optStrArr(p, 'labels'),
        planeWorkspaceSlug: optNullableStr(p, 'planeWorkspaceSlug'),
        planeProjectId: optNullableStr(p, 'planeProjectId'),
        syncMode: optStr(p, 'syncMode') as ManagerSyncMode | undefined,
      };
      try {
        const proj = requireManager().createProject(input);
        emitManagerUpdated('project.created', {
          entityKind: 'project',
          entityId: proj.id,
          projectKey: proj.key,
        });
        return proj;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    projectGet: async (p) => {
      const idOrKeyOrAlias = reqStr(p, 'idOrKeyOrAlias', 'idOrKey', 'key', 'id');
      try {
        return requireManager().getProject(idOrKeyOrAlias);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    projectList: async () => {
      try {
        return requireManager().listProjects();
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    projectUpdate: async (p) => {
      const input: UpdateProjectInput = {
        idOrKey: reqStr(p, 'idOrKey', 'id', 'key'),
        name: optStr(p, 'name'),
        description: optStr(p, 'description'),
        workflowStates: Array.isArray(p.workflowStates)
          ? (p.workflowStates as ManagerWorkflowState[])
          : undefined,
        labels: optStrArr(p, 'labels'),
        planeWorkspaceSlug: optNullableStr(p, 'planeWorkspaceSlug'),
        planeProjectId: optNullableStr(p, 'planeProjectId'),
        syncMode: optStr(p, 'syncMode') as ManagerSyncMode | undefined,
      };
      try {
        const proj = requireManager().updateProject(input);
        emitManagerUpdated('project.updated', {
          entityKind: 'project',
          entityId: proj.id,
          projectKey: proj.key,
        });
        return proj;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    workflowTarget: async (p) => {
      try { return requireManager().workflow.target(p); }
      catch (e) { throw mapManagerError(e); }
    },

    workflowStatus: async (p) => {
      try { return requireManager().workflow.status(p); }
      catch (e) { throw mapManagerError(e); }
    },

    workflowIssueCreate: async (p) => {
      try {
        const manager = requireManager();
        const result = manager.workflow.create(p);
        // Only notify listeners after the task and receipt have both committed.
        if (!result.replayed) {
          manager.profileService.safeSyncProjectProfile(result.projectId);
          emitManagerUpdated('issue.created', {
            entityKind: 'issue', entityId: result.issueId,
            projectKey: result.projectKey, identifier: result.identifier,
          });
        }
        return result;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    issueCreate: async (p) => {
      // Never silently discard a workflow guard on the ordinary CRUD route.
      if (['operationId', 'flowId', 'targetVersion', 'inputVersion'].some(key => Object.hasOwn(p, key))) {
        throw GatewayError.invalidParams('Use manager.workflowIssueCreate for workflow writes');
      }
      const input: CreateIssueInput = {
        projectIdOrKey: reqStr(p, 'projectIdOrKey', 'projectKey', 'projectId'),
        title: reqStr(p, 'title'),
        descriptionMd: optStr(p, 'descriptionMd'),
        stateGroup: optStr(p, 'stateGroup') as ManagerStateGroup | undefined,
        stateName: optStr(p, 'stateName'),
        priority: optStr(p, 'priority') as ManagerPriority | undefined,
        issueType: optStr(p, 'issueType') as ManagerIssueType | undefined,
        labels: optStrArr(p, 'labels'),
        assigneeRefs: optStrArr(p, 'assigneeRefs'),
        estimatePoints: optNullableNum(p, 'estimatePoints'),
        startDate: optNullableStr(p, 'startDate'),
        dueDate: optNullableStr(p, 'dueDate'),
        parentIssueId: optNullableStr(p, 'parentIssueId'),
        cycleId: optNullableStr(p, 'cycleId'),
        moduleId: optNullableStr(p, 'moduleId'),
        milestoneId: optNullableStr(p, 'milestoneId'),
        sortOrder: optNum(p, 'sortOrder'),
        planeIssueId: optNullableStr(p, 'planeIssueId'),
        completedAt: optNullableNum(p, 'completedAt'),
      };
      // optStr would discard null and empty guards. Never downgrade an explicit guard.
      if (Object.hasOwn(p, 'expectedProjectKey')) {
        if (typeof p.expectedProjectKey !== 'string' || p.projectIdOrKey !== input.projectIdOrKey) {
          throw GatewayError.invalidParams('Guarded issue creation requires projectIdOrKey and expectedProjectKey');
        }
        input.expectedProjectKey = p.expectedProjectKey;
      }
      try {
        const issue = requireManager().createIssue(input);
        emitManagerUpdated('issue.created', {
          entityKind: 'issue',
          entityId: issue.id,
          projectKey: issue.projectKey,
          identifier: issue.identifier,
        });
        return issue;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    issueGet: async (p) => {
      const idOrIdentifier = reqStr(p, 'idOrIdentifierOrAlias', 'idOrIdentifier', 'identifier', 'id');
      try {
        return requireManager().getIssue(idOrIdentifier);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    issueList: async (p) => {
      const filter: ListIssuesFilter = {
        projectId: optStr(p, 'projectId'),
        projectKey: optStr(p, 'projectKey'),
        stateGroup: optStr(p, 'stateGroup') as ManagerStateGroup | undefined,
        stateName: optStr(p, 'stateName'),
        priority: optStr(p, 'priority') as ManagerPriority | undefined,
        issueType: optStr(p, 'issueType') as ManagerIssueType | undefined,
        assigneeRef: optStr(p, 'assigneeRef'),
        cycleId: optStr(p, 'cycleId'),
        moduleId: optStr(p, 'moduleId'),
        milestoneId: optStr(p, 'milestoneId'),
        parentIssueId: optNullableStr(p, 'parentIssueId'),
        label: optStr(p, 'label'),
        search: optStr(p, 'search'),
        limit: optNum(p, 'limit'),
        offset: optNum(p, 'offset'),
      };
      try {
        return requireManager().listIssues(filter);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    issueUpdate: async (p) => {
      const input: UpdateIssueInput = {
        idOrIdentifier: reqStr(p, 'idOrIdentifier', 'identifier', 'id'),
        title: optStr(p, 'title'),
        descriptionMd: optStr(p, 'descriptionMd'),
        stateGroup: optStr(p, 'stateGroup') as ManagerStateGroup | undefined,
        stateName: optStr(p, 'stateName'),
        priority: optStr(p, 'priority') as ManagerPriority | undefined,
        issueType: optStr(p, 'issueType') as ManagerIssueType | undefined,
        labels: optStrArr(p, 'labels'),
        assigneeRefs: optStrArr(p, 'assigneeRefs'),
        estimatePoints: optNullableNum(p, 'estimatePoints'),
        startDate: optNullableStr(p, 'startDate'),
        dueDate: optNullableStr(p, 'dueDate'),
        parentIssueId: optNullableStr(p, 'parentIssueId'),
        cycleId: optNullableStr(p, 'cycleId'),
        moduleId: optNullableStr(p, 'moduleId'),
        milestoneId: optNullableStr(p, 'milestoneId'),
        sortOrder: optNum(p, 'sortOrder'),
        planeIssueId: optNullableStr(p, 'planeIssueId'),
        completedAt: optNullableNum(p, 'completedAt'),
      };
      try {
        const issue = requireManager().updateIssue(input);
        emitManagerUpdated('issue.updated', {
          entityKind: 'issue',
          entityId: issue.id,
          projectKey: issue.projectKey,
          identifier: issue.identifier,
        });
        return issue;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    issueDelete: async (p) => {
      const idOrIdentifier = reqStr(p, 'idOrIdentifier', 'identifier', 'id');
      try {
        const res = requireManager().deleteIssue(idOrIdentifier);
        if (res.deleted) {
          emitManagerUpdated('issue.deleted', {
            entityKind: 'issue',
            entityId: res.id,
          });
        }
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    issueBulkUpdate: async (p) => {
      const ids = optStrArr(p, 'issueIdsOrIdentifiers');
      if (!ids) {
        throw GatewayError.invalidParams('Parameter `issueIdsOrIdentifiers` must be a string array');
      }
      const patch = optObj(p, 'patch');
      if (!patch) {
        throw GatewayError.invalidParams('Parameter `patch` must be an object');
      }
      const input: BulkUpdateIssuesInput = {
        issueIdsOrIdentifiers: ids,
        patch: patch as BulkUpdateIssuesInput['patch'],
      };
      try {
        const res = requireManager().bulkUpdateIssues(input);
        emitManagerUpdated('issue.bulk_updated', {
          entityKind: 'issue',
        });
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    commentAdd: async (p) => {
      const input: CreateCommentInput = {
        issueIdOrIdentifier: reqStr(p, 'issueIdOrIdentifier', 'issueId', 'identifier'),
        authorRef: optStr(p, 'authorRef') ?? 'human:cli',
        bodyMd: reqStr(p, 'bodyMd'),
        planeCommentId: optNullableStr(p, 'planeCommentId'),
      };
      try {
        const comment = requireManager().addComment(input);
        emitManagerUpdated('comment.added', {
          entityKind: 'comment',
          entityId: comment.id,
        });
        return comment;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    commentList: async (p) => {
      const issueIdOrIdentifier = reqStr(p, 'issueIdOrIdentifier', 'issueId', 'identifier');
      try {
        return requireManager().listComments(issueIdOrIdentifier);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    cycleCreate: async (p) => {
      const input: CreateCycleInput = {
        projectIdOrKey: reqStr(p, 'projectIdOrKey', 'projectKey', 'projectId'),
        name: reqStr(p, 'name'),
        description: optStr(p, 'description'),
        goal: optStr(p, 'goal'),
        startDate: reqStr(p, 'startDate'),
        endDate: reqStr(p, 'endDate'),
        status: optStr(p, 'status') as ManagerCycleStatus | undefined,
        planeCycleId: optNullableStr(p, 'planeCycleId'),
      };
      try {
        const cycle = requireManager().createCycle(input);
        emitManagerUpdated('cycle.created', {
          entityKind: 'cycle',
          entityId: cycle.id,
          projectKey: cycle.projectKey,
        });
        return cycle;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    cycleList: async (p) => {
      try {
        return requireManager().listCycles(optStr(p, 'projectIdOrKey', 'projectKey', 'projectId'));
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    cycleUpdate: async (p) => {
      const input: UpdateCycleInput = {
        id: reqStr(p, 'id', 'cycleId'),
        name: optStr(p, 'name'),
        description: optStr(p, 'description'),
        goal: optStr(p, 'goal'),
        startDate: optStr(p, 'startDate'),
        endDate: optStr(p, 'endDate'),
        status: optStr(p, 'status') as ManagerCycleStatus | undefined,
        planeCycleId: optNullableStr(p, 'planeCycleId'),
      };
      try {
        const cycle = requireManager().updateCycle(input);
        emitManagerUpdated('cycle.updated', {
          entityKind: 'cycle',
          entityId: cycle.id,
          projectKey: cycle.projectKey,
        });
        return cycle;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    cycleBurndown: async (p) => {
      const cycleIdOrAlias = reqStr(p, 'cycleIdOrAlias', 'cycleId', 'id');
      try {
        return requireManager().getCycleBurndown(cycleIdOrAlias);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    moduleCreate: async (p) => {
      const input: CreateModuleInput = {
        projectIdOrKey: reqStr(p, 'projectIdOrKey', 'projectKey', 'projectId'),
        name: reqStr(p, 'name'),
        description: optStr(p, 'description'),
        leadRef: optNullableStr(p, 'leadRef'),
        status: optStr(p, 'status') as ManagerModuleStatus | undefined,
        startDate: optNullableStr(p, 'startDate'),
        targetDate: optNullableStr(p, 'targetDate'),
        planeModuleId: optNullableStr(p, 'planeModuleId'),
      };
      try {
        const mod = requireManager().createModule(input);
        emitManagerUpdated('module.created', {
          entityKind: 'module',
          entityId: mod.id,
          projectKey: mod.projectKey,
        });
        return mod;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    moduleList: async (p) => {
      try {
        return requireManager().listModules(optStr(p, 'projectIdOrKey', 'projectKey', 'projectId'));
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    moduleUpdate: async (p) => {
      const input: UpdateModuleInput = {
        id: reqStr(p, 'id', 'moduleId'),
        name: optStr(p, 'name'),
        description: optStr(p, 'description'),
        leadRef: optNullableStr(p, 'leadRef'),
        status: optStr(p, 'status') as ManagerModuleStatus | undefined,
        startDate: optNullableStr(p, 'startDate'),
        targetDate: optNullableStr(p, 'targetDate'),
        planeModuleId: optNullableStr(p, 'planeModuleId'),
      };
      try {
        const mod = requireManager().updateModule(input);
        emitManagerUpdated('module.updated', {
          entityKind: 'module',
          entityId: mod.id,
          projectKey: mod.projectKey,
        });
        return mod;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    moduleSummary: async (p) => {
      const moduleIdOrAlias = reqStr(p, 'moduleIdOrAlias', 'moduleId', 'id');
      try {
        return requireManager().getModuleSummary(moduleIdOrAlias);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    milestoneCreate: async (p) => {
      const input: CreateMilestoneInput = {
        projectIdOrKey: reqStr(p, 'projectIdOrKey', 'projectKey', 'projectId'),
        name: reqStr(p, 'name'),
        description: optStr(p, 'description'),
        targetDate: optNullableStr(p, 'targetDate'),
        gateCriteria: optStr(p, 'gateCriteria'),
        status: optStr(p, 'status') as ManagerMilestoneStatus | undefined,
        planeMilestoneId: optNullableStr(p, 'planeMilestoneId'),
      };
      try {
        const ms = requireManager().createMilestone(input);
        emitManagerUpdated('milestone.created', {
          entityKind: 'milestone',
          entityId: ms.id,
          projectKey: ms.projectKey,
        });
        return ms;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    milestoneList: async (p) => {
      try {
        return requireManager().listMilestones(
          optStr(p, 'projectIdOrKey', 'projectKey', 'projectId')
        );
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    milestoneUpdate: async (p) => {
      const input: UpdateMilestoneInput = {
        id: reqStr(p, 'id', 'milestoneId'),
        name: optStr(p, 'name'),
        description: optStr(p, 'description'),
        targetDate: optNullableStr(p, 'targetDate'),
        gateCriteria: optStr(p, 'gateCriteria'),
        status: optStr(p, 'status') as ManagerMilestoneStatus | undefined,
        planeMilestoneId: optNullableStr(p, 'planeMilestoneId'),
      };
      try {
        const ms = requireManager().updateMilestone(input);
        emitManagerUpdated('milestone.updated', {
          entityKind: 'milestone',
          entityId: ms.id,
          projectKey: ms.projectKey,
        });
        return ms;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    linkAdd: async (p) => {
      const input: AddLinkInput = {
        srcIdOrAlias: reqStr(p, 'srcIdOrAlias', 'src'),
        dstIdOrAlias: reqStr(p, 'dstIdOrAlias', 'dst'),
        relType: reqStr(p, 'relType'),
        props: optObj(p, 'props'),
      };
      try {
        const link = requireManager().addLink(input);
        emitManagerUpdated('link.added', {
          entityKind: 'link',
          entityId: link.id,
        });
        return link;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    linkRemove: async (p) => {
      const input: RemoveLinkInput = {
        linkId: optStr(p, 'linkId', 'id'),
        srcIdOrAlias: optStr(p, 'srcIdOrAlias', 'src'),
        dstIdOrAlias: optStr(p, 'dstIdOrAlias', 'dst'),
        relType: optStr(p, 'relType'),
      };
      try {
        const res = requireManager().removeLink(input);
        if (res.deletedCount > 0) {
          emitManagerUpdated('link.removed', { entityKind: 'link' });
        }
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    linkGraph: async (p) => {
      const idOrPtr = reqStr(p, 'idOrPtr', 'id', 'ptr');
      try {
        return requireManager().getLinksGraph(idOrPtr);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    blockingChain: async (p) => {
      const issueIdOrPtr = reqStr(p, 'issueIdOrPtr', 'idOrPtr', 'id');
      const maxDepth = optNum(p, 'maxDepth');
      try {
        return requireManager().getBlockingChain(issueIdOrPtr, { maxDepth });
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    agentDispatch: async (p) => {
      const issueIdOrIdentifier = reqStr(p, 'issueIdOrIdentifier', 'issueId', 'identifier');
      const agentRef = optStr(p, 'agentRef');
      const instructions = optStr(p, 'instructions');
      try {
        const res = await requireManager().dispatchAgent({
          issueIdOrIdentifier,
          agentRef,
          instructions,
        });
        emitManagerUpdated('agent.dispatched', {
          entityKind: 'issue',
          entityId: res.issue.id,
          projectKey: res.issue.projectKey,
          identifier: res.issue.identifier,
        });
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    planeConfigure: async (p) => {
      const cfg: ManagerPlaneSyncConfig = {
        baseUrl: reqStr(p, 'baseUrl'),
        workspaceSlug: reqStr(p, 'workspaceSlug'),
        webhookSecret: optStr(p, 'webhookSecret'),
        defaultProjectId: optStr(p, 'defaultProjectId'),
      };
      try {
        const res = requireManager().plane.configure(cfg);
        emitManagerUpdated('plane.configured', { entityKind: 'plane' });
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    planeStatus: async (p) => {
      try {
        return await requireManager().plane.status({ checkRemote: optBool(p, 'checkRemote') });
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    planeSync: async (p) => {
      const input: ManagerPlaneSyncInput = {
        projectId: optStr(p, 'projectId'),
        projectKey: optStr(p, 'projectKey'),
        direction: optStr(p, 'direction') as ManagerPlaneSyncInput['direction'],
        dryRun: optBool(p, 'dryRun'),
      };
      try {
        const res = await requireManager().plane.sync(input);
        if (res.ok && !input.dryRun) {
          emitManagerUpdated('plane.synced', {
            entityKind: 'plane',
            entityId: res.projectId,
          });
        }
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    planeWebhook: async (p) => {
      const payload = optObj(p, 'payload');
      if (!payload) {
        throw GatewayError.invalidParams('Parameter `payload` must be an object');
      }
      const input: ManagerWebhookInput = {
        event: reqStr(p, 'event'),
        payload,
        signature: optStr(p, 'signature'),
        rawBody: optStr(p, 'rawBody'),
        secret: optStr(p, 'secret'),
      };
      try {
        const res = requireManager().plane.handleWebhook(input);
        if (res.accepted) {
          emitManagerUpdated('plane.webhook', {
            entityKind: res.entityKind ?? 'plane',
            entityId: res.entityId,
            identifier: res.identifier,
          });
        }
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    bake: async (p) => {
      const kind = reqStr(p, 'kind') as ManagerBakeKind;
      if (!['report', 'burndown', 'release-notes'].includes(kind)) {
        throw GatewayError.invalidParams(`Unsupported manager bake kind: ${kind}`);
      }
      const input: ManagerBakeInput = {
        projectIdOrKey: reqStr(p, 'projectIdOrKey', 'projectKey', 'projectId'),
        kind,
        cycleId: optStr(p, 'cycleId'),
        moduleId: optStr(p, 'moduleId'),
        milestoneId: optStr(p, 'milestoneId'),
        title: optStr(p, 'title'),
        outDir: optStr(p, 'outDir'),
      };
      try {
        const res = requireManager().bake(input);
        emitManagerUpdated('baked', {
          entityKind: 'project',
          projectKey: res.projectKey,
        });
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },
  });

  gateway.registerNamespace('manager.profiles', {
    list: async () => {
      try {
        return requireManager().listProfiles();
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    get: async (p) => {
      const projectIdOrKey = reqStr(p, 'projectId', 'identifier', 'idOrKey', 'projectKey', 'key', 'id');
      try {
        return requireManager().getProfile(projectIdOrKey);
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    sync: async (p) => {
      const projectIdOrKey = optStr(p, 'projectId', 'identifier', 'idOrKey', 'projectKey', 'key', 'id');
      try {
        const res = requireManager().syncProfiles(projectIdOrKey);
        emitManagerUpdated('profile.synced', {
          entityKind: 'profile',
          projectKey: res.synced.length === 1 ? res.synced[0]?.identifier : undefined,
        });
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    linkFolder: async (p) => {
      const projectId = reqStr(p, 'projectId', 'identifier', 'projectKey', 'idOrKey');
      const physicalId = reqStr(p, 'physicalId');
      const absPath = optStr(p, 'absPath');
      const label = optStr(p, 'label');
      const mountId = optStr(p, 'mountId');
      const relPath = optStr(p, 'relPath');
      try {
        const res = requireManager().linkWorkspaceFolder({
          projectId,
          physicalId,
          absPath,
          label,
          mountId,
          relPath,
        });
        emitManagerUpdated('profile.folder_linked', {
          entityKind: 'profile',
          entityId: res.profile.projectId,
          projectKey: res.profile.identifier,
        });
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },

    unlinkFolder: async (p) => {
      const projectId = reqStr(p, 'projectId', 'identifier', 'projectKey', 'idOrKey');
      const physicalId = reqStr(p, 'physicalId');
      try {
        const res = requireManager().unlinkWorkspaceFolder({
          projectId,
          physicalId,
        });
        emitManagerUpdated('profile.folder_unlinked', {
          entityKind: 'profile',
          entityId: res.profile.projectId,
          projectKey: res.profile.identifier,
        });
        return res;
      } catch (e) {
        throw mapManagerError(e);
      }
    },
  });
}
