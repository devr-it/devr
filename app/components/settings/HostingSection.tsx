import { AppAddressSetting } from './AppAddressSetting';
import { MadeWithBadgeSetting } from './MadeWithBadgeSetting';
import { SectionHeader } from './ui';
import { WhereAppsGo } from '~/components/hosting/WhereAppsGo';
import type { AppAddressSummary } from '~/lib/team/app-address';
import { isAdminRole } from '~/lib/team/roles';
import type { SettingsAccount } from '~/routes/settings';

/* Settings → Where your apps go (admins). The same guides as first-run setup. */
export default function HostingSection({
  account,
  appAddresses,
}: {
  account: SettingsAccount | null;
  appAddresses?: AppAddressSummary | null;
}) {
  if (!isAdminRole(account?.role)) {
    return <p className="py-6 text-[14px] text-devr-elements-textSecondary">Only admins can change where apps go.</p>;
  }

  return (
    <>
      <SectionHeader
        title="Where your apps go"
        description="When someone presses Publish, the app goes where Devr picks for it, or to the places chosen here: where it runs, where its data and files live, and whether its code is also kept on GitHub."
      />
      <WhereAppsGo variant="settings" />
      <AppAddressSetting summary={appAddresses ?? null} />
      <MadeWithBadgeSetting />
    </>
  );
}
