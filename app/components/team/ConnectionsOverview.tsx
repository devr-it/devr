import { Link } from 'react-router';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { CONNECTION_GROUPS, type ConnectionTile } from '~/lib/team/connections-overview';
import { classNames } from '~/utils/classNames';

/** Every service the workspace can connect to, as logo cards with a live "Connected" state. */
export function ConnectionsOverview({ tiles }: { tiles: ConnectionTile[] }) {
  const connected = tiles.filter((tile) => tile.connected).length;
  const available = tiles.filter((tile) => !tile.soon).length;
  const share = available > 0 ? Math.round((connected / available) * 100) : 0;

  return (
    <div>
      <div className="flex flex-col gap-4 rounded-[16px] border border-devr-elements-borderColor bg-devr-elements-background-depth-1 p-5 shadow-[var(--studio-shadow-sm)] sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] text-devr-elements-textSecondary">
            <span className="text-[22px] font-semibold tabular-nums tracking-[-0.02em] text-devr-elements-textPrimary">
              {connected}
            </span>{' '}
            of {available} connected
          </p>
          <div
            role="progressbar"
            aria-label="Services connected"
            aria-valuemin={0}
            aria-valuemax={available}
            aria-valuenow={connected}
            className="mt-2.5 h-1.5 w-full max-w-[320px] overflow-hidden rounded-full bg-devr-elements-background-depth-3"
          >
            <div className="h-full rounded-full bg-green-500 transition-[width]" style={{ width: `${share}%` }} />
          </div>
        </div>
        <div className="flex -space-x-1.5 empty:hidden">
          {tiles
            .filter((tile) => tile.connected)
            .slice(0, 6)
            .map((tile) => (
              <ServiceLogo
                key={tile.id}
                id={tile.id}
                name={tile.name}
                size="sm"
                className="ring-2 ring-devr-elements-background-depth-1"
              />
            ))}
        </div>
      </div>

      <div className="mt-6 space-y-6">
        {CONNECTION_GROUPS.map((group) => {
          const inGroup = tiles.filter((tile) => tile.group === group.id);

          if (inGroup.length === 0) {
            return null;
          }

          const groupConnected = inGroup.filter((tile) => tile.connected).length;

          return (
            <section key={group.id} aria-label={group.label}>
              <div className="mb-2.5 flex items-baseline justify-between gap-3 px-1">
                <h3 className="text-[15px] font-semibold text-devr-elements-textPrimary">{group.label}</h3>
                <span className="text-[12.5px] tabular-nums text-devr-elements-textTertiary">
                  {groupConnected} connected
                </span>
              </div>
              <ul className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 lg:grid-cols-3">
                {inGroup.map((tile) => (
                  <li key={tile.id}>
                    <Link
                      to={tile.href}
                      aria-label={`${tile.name}: ${tile.soon ? 'coming soon' : tile.connected ? 'connected, manage' : 'connect'}`}
                      className={classNames(
                        'group flex h-full items-center gap-3 rounded-[14px] border px-3.5 py-3 transition-[background-color,border-color,box-shadow]',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50',
                        tile.soon
                          ? 'border-dashed border-devr-elements-borderColor bg-transparent'
                          : 'border-devr-elements-borderColor bg-devr-elements-background-depth-1 shadow-[var(--studio-shadow-sm)] hover:border-devr-elements-borderColorActive hover:shadow-[var(--studio-shadow-md)]',
                      )}
                    >
                      <ServiceLogo
                        id={tile.id}
                        name={tile.name}
                        size="md"
                        className={tile.soon ? 'opacity-50 grayscale' : ''}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium text-devr-elements-textPrimary">
                          {tile.name}
                        </span>
                        {tile.soon ? (
                          <span className="text-[12.5px] text-devr-elements-textTertiary">Coming soon</span>
                        ) : tile.connected ? (
                          <span className="inline-flex items-center gap-1.5 text-[12.5px] text-green-700 dark:text-green-400">
                            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-green-500" /> Connected
                          </span>
                        ) : (
                          <span className="text-[12.5px] text-devr-elements-textTertiary">Not connected</span>
                        )}
                      </span>
                      {tile.soon ? null : (
                        <span
                          aria-hidden="true"
                          className={classNames(
                            'inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium transition-colors',
                            tile.connected
                              ? 'text-devr-elements-textTertiary group-hover:text-devr-elements-textPrimary'
                              : 'bg-devr-elements-background-depth-3 text-devr-elements-textPrimary group-hover:bg-accent-500 group-hover:text-onaccent',
                          )}
                        >
                          {tile.connected ? <span className="i-ph:caret-right text-[14px]" /> : 'Connect'}
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
