import { Link } from 'react-router';
import { ServiceLogo } from '~/components/ui/ServiceLogo';
import { CONNECTION_GROUPS, type ConnectionTile } from '~/lib/team/connections-overview';
import { classNames } from '~/utils/classNames';

/** Every service the workspace can connect to, as logo tiles with a live "Connected" state. */
export function ConnectionsOverview({ tiles }: { tiles: ConnectionTile[] }) {
  const connected = tiles.filter((tile) => tile.connected).length;
  const available = tiles.filter((tile) => !tile.soon).length;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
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
        <p className="text-[13px] text-devr-elements-textSecondary">
          <span className="font-semibold text-devr-elements-textPrimary">{connected}</span> of {available} connected
        </p>
      </div>
      <div className="space-y-5">
        {CONNECTION_GROUPS.map((group) => {
          const inGroup = tiles.filter((tile) => tile.group === group.id);

          if (inGroup.length === 0) {
            return null;
          }

          return (
            <div key={group.id}>
              <h3 className="mb-2 text-[12px] font-medium uppercase tracking-[0.04em] text-devr-elements-textTertiary">
                {group.label}
              </h3>
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {inGroup.map((tile) => (
                  <li key={tile.id}>
                    <Link
                      to={tile.href}
                      className={classNames(
                        'group flex h-full items-center gap-3 rounded-[14px] border px-3 py-3 transition-colors',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/50',
                        tile.connected
                          ? 'border-devr-elements-borderColor bg-devr-elements-background-depth-1 hover:bg-devr-elements-background-depth-2'
                          : 'border-dashed border-devr-elements-borderColor bg-transparent hover:bg-devr-elements-background-depth-2',
                      )}
                    >
                      <ServiceLogo
                        id={tile.id}
                        name={tile.name}
                        size="md"
                        className={tile.soon ? 'opacity-50 grayscale' : ''}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium text-devr-elements-textPrimary">
                          {tile.name}
                        </span>
                        {tile.soon ? (
                          <span className="text-[12px] text-devr-elements-textTertiary">Coming soon</span>
                        ) : tile.connected ? (
                          <span className="inline-flex items-center gap-1 text-[12px] text-green-700 dark:text-green-400">
                            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-green-500" /> Connected
                          </span>
                        ) : (
                          <span className="text-[12px] text-devr-elements-textTertiary group-hover:text-accent-600 dark:group-hover:text-accent-400">
                            Connect →
                          </span>
                        )}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}
