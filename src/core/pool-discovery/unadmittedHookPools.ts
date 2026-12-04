import {isHookAdmissible} from '../../lib/poolCaching/util/hookAdmission';
import {isDenylistedHook} from '../../lib/poolCaching/util/hooksAddressesDenylist';
import {isPoolFeeDynamic} from '../../lib/poolCaching/util/isPoolFeeDynamic';
import {UniPoolInfo} from './interface';

/**
 * Drops the v4 pools whose hook THIS host would not admit right now: a
 * denylisted hook, or one neither `isHookAdmissible` (allowlist, this
 * process's factory-discovered ZLCA hooks, permissioned registry, unvetted
 * gate) nor the request's namespaces admit. The same checks the route cache
 * applies on read (`CachedRoutesRepository`).
 *
 * Shared pool caches are written by other processes. A factory-discovered
 * hook in an entry another host wrote is unknown to a host whose own
 * enumeration has not seen it yet (first refresh failed, or a fresh
 * deployment), and that host would route it with no SETTLE, no exact-output
 * drop and no gas overhead — a swap that reverts. A hook taken off the
 * allowlist also stops being served before the entry expires.
 *
 * A pool whose dynamic-fee status cannot be derived is treated as dynamic,
 * so it fails the unvetted gate (fail closed, as in v4HooksPoolsFiltering).
 */
export function dropUnadmittedHookPools<TPool extends UniPoolInfo>(
  pools: TPool[],
  chainId: number,
  isAdmittedByNamespaces: (hook: string) => boolean
): {pools: TPool[]; dropped: number} {
  const kept = pools.filter(pool => {
    if (!('hooks' in pool)) return true;
    if (isDenylistedHook(chainId, pool.hooks)) return false;
    return (
      isHookAdmissible(
        chainId,
        pool.hooks,
        () => isPoolFeeDynamic(pool) !== false
      ) || isAdmittedByNamespaces(pool.hooks)
    );
  });
  return {pools: kept, dropped: pools.length - kept.length};
}
