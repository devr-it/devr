import Cookies from 'js-cookie';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMode, ChatRequestSettings } from './chat-request';
import { SMOKE_TEST_PROVIDER, useModelChoice, useStoredApiKeys } from './useModelChoice';
import { setSecureCookie } from '~/lib/api/secure-cookies';
import { useMCPStore } from '~/lib/stores/integrations/mcp';
import { useActiveProviders } from '~/lib/stores/integrations/providers';
import { defaultDesignScheme, type DesignScheme } from '~/types/design-scheme';
import type { ProviderInfo } from '~/types/model';

const AGENT_COOKIE = 'agentMode';

/** `?smokeTest=true` in development swaps the provider list for the built-in test provider. */
function readSmokeTestFlag() {
  if (!import.meta.env.DEV) {
    return false;
  }

  return new URLSearchParams(window.location.search).get('smokeTest') === 'true';
}

/**
 * Everything the next request is configured with: the model and provider,
 * Plan / Auto-accept, the agent loop, the design palette and the tool
 * settings. `requestSettings` always holds the latest values, so the
 * transport can read them at send time without re-creating itself.
 */
export function useChatSettings() {
  const [smokeTest] = useState(readSmokeTestFlag);
  const choice = useModelChoice(smokeTest);
  const enabledProviders = useActiveProviders() as ProviderInfo[];
  const apiKeys = useStoredApiKeys();

  const [designScheme, setDesignScheme] = useState<DesignScheme>(defaultDesignScheme);
  const [chatMode, setChatMode] = useState<ChatMode>('build');
  const [agentMode, storeAgentMode] = useState(() => Cookies.get(AGENT_COOKIE) === 'true');

  const setAgentMode = useCallback((on: boolean) => {
    storeAgentMode(on);
    setSecureCookie(AGENT_COOKIE, String(on), { expires: 30 });
  }, []);

  // Only two modes exist: Plan, and Auto-accept, which always runs the agent loop.
  useEffect(() => {
    if (chatMode === 'build' && !agentMode) {
      setAgentMode(true);
    }
  }, [chatMode, agentMode, setAgentMode]);

  const tools = useMCPStore((store) => store.settings);
  const startMcp = useMCPStore((store) => store.initialize);

  useEffect(() => {
    void startMcp();
  }, [startMcp]);

  const current: ChatRequestSettings = {
    apiKeys,
    chatMode,
    agentMode,
    designScheme,
    maxLLMSteps: tools.maxLLMSteps,
    webSearchEnabled: tools.webSearchEnabled,
    connectorEnabled: tools.connectorEnabled,
    toolEnabled: tools.toolEnabled,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };

  const requestSettings = useRef(current);
  requestSettings.current = current;

  return {
    ...choice,
    providers: smokeTest ? [SMOKE_TEST_PROVIDER] : enabledProviders,
    apiKeys,
    designScheme,
    setDesignScheme,
    chatMode,
    setChatMode,
    agentMode,
    setAgentMode,
    requestSettings,
  };
}
