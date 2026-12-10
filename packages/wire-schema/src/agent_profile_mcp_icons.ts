export const MCP_ICON_SYMBOLS = [
  'book-open', 'layers', 'database', 'search', 'git-branch', 'presentation', 'sparkles', 'layout-grid',
  'terminal', 'globe', 'wrench', 'plug', 'users', 'message-square', 'file-text', 'cloud',
  'shield', 'cpu', 'bot', 'code-2', 'folder', 'calendar', 'mail', 'lock',
] as const;

export const MCP_ICON_COLORS = [
  "node-user",
  "node-response",
  "node-thinking",
  "node-plan",
  "node-tool",
  "node-intervention",
  "node-input-request",
  "node-system",
] as const;
export type Brand = { slug: string; title: string; hex: string };

function luminance(rgb: number[]) {
  return rgb
    .map((c) => {
      const n = c / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
}
export function brandColors(hex: string) {
  const rgb = (hex.replace("#", "").match(/.{2}/g) ?? ["80", "80", "80"]).map(
    (c) => parseInt(c, 16),
  );
  const l = luminance(rgb);
  if (l < 0.08)
    return {
      bg: "#18181b",
      fg: "#ffffff",
      darkBg: "#f4f4f5",
      darkFg: "#18181b",
    };
  if (l > 0.72)
    return {
      bg: "#18181b",
      fg: `#${hex.replace("#", "")}`,
      darkBg: "#18181b",
      darkFg: `#${hex.replace("#", "")}`,
    };
  const background = rgb.map((c) => c * 0.14 + 24 * 0.86);
  let corrected = rgb;
  for (let step = 0; step <= 100; step += 1) {
    corrected = rgb.map((c) => Math.round(c + ((255 - c) * step) / 100));
    if ((luminance(corrected) + 0.05) / (luminance(background) + 0.05) >= 4.5)
      break;
  }
  return {
    bg: `rgba(${rgb.join(", ")}, 0.14)`,
    fg: `#${hex.replace("#", "")}`,
    darkBg: `rgba(${rgb.join(", ")}, 0.14)`,
    darkFg: `rgba(${corrected.join(", ")}, 1)`,
  };
}


export function suggestBrands(brands: Brand[], id: string, name: string, url: string): Brand[] {
  let host = '';
  try { host = new URL(url).hostname.split('.')[0]; } catch {}
  const terms = [id, name, host].map(value => value.toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
  return brands.filter(item => terms.includes(item.slug)).slice(0, 3);
}

export function searchBrands(brands: Brand[], query: string): Brand[] {
  return brands.filter(item => `${item.title} ${item.slug}`.toLowerCase().includes(query.toLowerCase())).slice(0, 18);
}
