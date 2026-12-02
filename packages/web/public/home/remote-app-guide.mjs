import { createGuideController, visibleGuideRows, watchGuideGeometry } from "./app-guide.mjs";

const html = (tag, label) => {
  const element = document.createElement(tag);
  if (label) element.textContent = label;
  return element;
};
const svgElement = (tag) => document.createElementNS("http://www.w3.org/2000/svg", tag);

export function mountRemoteAppGuides(root, slot) {
  const homePath = location.pathname;
  const trigger = html("button", "使用引导");
  trigger.type = "button";
  trigger.setAttribute("aria-label", "使用引导");
  trigger.setAttribute("data-localapp-guide-menu", "");
  trigger.setAttribute("popovertarget", "remote-app-guide-menu");
  const menu = html("div");
  menu.id = "remote-app-guide-menu";
  menu.setAttribute("data-localapp-guide-topics", "");
  menu.popover = "manual";
  slot.append(trigger, menu);
  menu.addEventListener("beforetoggle", event => {
    if (event.newState === "open") menu.style.right = Math.max(8, innerWidth - trigger.getBoundingClientRect().right) + "px";
  });

  const overlay = svgElement("svg");
  overlay.setAttribute("aria-hidden", "true");
  overlay.setAttribute("data-localapp-guide-overlay", "");
  const shade = svgElement("path");
  shade.setAttribute("fill", "rgba(15,23,42,.52)");
  shade.setAttribute("fill-rule", "evenodd");
  const highlight = svgElement("rect");
  highlight.setAttribute("fill", "none");
  highlight.setAttribute("stroke", "#a5b4fc");
  highlight.setAttribute("stroke-width", "2");
  highlight.setAttribute("rx", "5");
  overlay.append(shade, highlight);
  const card = html("section");
  card.setAttribute("data-localapp-guide-card", "");
  card.setAttribute("role", "dialog");
  document.body.append(overlay, card);
  let unwatch;

  function button(label, action, disabled = false) {
    const element = html("button", label);
    element.type = "button";
    element.disabled = disabled;
    element.addEventListener("click", action);
    return element;
  }
  function exit() {
    controller.stop();
    trigger.focus();
  }
  const expanded = new Set();
  function renderMenu(guides, active) {
    const focusedKey = menu.contains(document.activeElement) ? document.activeElement.dataset.guideRow : undefined;
    const scroll = menu.scrollTop;
    const rows = visibleGuideRows(guides, expanded).map(({ folder, guide, key, depth, open }) => {
      const entry = button("", () => {
        if (guide) {
          void controller.start(guide.id);
        } else {
          if (open) expanded.delete(key);
          else expanded.add(key);
          renderMenu(guides, active);
        }
      });
      entry.dataset.guideRow = key;
      entry.style.paddingInlineStart = `${10 + Math.min(depth, 7) * 14}px`;
      if (folder !== undefined) {
        entry.dataset.guideFolder = "";
        entry.setAttribute("aria-expanded", String(open));
        const arrow = icon("m9 18 6-6-6-6");
        arrow.dataset.guideChevron = "";
        entry.append(arrow, icon(open
          ? "m6 14 1.5-3a2 2 0 0 1 1.8-1H21a1 1 0 0 1 1 1.3l-2.2 6.9a2 2 0 0 1-1.9 1.4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2"
          : "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2z"), html("span", folder));
      } else {
        const spacer = html("span");
        spacer.dataset.guideSpacer = "";
        spacer.setAttribute("aria-hidden", "true");
        entry.append(spacer, icon("M12 7v14M3 18V5a5 5 0 0 1 5-1l4 2 4-2a5 5 0 0 1 5 1v13a5 5 0 0 0-5-1l-4 2-4-2a5 5 0 0 0-5 1Z"), html("span", guide.title));
        if (active?.guide.id === guide.id) {
          entry.setAttribute("aria-current", "true");
          entry.append(icon("m20 6-11 11-5-5"));
        }
      }
      return entry;
    });
    menu.replaceChildren(...rows);
    if (active) {
      if (active.status === "home-required") {
        const prompt = html("p", "请回到应用首页开始引导。");
        prompt.dataset.guideHomePrompt = "";
        prompt.setAttribute("role", "status");
        menu.append(prompt, button("回到首页", controller.goHome));
      }
      const quit = button("退出引导", exit);
      quit.dataset.guideExit = "";
      menu.append(quit);
    }
    menu.scrollTop = scroll;
    rows.find(entry => entry.dataset.guideRow === focusedKey)?.focus({ preventScroll: true });
  }
  function icon(path) {
    const svg = svgElement("svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const shape = svgElement("path");
    shape.setAttribute("d", path);
    svg.append(shape);
    return svg;
  }
  let menuView;
  menu.addEventListener("beforetoggle", event => {
    if (event.newState === "open" && menuView) {
      renderMenu(menuView.guides, menuView.active);
    }
  });
  function render({ guides, active }) {
    menuView = { guides, active };
    slot.hidden = !guides.length;
    if (menu.matches(":popover-open")) renderMenu(guides, active);
    const running = active && active.status !== "home-required";
    trigger.textContent = running ? `${active.guide.title} ${active.index + 1}/${active.guide.steps.length}` : "使用引导";
    unwatch?.();
    overlay.style.display = card.style.display = running ? "" : "none";
    if (!running) return;

    const step = active.guide.steps[active.index];
    const total = active.guide.steps.length;
    card.setAttribute("aria-label", step.title);
    card.replaceChildren(html("small", `${active.index + 1} / ${total}`), html("h2", step.title), html("p", step.description));
    const unavailable = active.status === "missing" || active.status === "failed";
    if (active.status === "waiting" || unavailable) {
      const note = html("small", active.status === "waiting" ? "正在定位页面元素…" :
        active.status === "failed" ? "引导加载失败" : "当前页面找不到这个元素");
      note.setAttribute("role", "status");
      card.append(note);
    }
    const actions = html("footer");
    const last = active.index === total - 1;
    actions.append(button("退出", exit), button("上一步", () => controller.move(active.index - 1), active.index === 0));
    if (unavailable) actions.append(button("重试", () => void controller.retry()));
    actions.append(button(last ? "完成" : unavailable ? "跳过" : "下一步",
      last ? exit : () => controller.move(active.index + 1), active.status === "waiting"));
    card.append(actions);
    unwatch = watchGuideGeometry(root, active.element, card, (geometry) => {
      if (!geometry) return;
      const { path, hole, x, y, width, available } = geometry;
      shade.setAttribute("d", path);
      highlight.style.display = hole ? "" : "none";
      if (hole) {
        for (const [key, value] of Object.entries({ x: hole.left, y: hole.top, width: hole.right - hole.left, height: hole.bottom - hole.top })) {
          highlight.setAttribute(key, String(value));
        }
      }
      Object.assign(card.style, { left: x + "px", top: y + "px", width: width + "px", maxHeight: available + "px" });
    });
  }

  const controller = createGuideController({
    homePath,
    root: () => root,
    loadDriver: async () => (await import("./driver-headless.mjs")).driver,
    change: render,
  });
  const listeners = new AbortController();
  const escape = (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (menu.matches(":popover-open")) {
      const restoreFocus = menu.contains(document.activeElement);
      menu.hidePopover();
      if (restoreFocus) trigger.focus();
    } else if (card.style.display !== "none") {
      exit();
    }
  };
  document.addEventListener("keydown", escape);
  render({ guides: [] });
  return {
    register: controller.register,
    unregister: controller.unregister,
    stop: controller.stop,
    onStep(listener) {
      const handle = (event) => listener(event.detail);
      window.addEventListener("localapp:guide-step", handle, { signal: listeners.signal });
      return () => window.removeEventListener("localapp:guide-step", handle);
    },
    dispose() {
      listeners.abort();
      controller.clear();
      unwatch?.();
      document.removeEventListener("keydown", escape);
      overlay.remove();
      card.remove();
      slot.replaceChildren();
    },
  };
}
