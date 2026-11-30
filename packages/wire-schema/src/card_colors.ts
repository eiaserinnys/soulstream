export const CARD_COLOR_KEYS = ["yellow", "pink", "mint", "blue", "lavender"] as const;

export type CardColor = (typeof CARD_COLOR_KEYS)[number];

export const CARD_COLORS = {
  yellow: { hex: "#fff7c6" },
  pink: { hex: "#ffede8" },
  mint: { hex: "#e5f4e8" },
  blue: { hex: "#e8f0fa" },
  lavender: { hex: "#eee8f6" },
} as const satisfies Record<CardColor, { hex: string }>;
