const token = /^[a-zA-Z][\w-]{0,79}$/;

function text(value, limit) {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new Error("引导内容为空或超出长度限制");
  }
  return value.trim();
}

function guideDirectory(guides, path) {
  const folders = new Set();
  const entries = [];
  for (const guide of guides) {
    const category = guide.categoryPath ?? [];
    if (!path.every((segment, index) => category[index] === segment)) continue;
    const folder = category[path.length];
    if (folder === undefined) entries.push({ guide });
    else if (!folders.has(folder)) {
      folders.add(folder);
      entries.push({ folder });
    }
  }
  return entries;
}

export function visibleGuideRows(guides, expanded) {
  function rows(path) {
    return guideDirectory(guides, path).flatMap(entry => {
      const depth = path.length;
      if ("guide" in entry) return [{ ...entry, depth, key: `guide:${entry.guide.id}` }];
      const nested = [...path, entry.folder];
      const key = JSON.stringify(nested);
      const open = expanded.has(key);
      const row = { ...entry, depth, key, open };
      return open ? [row, ...rows(nested)] : [row];
    });
  }
  return rows([]);
}

export function createGuideController({ root, homePath, loadDriver, change }) {
  const guides = new Map();
  let run;
  let active;
  let revision = 0;
  const emit = () => change({ guides: Array.from(guides.values()), active });
  const normalize = path => path.replace(/\/+$/, "");
  const atHome = () => normalize(location.pathname) === normalize(homePath) && !location.search && !location.hash;
  const resumeKey = `localapp:guide-home:${normalize(homePath)}`;
  const scopedTarget = (step) => {
    const element = root()?.querySelector(`[data-localapp-guide="${step.target}"]`);
    if (!element) return undefined;
    const visible = element.checkVisibility?.({ visibilityProperty: true }) ?? element.getClientRects().length > 0;
    return visible ? element : undefined;
  };
  function stop() {
    revision++;
    const previous = run;
    run = undefined;
    active = undefined;
    previous?.destroy();
    emit();
  }
  function update(owner, index, status, element) {
    if (owner !== run || !active || index === undefined) return;
    active = { ...active, index, status, element };
    emit();
  }
  function announce(guide, index) {
    window.dispatchEvent(new CustomEvent("localapp:guide-step", {
      detail: { guideId: guide.id, index, target: guide.steps[index].target },
    }));
  }
  function move(index) {
    if (!run || !active || index < 0) return;
    if (index >= active.guide.steps.length) { stop(); return; }
    const guide = active.guide;
    announce(guide, index);
    run.moveTo(index);
  }
  const controller = {
    register(guide) {
      if (!guide || typeof guide.id !== "string" || !token.test(guide.id) ||
          !Array.isArray(guide.steps) || guide.steps.length < 1 || guide.steps.length > 30 ||
          (guides.size >= 24 && !guides.has(guide.id))) {
        throw new Error("引导需要有效 ID 和 1–30 个步骤");
      }
      const steps = Array.from(guide.steps, step => {
        if (!step || typeof step.target !== "string" || !token.test(step.target)) throw new Error("引导目标标记无效");
        return { target: step.target, title: text(step.title, 80), description: text(step.description, 1000) };
      });
      if (guide.categoryPath !== undefined && (!Array.isArray(guide.categoryPath) || guide.categoryPath.length > 12)) {
        throw new Error("引导目录路径需要是最多 12 项的数组");
      }
      const categoryPath = Array.from(guide.categoryPath ?? [], segment => text(segment, 80));
      guides.set(guide.id, { id: guide.id, title: text(guide.title, 80), categoryPath, steps });
      if (active?.guide.id === guide.id) stop();
      else emit();
      if (atHome()) {
        try {
          const pending = JSON.parse(sessionStorage.getItem(resumeKey) ?? "null");
          if (pending?.expires < Date.now() || pending?.id === guide.id) sessionStorage.removeItem(resumeKey);
          if (pending?.id === guide.id && pending.expires >= Date.now()) {
            const ticket = revision;
            queueMicrotask(() => {
              if (ticket === revision) void controller.start(guide.id);
            });
          }
        } catch { /* Storage can be disabled by the browser. */ }
      }
      return { success: true };
    },
    unregister(id) {
      guides.delete(id);
      if (active?.guide.id === id) stop();
      else emit();
      return { success: true };
    },
    async start(id, index = 0) {
      const guide = guides.get(id);
      if (!guide || !Number.isInteger(index) || index < 0 || index >= guide.steps.length) return;
      stop();
      if (!atHome()) {
        active = { guide, index: 0, status: "home-required" };
        emit();
        return;
      }
      const ticket = revision;
      try {
        const driver = await loadDriver();
        if (ticket !== revision || guides.get(id) !== guide || !root()) return;
        active = { guide, index, status: "waiting" };
        const instance = driver({
          steps: guide.steps.map(step => ({ element: () => scopedTarget(step) })),
          waitForElement: 1600,
          waitForRemovedElement: 1600,
          onWaitingForElement: (_element, _step, { index }) => update(instance, index, "waiting"),
          onElementMissing: (_element, _step, { index }) => update(instance, index, "missing"),
          onHighlighted: (element, _step, { index }) => {
            element?.scrollIntoView({ block: "nearest", inline: "nearest" });
            update(instance, index, element ? "ready" : "missing", element);
          },
          onElementReplaced: (element, _step, { index }) => update(instance, index, "ready", element),
          onDestroyed: () => { if (run === instance) stop(); },
        });
        run = instance;
        announce(guide, index);
        run.drive(index);
      } catch {
        if (ticket !== revision) return;
        active = { guide, index, status: "failed" };
        emit();
      }
    },
    goHome() {
      if (active?.status !== "home-required") return;
      if (atHome()) {
        void controller.start(active.guide.id);
        return;
      }
      try {
        sessionStorage.setItem(resumeKey, JSON.stringify({ id: active.guide.id, expires: Date.now() + 60_000 }));
      } catch { /* The user can select the guide again after navigation. */ }
      if (location.pathname === homePath && !location.search) {
        history.replaceState(history.state, "", homePath);
        location.reload();
      } else {
        location.assign(homePath);
      }
    },
    move,
    retry() {
      if (active?.status === "failed") return this.start(active.guide.id, active.index);
      if (active) move(active.index);
    },
    stop,
    clear() { guides.clear(); stop(); },
  };
  return controller;
}

