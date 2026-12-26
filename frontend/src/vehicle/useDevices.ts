import {useEffect} from 'react';
import {useAccount} from '../accounts/account';
import {lifetime} from '../core/lifetime';
import {useQuery} from '../ui/useQuery';
import {accountScope, listDevices, watchDevices} from './registry';

export function useDevices(enabled = true) {
  const scope = accountScope(useAccount()?.user.id);
  const {data, loading, error, reload} = useQuery(scope, () => listDevices(scope), enabled);
  useEffect(() => {
    if (enabled) return lifetime(watchDevices(window, reload));
  }, [enabled, scope, reload]);
  return {
    scope, devices:enabled && !error ? data ?? [] : [], loading:loading && !data,
    error: enabled && error ? '无法读取本机设备，请允许浏览器使用 IndexedDB。' : undefined,
  };
}
