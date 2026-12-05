const palette = [
  "#2856a8", "#bbdfed", "#923b71", "#f4bd93", "#176c5b", "#ddd0fa",
  "#854420", "#f6dc88", "#6442a0", "#b8e4c7", "#a4374d", "#d1dcff",
  "#3e6470", "#e9bdde", "#4b6331", "#ffc4ba", "#874c93", "#c5e5e2",
  "#405086", "#d8e6a4", "#8a4b58", "#fbd7ae", "#107365", "#e1cef4",
  "#58496a", "#d7eff8",
];

/** @param {string} value */
function monogramLetter(value) {
  const initial = Array.from(value.trim())[0] ?? "?";
  const letter = Array.from(initial.toUpperCase())[0];
  const codePoint = letter.codePointAt(0) ?? 0;
  const background = palette[codePoint % palette.length];
  const channels = [1, 3, 5].map(index => {
    const channel = parseInt(background.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  const foreground = luminance > Math.sqrt(0.0525) - 0.05 ? "#000" : "#fff";
  const glyph = codePoint < 32 || codePoint === 0xfffe || codePoint === 0xffff
    || (codePoint >= 0xd800 && codePoint <= 0xdfff) ? "?" : `&#${codePoint};`;
  const tint = [1, 3, 5].map(index => {
    const channel = parseInt(background.slice(index, index + 2), 16);
    const base = foreground === "#fff" ? 255 : 0;
    return Math.round(base + (channel - base) * 0.20).toString(16).padStart(2, "0");
  }).join("");
  return { background, foreground, tint: `#${tint}`, glyph };
}

/** @param {string} name */
function applicationPageIcon(name, owner = "") {
  const author = monogramLetter(owner);
  const app = monogramLetter(name);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <defs>
    <linearGradient id="bg" x2="0" y2="1">
      <stop offset="40%" stop-color="${author.background}"/><stop offset="60%" stop-color="${app.background}"/>
    </linearGradient>
    <linearGradient id="author" x2="0" y2="1">
      <stop stop-color="${author.foreground}"/><stop offset="100%" stop-color="${author.tint}"/>
    </linearGradient>
    <linearGradient id="app" x2="0" y2="1">
      <stop stop-color="${app.foreground}"/><stop offset="100%" stop-color="${app.tint}"/>
    </linearGradient>
  </defs>
  <rect width="32" height="32" rx="7" fill="url(#bg)"/>
  <g text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="700"
    stroke-width="1.2" stroke-linejoin="round" paint-order="stroke">
    <text x="9" y="21.5" fill="url(#author)" stroke="${author.background}">${author.glyph}</text>
    <text x="23" y="21.5" fill="url(#app)" stroke="${app.background}">${app.glyph}</text>
  </g>
</svg>`;
}

module.exports = { applicationPageIcon };
