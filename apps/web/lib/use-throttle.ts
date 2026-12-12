import { useMemo } from "react";

/** At most one call per `ms`, and always including the last one. */
export function useThrottle<T>(callback: (value: T) => void, ms: number): (value: T) => void {
  return useMemo(() => {
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return (value: T) => {
      clearTimeout(timer);
      timer = setTimeout(
        () => {
          last = Date.now();
          callback(value);
        },
        Math.max(0, last + ms - Date.now()),
      );
    };
  }, [callback, ms]);
}
