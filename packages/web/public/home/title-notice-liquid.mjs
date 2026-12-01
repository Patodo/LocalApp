const motions = new WeakMap();
const openingMs = 440;
const simulationRate = 620 / openingMs;
let ribbonId = 0;

export function stopTitleNoticeLiquid(panel) {
  motions.get(panel)?.();
  motions.delete(panel);
}

function curve(points, i) {
  const count = points.length;
  const [x, y] = points[i];
  const [px, py] = points[(i + count - 1) % count];
  const [nx, ny] = points[(i + 1) % count];
  const [ax, ay] = points[(i + 2) % count];
  const tension = .12;
  return [[x + (nx - px) * tension, y + (ny - py) * tension],
    [nx - (ax - x) * tension, ny - (ay - y) * tension], [nx, ny]];
}

function outline(points) {
  return `M ${points[0].join(" ")} ${points.map((_, i) => `C ${curve(points, i).map(point => point.join(" ")).join(", ")}`).join(" ")} Z`;
}

function splitCurve(points, index, t) {
  const [a, b, end] = curve(points, index);
  const mix = (left, right) => left.map((value, i) => value + (right[i] - value) * t);
  const first = mix(points[index], a);
  const middle = mix(a, b);
  const last = mix(b, end);
  const left = mix(first, middle);
  const right = mix(middle, last);
  const split = mix(left, right);
  return { split, before: [first, left, split], after: [right, last, end] };
}

function cubic(segment) {
  return `C ${segment.map(point => point.join(" ")).join(", ")}`;
}

// Track the moving boundary as particles. The bottom absorbs downward velocity;
// after contact, pressure redistributes the boundary into the membrane.
function createFluidBoundary(initial, originX, originY) {
  const step = 1 / 120;
  const particles = initial.map(([x, y]) => ({ x, y, vx: 0, vy: 0, offset: x - originX }));
  let clock = 0;
  let previousTime = 0;
  let budget = 0;
  let contact = null;
  return (elapsed, floor, walls) => {
    const gravity = (floor - originY) * 25;
    budget += Math.min(.05, elapsed - previousTime);
    previousTime = elapsed;
    while (budget >= step) {
      budget -= step;
      clock += step;
      for (const [i, p] of particles.entries()) {
        const [wallX, wallY] = walls[i];
        if (contact === null) {
          const targetX = originX + p.offset * .49;
          p.vx += ((targetX - p.x) * 140 - p.vx * 20) * step;
          const depth = (1 - Math.cos(i * Math.PI / 6)) / 2;
          p.vy += (gravity * (.16 + depth * .84) - p.vy * 1.15) * step;
        } else {
          const pressure = Math.min(1, (clock - contact) * 15);
          p.vx += ((wallX - p.x) * 225 * pressure - p.vx * 30) * step;
          p.vy += ((wallY - p.y) * 225 * pressure - p.vy * 30) * step;
        }
        p.x += p.vx * step;
        p.y += p.vy * step;
        if (p.y >= floor) {
          p.y = floor;
          p.vy = 0;
        }
      }
      if (contact === null && particles[6].y >= floor) contact = clock;
    }
    return {
      points: particles.map(({x, y}) => [x, y]),
      pressure: contact === null ? 0 : Math.min(1, (clock - contact) * 4),
    };
  };
}

// The opening drop and the resting panel share the same animated surface.
const expressions = {
  info: { mouth: "M -2 4 C -2 1 2 1 2 4 C 2 7 -2 7 -2 4 Z", brows: "M -9 -4 Q -6 -7 -3 -4 M 4 -5 Q 6 -6.5 8 -5", eyes: 3.0 },
  success: { mouth: "M -4 3 Q 0 8 4 3", brows: "M -9 -4 Q -6 -7 -3 -4 M 3 -4 Q 6 -7 9 -4", eyes: 2.55 },
  warning: { mouth: "M -3 5.6 Q 0 2.2 3 5.6", brows: "M -9 -4 L -3 -6.2 M 3 -6.2 L 9 -4", eyes: 2.9 },
  error: { mouth: "M -3.8 5.6 Q -2 2.2 0 4 Q 2 2.2 3.8 5.6", brows: "M -9 -3.8 L -3 -7 M 3 -7 L 9 -3.8", eyes: 3.4 },
};