export function guideGeometry(area, element, card) {
  const rect = area.getBoundingClientRect();
  const boundary = { left: Math.max(0, rect.left), top: Math.max(0, rect.top),
    right: Math.min(innerWidth, rect.right), bottom: Math.min(innerHeight, rect.bottom) };
  const { left, top, right, bottom } = boundary;
  if (right <= left || bottom <= top) return undefined;
  const target = element?.isConnected ? element.getBoundingClientRect() : undefined;
  const width = Math.min(340, right - left - 16);
  if (width <= 0) return undefined;
  let hole;
  if (target && target.right > left && target.left < right && target.bottom > top && target.top < bottom) {
    hole = { left: Math.max(left, target.left - 5), top: Math.max(top, target.top - 5),
      right: Math.min(right, target.right + 5), bottom: Math.min(bottom, target.bottom + 5) };
  }
  const rectangle = ({ left, top, right, bottom }) => `M ${left} ${top} H ${right} V ${bottom} H ${left} Z`;
  const available = Math.max(0, bottom - top - 16);
  const height = Math.min(available, card?.getBoundingClientRect().height || 180);
  const x = hole ? Math.max(left + 8, Math.min(hole.left, right - width - 8)) : (left + right - width) / 2;
  let y = (top + bottom - height) / 2;
  if (hole) {
    if (hole.bottom + 8 + height <= bottom - 8) y = hole.bottom + 8;
    else if (hole.top - 8 - height >= top + 8) y = hole.top - 8 - height;
    else y = bottom - height - 8;
  }
  return { path: rectangle(boundary) + (hole ? " " + rectangle(hole) : ""), hole, x, y, width, available };
}

// Follow scroll, resize and application layout shifts only while a guide is open.
export function watchGuideGeometry(area, element, card, render) {
  let frame;
  let last = "";
  function update() {
    const geometry = guideGeometry(area, element, card);
    const signature = JSON.stringify(geometry);
    if (last !== signature) { last = signature; render(geometry); }
    frame = requestAnimationFrame(update);
  }
  update();
  return () => cancelAnimationFrame(frame);
}
