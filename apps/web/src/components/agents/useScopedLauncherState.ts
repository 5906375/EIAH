import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

type ScopedValue<T> = { key: string; value: T };

export function selectScopedLauncherState<T>(state: ScopedValue<T>, key: string, initial: T): T {
  return state.key === key ? state.value : initial;
}

export function reduceScopedLauncherState<T>(state: ScopedValue<T>, key: string, activeKey: string, action: SetStateAction<T>, initial: T): ScopedValue<T> {
  if (key !== activeKey) return state;
  const previous = selectScopedLauncherState(state, key, initial);
  const next = typeof action === "function" ? (action as (value: T) => T)(previous) : action;
  return state.key === key && Object.is(state.value, next) ? state : { key, value: next };
}

/** UI state only: no old-scope frame or late callback is promoted into a new conversation. */
export function useScopedLauncherState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const activeKey = useRef(key);
  activeKey.current = key;
  const [state, setState] = useState<ScopedValue<T>>(() => ({ key, value: initial }));
  const setScoped = useCallback((action: SetStateAction<T>) => {
    setState((previous) => reduceScopedLauncherState(previous, key, activeKey.current, action, initial));
  }, [key]);
  return [selectScopedLauncherState(state, key, initial), setScoped];
}