export function animateTitleNoticeLiquid(anchor, panel, content, level = "info") {
  stopTitleNoticeLiquid(panel);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const from = anchor.getBoundingClientRect();
  const to = panel.getBoundingClientRect();
  if (!from.width || !to.width || !to.height) return;

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const surface = document.createElementNS(ns, "path");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-notice-liquid", "");
  Object.assign(svg.style, {
    position: "absolute", inset: "0", width: "100%", height: "100%",
    pointerEvents: "none", overflow: "visible", zIndex: "-1",
  });
  const computed = getComputedStyle(panel);
  const accent = getComputedStyle(anchor);
  const ribbon = anchor.closest("nav, header")?.querySelector("[data-localapp-notice-ribbon]")
    ?? anchor.closest("[data-localapp-notice-ribbon]");
  const ribbonY = (ribbon?.getBoundingClientRect().bottom ?? from.bottom + 6) - to.top - 1.5;
  const defs = document.createElementNS(ns, "defs");
  const band = document.createElementNS(ns, "linearGradient");
  band.id = `localapp-notice-ribbon-${++ribbonId}`;
  band.setAttribute("gradientUnits", "userSpaceOnUse");
  band.setAttribute("x1", String(-to.left));
  band.setAttribute("x2", String(innerWidth - to.left));
  for (const [offset, color] of [
    ["0%", "var(--color-indigo-500, #6366f1)"],
    ["50%", "var(--color-fuchsia-500, #d946ef)"],
    ["100%", "var(--color-orange-400, #fb923c)"],
  ]) {
    const stop = document.createElementNS(ns, "stop");
    stop.setAttribute("offset", offset);
    stop.style.stopColor = color;
    band.append(stop);
  }
  defs.append(band);
  const vessel = document.createElementNS(ns, "clipPath");
  vessel.id = `${band.id}-vessel`;
  const vesselShape = document.createElementNS(ns, "path");
  vessel.append(vesselShape);
  defs.append(vessel);
  const strand = document.createElementNS(ns, "path");
  strand.setAttribute("data-notice-tether", "");
  strand.setAttribute("fill", "none");
  strand.setAttribute("stroke", `url(#${band.id})`);
  strand.setAttribute("stroke-width", "3");
  strand.setAttribute("stroke-linecap", "round");
  surface.setAttribute("data-notice-fluid", "");
  surface.style.filter = "drop-shadow(0 8px 12px rgb(15 23 42 / .16))";

  const gel = document.createElementNS(ns, "linearGradient");
  gel.id = `${band.id}-gel`;
  gel.setAttribute("x2", "18%");
  gel.setAttribute("y2", "100%");
  const gelStops = [
    [0, "color-mix(in srgb, white 15%, " + computed.backgroundColor + ")"],
    [.16, `color-mix(in srgb, ${computed.backgroundColor} 93%, ${accent.color})`],
    [.63, `color-mix(in srgb, ${computed.backgroundColor} 89%, ${accent.color})`],
    [1, `color-mix(in srgb, ${computed.backgroundColor} 77%, ${accent.color})`],
  ].map(([offset, color]) => {
    const stop = document.createElementNS(ns, "stop");
    stop.setAttribute("offset", String(offset));
    gel.append(stop);
    return { stop, color };
  });
  defs.append(gel);
  surface.style.fill = `url(#${gel.id})`;
  for (const { stop } of gelStops) stop.style.stopColor = accent.backgroundColor;
  const face = document.createElementNS(ns, "g");
  face.setAttribute("data-slime-face", level);
  const expression = expressions[level];
  face.setAttribute("fill", accent.color);
  const eyes = [-6, 6].map(cx => {
    const eye = document.createElementNS(ns, "ellipse");
    eye.setAttribute("cx", String(cx));
    eye.setAttribute("rx", "2");
    face.append(eye);
    return eye;
  });
  for (const path of [expression.brows, expression.mouth]) {
    const feature = document.createElementNS(ns, "path");
    feature.setAttribute("d", path);
    feature.setAttribute("fill", "none");
    feature.setAttribute("stroke", accent.color);
    feature.setAttribute("stroke-width", "1.25");
    feature.setAttribute("stroke-linecap", "round");
    face.append(feature);
  }
  const shine = document.createElementNS(ns, "path");
  shine.setAttribute("fill", "none");
  shine.setAttribute("stroke", "white");
  shine.setAttribute("stroke-opacity", ".62");
  shine.setAttribute("stroke-width", "1.75");
  shine.setAttribute("stroke-linecap", "round");
  svg.append(defs, surface, strand, shine, face);
  const previous = panel.style.cssText;
  const oldRibbon = ribbon?.style.cssText;
  if (ribbon?.tagName === "HEADER") {
    ribbon.style.borderImageSource = "none";
    ribbon.style.borderBottomColor = "transparent";
  } else if (ribbon) {
    ribbon.style.visibility = "hidden";
  }
  Object.assign(panel.style, { isolation: "isolate", background: "transparent", borderColor: "transparent", boxShadow: "none" });
  panel.prepend(svg);

  const contents = Array.from(content);
  const conceal = contents.map(element => {
    const effect = element.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: "both" });
    effect.pause();
    return effect;
  });
  let revealed = false;
  let reveal = [];
  let frameId = 0;
  const stop = () => {
    cancelAnimationFrame(frameId);
    svg.remove();
    panel.style.cssText = previous;
    if (ribbon && oldRibbon !== undefined) ribbon.style.cssText = oldRibbon;
    for (const animation of [...conceal, ...reveal]) animation.cancel();
  };
  motions.set(panel, stop);

  const originX = from.left - to.left + from.width / 2;
  const originY = from.top - to.top + from.height / 2;
  const half = from.width / 2;
  const cx = to.width / 2;
  const w = to.width;
  let h = to.height;
  const timeStart = performance.now();

  let tint = 0;
  let fluid;
  function draw(now) {
    if (!panel.isConnected || !svg.isConnected) { stopTitleNoticeLiquid(panel); return; }
    const ms = now - timeStart;
    h = panel.offsetHeight;
    const wave = (phase) => Math.sin(ms / 570 + phase);
    const open = Math.min(1, ms / openingMs);
    const ripple = Math.min(1, Math.max(0, (open - 0.65) / 0.35));
    const resting = [
      [cx, -14 + ripple * wave(0) * 5],
      [w - 36, 2 + ripple * wave(1.1) * 4],
      [w - 5, 24 + ripple * wave(2.2) * 5],
      [w + ripple * wave(2.8) * 4, h * 0.57],
      [w - 8, h - 16 + ripple * wave(3.4) * 3],
      [w - 34, h],
      [cx, h],
      [34, h],
      [7, h - 19 + ripple * wave(6) * 4],
      [ripple * wave(6.7) * 4, h * 0.54],
      [6, 22 + ripple * wave(7.3) * 5],
      [36, 1 + ripple * wave(8) * 4],
    ];
    const pill = [
      [originX, originY - 13], [originX + half * .8, originY - 13],
      [originX + half, originY - 8], [originX + half, originY + 7],
      [originX + half * .8, originY + 13], [originX + half * .35, originY + 13],
      [originX, originY + 13], [originX - half * .35, originY + 13],
      [originX - half * .8, originY + 13], [originX - half, originY + 7],
      [originX - half, originY - 8], [originX - half * .8, originY - 13],
    ];
    fluid ??= createFluidBoundary(pill, originX, originY);
    const { points, pressure } = fluid(ms * simulationRate / 1000, h, resting);
    if (!revealed && pressure > .64 && points[3][0] - points[9][0] >= w * .83) {
      revealed = true;
      for (const animation of conceal) animation.cancel();
      reveal = contents.map(element => element.animate(
        [{ opacity: 0 }, { opacity: 1 }], { duration: 100, easing: "ease-out" },
      ));
    }
    if (tint < 100) {
      tint = Math.min(100, open * 200);
      for (const { stop, color } of gelStops) {
        stop.style.stopColor = `color-mix(in srgb, ${accent.backgroundColor}, ${color} ${tint}%)`;
      }
    }
    const spread = pressure;
    const ease = spread * spread * (3 - 2 * spread);
    const tide = ribbonY + 3 + wave(1.2) * 2;
    const water = [
      [cx, tide - 6], [w * .83, tide + 4 + wave(2.2) * 3], [w + 55, tide + 19],
      [w + 57, h * .45], [w + 61, h + 16], [w * .82, h + 25],
      [cx, h + 27], [w * .18, h + 25], [-61, h + 16],
      [-57, h * .45], [-55, tide + 19], [w * .17, tide + 4 + wave(0) * 3],
    ];
    const liquid = points.map(([x, y], i) => [x + (water[i][0] - x) * ease, y + (water[i][1] - y) * ease]);
    surface.setAttribute("d", outline(liquid));
    const leftEdge = -to.left;
    const rightEdge = innerWidth - to.left;
    if (Math.max(...points.map(([, y]) => y)) <= ribbonY) {
      strand.setAttribute("d", `M ${rightEdge} ${ribbonY} H ${leftEdge}`);
    } else {
      // Once the drop reaches the band, its lower contour determines the depth.
      const film = points.map(([x, y]) => [x, Math.max(ribbonY, y)]);
      const right = splitCurve(film, 2, .40);
      const left = splitCurve(film, 9, .59);
      const [rightX, rightY] = right.split;
      const [leftX, leftY] = left.split;
      const [rightControlX, rightControlY] = right.after[0];
      const [leftControlX, leftControlY] = left.before[1];
      const leftEntry = Math.max(leftEdge, Math.min(-34, ...film.map(([x]) => x - 20)));
      const rightEntry = Math.min(rightEdge, Math.max(w + 34, ...film.map(([x]) => x + 20)));
      const leftTurn = Math.min(leftX, leftEntry + (leftX - leftEntry) * .45);
      const rightTurn = Math.max(rightX, rightEntry + (rightX - rightEntry) * .45);
      const membrane = [
        `C ${rightTurn} ${ribbonY}, ${Math.min(rightEntry, Math.max(rightX, 2 * rightX - rightControlX))} ${Math.max(ribbonY, 2 * rightY - rightControlY)}, ${rightX} ${rightY}`,
        cubic(right.after),
        ...[3, 4, 5, 6, 7, 8].map(index => cubic(curve(film, index))),
        cubic(left.before),
        `C ${Math.max(leftEntry, Math.min(leftX, 2 * leftX - leftControlX))} ${Math.max(ribbonY, 2 * leftY - leftControlY)}, ${leftTurn} ${ribbonY}, ${leftEntry} ${ribbonY}`,
      ].join(" ");
      strand.setAttribute("d", `M ${rightEdge} ${ribbonY} H ${rightEntry} ${membrane} H ${leftEdge}`);
      if (spread > 0) {
        vesselShape.setAttribute("d", `M ${rightEntry} ${ribbonY} ${membrane} V ${ribbonY - 24} H ${rightEntry} Z`);
        surface.setAttribute("clip-path", `url(#${vessel.id})`);
      }
    }
    const idle = Math.max(0, ms - openingMs);
    const blink = Math.max(0, 1 - Math.abs((idle % 2800) - 1550) / 105);
    const travel = Math.sin(Math.PI * open) * .86;
    const faceX = points[0][0] + (cx - points[0][0]) * travel;
    const fallingFace = Math.min(tide + 9, points[0][1] + 8);
    const faceY = fallingFace + (tide + 9 - fallingFace) * ease;
    face.setAttribute("transform", `translate(${faceX} ${faceY}) rotate(${wave(2) * 5 * ripple}) scale(1.45)`);
    for (const eye of eyes) eye.setAttribute("ry", String(expression.eyes * (1 - blink * .9)));
    const [lightX, lightY] = liquid[11];
    const [otherX, otherY] = liquid[1];
    const gloss = Math.min(1, Math.max(0, (open - .65) / .35));
    shine.setAttribute("d", `M ${lightX - 9} ${lightY + 10} Q ${lightX - 3} ${lightY + 4} ${lightX + 9 + w * .10 * gloss} ${lightY + 4 - gloss * 4} `
      + `M ${otherX - w * .16 * gloss} ${otherY + 3 - gloss * 7} Q ${otherX - 10} ${otherY + 7} ${otherX + 11} ${otherY + 9}`);
    frameId = requestAnimationFrame(draw);
  }
  draw(timeStart);
}
