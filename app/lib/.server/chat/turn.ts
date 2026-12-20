import type * as aiSdk from 'ai';
import * as apiErrors from '~/lib/.server/api/errors';
import * as bodyReader from '~/lib/.server/api/read-body';
import * as schemas from '~/lib/.server/api/schemas';
import type * as llmConstants from '~/lib/common/file-tree';
import * as agentLoop from '~/lib/common/planning/agentLoop';
import * as starter from '~/lib/common/planning/starterBuild';
import * as briefs from '~/lib/team/build-brief';
import type * as design from '~/types/design-scheme';

/*
 * A chat request after validation, plus the derived facts the later stages
 * share. The body is size-capped and schema-checked before anything talks to a
 * provider, so a bad or oversized request costs one parse and zero model calls
 * (the schema also bounds message, file and step counts).
 */

export interface ChatTurn {
  body: schemas.ChatRequest;
  chatMode: 'build' | 'discuss';
  messages: aiSdk.UIMessage[];
  files: llmConstants.FileMap | undefined;
  designScheme: design.DesignScheme | undefined;
  brief: briefs.BuildBrief;
  webSearchEnabled: boolean;
  starterBuild: ReturnType<typeof starter.getStarterBuildProgress>;

  /** Whether the plan/edit/check/complete loop drives this request. */
  agentLoopEnabled: boolean;
  agentProgress: ReturnType<typeof agentLoop.getAgentLoopProgress>;
}

/** Derives the turn facts from an already validated body. */
export function describeTurn(body: schemas.ChatRequest): ChatTurn {
  const chatMode = body.chatMode ?? 'build';
  const building = chatMode === 'build';
  const history = schemas.asMessages(body.messages);

  // Plan mode never runs a starter build or the agent loop, so it reads no history for them.
  const starterBuild = starter.getStarterBuildProgress(building ? history : []);
  const loopOn = building && (body.agentMode === true || starterBuild.status !== 'inactive');

  return {
    body,
    chatMode,
    messages: history,
    files: schemas.asFileMap(body.files),
    designScheme: schemas.asDesignScheme(body.designScheme),
    brief: briefs.parseBrief(body.brief),
    webSearchEnabled: body.webSearchEnabled !== false,
    starterBuild,
    agentLoopEnabled: loopOn,
    agentProgress: agentLoop.getAgentLoopProgress(history, loopOn),
  };
}

/**
 * Reads and validates the request body. Schema failures come back as a 400
 * Response; an oversized or stalled body throws the ApiError that the route's
 * security wrapper turns into a response.
 */
export async function readChatTurn(request: Request): Promise<ChatTurn | Response> {
  const limit = schemas.REQUEST_LIMITS.MAX_CHAT_BODY_BYTES;
  const payload = await bodyReader.readJsonBody(request, { maxBytes: limit });

  try {
    const valid = schemas.parseBody(schemas.chatRequestSchema, payload, 'chat');
    return describeTurn(valid);
  } catch (failure) {
    return apiErrors.toApiErrorResponse(failure);
  }
}
