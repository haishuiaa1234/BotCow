import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

const MIN_WIDTH = 200;
const MAX_WIDTH = 520;
const DEFAULT_WIDTH = 300;

function readWidth(storageKey: string): number {
  try {
    const raw = Number(window.localStorage.getItem(storageKey));
    if (Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WIDTH;
}

function writeWidth(storageKey: string, value: number | null): void {
  try {
    if (value == null) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, String(Math.round(value)));
    }
  } catch {
    // ignore storage errors
  }
}

export function useSplitSideWidth(storageKey: string) {
  const [width, setWidth] = useState<number>(() => readWidth(storageKey));
  const [resizing, setResizing] = useState(false);
  const latestRef = useRef(width);
  latestRef.current = width;

  const onResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = latestRef.current;
      setResizing(true);
      const onMove = (moveEvent: PointerEvent) => {
        const next = Math.max(
          MIN_WIDTH,
          Math.min(
            MAX_WIDTH,
            Math.round(startWidth + (moveEvent.clientX - startX)),
          ),
        );
        latestRef.current = next;
        setWidth(next);
      };
      const onUp = () => {
        setResizing(false);
        writeWidth(storageKey, latestRef.current);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [storageKey],
  );

  const resetWidth = useCallback(() => {
    setWidth(DEFAULT_WIDTH);
    writeWidth(storageKey, null);
  }, [storageKey]);

  return { width, resizing, onResizeStart, resetWidth };
}
