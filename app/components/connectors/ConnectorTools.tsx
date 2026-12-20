import type { Tool } from 'ai';
import { useReducer } from 'react';
import { StatusPill } from '~/components/settings/ui';
import { Switch } from '~/components/ui/Switch';
import type { MCPServer } from '~/lib/services/mcpService';
import { useMCPStore } from '~/lib/stores/integrations/mcp';

/** What a JSON Schema property tells us about one input. */
type InputHints = { type?: string; description?: string };

type Parameter = InputHints & { name: string; required: boolean };

/*
 * Tools arrive from the server as JSON, so their input schema is plain JSON
 * Schema (sometimes wrapped as `jsonSchema`), never the SDK's schema object.
 */
export function toolParameters(tool: Tool): Parameter[] {
  type Schema = { properties?: Record<string, InputHints>; required?: string[] };

  const raw = tool.inputSchema as (Schema & { jsonSchema?: Schema }) | undefined;
  const schema = raw?.jsonSchema ?? raw;
  const required = new Set(schema?.required ?? []);

  return Object.entries(schema?.properties ?? {}).map(([name, property]) => ({
    name,
    type: property?.type,
    description: property?.description,
    required: required.has(name),
  }));
}

export function toolDescription(tool: Tool): string {
  return typeof tool.description === 'string' && tool.description.trim() ? tool.description : 'No description.';
}

function ToolRow({ name, tool }: { name: string; tool: Tool }) {
  const allowed = useMCPStore((state) => state.settings.toolEnabled[name] ?? true);
  const allow = useMCPStore((state) => state.setToolEnabled);
  const [expanded, flip] = useReducer((shown: boolean) => !shown, false);
  const inputs = toolParameters(tool);
  const count = inputs.length;

  return (
    <li className="flex items-start gap-3 border-b border-devr-elements-borderColor px-4 py-3 last:border-b-0">
      <article className="min-w-0 flex-1">
        <h4 className="truncate font-mono text-[12.5px] font-medium text-devr-elements-textPrimary" title={name}>
          {name}
        </h4>
        <p className="mt-0.5 line-clamp-2 text-[12.5px] text-devr-elements-textSecondary">{toolDescription(tool)}</p>
        {count > 0 && (
          <button
            type="button"
            aria-expanded={expanded}
            className="mt-1 bg-transparent p-0 text-[12px] text-devr-elements-textTertiary hover:text-devr-elements-textPrimary"
            onClick={flip}
          >
            {expanded ? 'Hide inputs' : `${count} input${count === 1 ? '' : 's'}`}
          </button>
        )}
        {expanded && (
          <ul className="mt-1.5 space-y-1">
            {inputs.map((input) => (
              <li key={input.name} className="text-[12px] text-devr-elements-textSecondary">
                <span className="font-mono text-devr-elements-textPrimary">{input.name}</span>
                {input.required && <span className="text-red-600 dark:text-red-400"> *</span>}
                {input.type && <span className="italic"> {input.type}</span>}
                {input.description && <span> · {input.description}</span>}
              </li>
            ))}
          </ul>
        )}
      </article>
      <Switch
        checked={allowed}
        aria-label={`Let the AI use ${name}`}
        onCheckedChange={(checked) => allow(name, checked)}
      />
    </li>
  );
}

/** One connector's state and the tools it gives the AI, each of which can be switched off. */
export function ConnectorTools({ name, server }: { name: string; server: MCPServer }) {
  const tools = server.status === 'available' ? Object.entries(server.tools) : [];

  return (
    <section className="overflow-hidden rounded-[14px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1">
      <header className="flex items-center justify-between gap-3 border-b border-devr-elements-borderColor px-4 py-3">
        <span className="truncate text-[14px] font-medium text-devr-elements-textPrimary">{name}</span>
        {server.status === 'available' ? (
          <StatusPill tone="good">
            {tools.length} tool{tools.length === 1 ? '' : 's'}
          </StatusPill>
        ) : (
          <StatusPill tone="bad">Not reachable</StatusPill>
        )}
      </header>
      {server.status === 'unavailable' ? (
        <p role="alert" className="px-4 py-3 text-[12.5px] text-red-600 dark:text-red-400">
          {server.error}
        </p>
      ) : tools.length ? (
        <ul>
          {tools.map(([toolName, tool]) => (
            <ToolRow key={toolName} name={toolName} tool={tool} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-[12.5px] text-devr-elements-textSecondary">This connector offers no tools.</p>
      )}
    </section>
  );
}
