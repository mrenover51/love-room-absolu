export function createRefreshCoordinator(refresh: () => void, visible: () => boolean, delay = 750) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let disposed = false;
  const flush = () => {
    timer = undefined;
    if (!disposed && dirty && visible()) { dirty = false; refresh(); }
  };
  return {
    notify() { dirty = true; if (!timer && visible()) timer = setTimeout(flush, delay); },
    visibilityChanged() { if (visible()) { dirty = true; if (!timer) timer = setTimeout(flush, delay); } },
    dispose() { disposed = true; if (timer) clearTimeout(timer); },
  };
}
