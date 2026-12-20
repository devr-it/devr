/** Browser storage may throw on access as well as on writes (private mode, quota). */
export function browserPreference<T>(read: (storage: Storage) => T, fallback: T): T {
  if (typeof window === 'undefined') {
    return fallback;
  }

  try {
    return read(window.localStorage);
  } catch {
    return fallback;
  }
}

export function persistPreference(key: string, value: string) {
  return browserPreference((storage) => {
    storage.setItem(key, value);
    return true;
  }, false);
}
