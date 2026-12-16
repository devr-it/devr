import { Group, Row } from './ui';
import type { AppAddressSummary } from '~/lib/team/app-address';

/*
 * Settings → Where your apps go → "App addresses": whether every published app
 * has its own address (APP_HOST_DOMAIN) or all apps share one origin, which is
 * only safe for apps you trust. Read-only: it is set on the server.
 */
export function AppAddressSetting({ summary }: { summary: AppAddressSummary | null }) {
  if (!summary || summary.mode === 'none') {
    return null;
  }

  const own = summary.mode === 'own';

  return (
    <Group title="App addresses" className="mt-8">
      <Row
        label={own ? 'Each app has its own address' : 'Shared origin — only for trusted apps'}
        description={
          own ? (
            <>
              Apps live at <code className="font-mono text-[12px]">{summary.example}</code> (Dev adds{' '}
              <code className="font-mono text-[12px]">--dev</code>). The browser keeps them apart: one app can’t use
              another app’s sign-ins, data or storage.
            </>
          ) : (
            <>
              Every app lives under one address (<code className="font-mono text-[12px]">{summary.example}</code>), so
              one app’s code could act as its visitors in another app. Fine when every app is built by people you trust.
              To give each app its own address, set <code className="font-mono text-[12px]">APP_HOST_DOMAIN</code> with
              a wildcard domain (TEAM_MODE.md, “Give each app its own address”).
            </>
          )
        }
      >
        <span
          className={
            own
              ? 'rounded-full bg-emerald-500/10 px-2.5 py-1 text-[12px] font-medium text-emerald-700 dark:text-emerald-300'
              : 'rounded-full bg-amber-500/10 px-2.5 py-1 text-[12px] font-medium text-amber-700 dark:text-amber-300'
          }
        >
          {own ? 'Own address' : 'Shared origin'}
        </span>
      </Row>
    </Group>
  );
}
