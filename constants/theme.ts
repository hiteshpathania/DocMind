export const colors = {
  background: "#0B0F1A",
  surface: "#141B2D",
  surfaceElevated: "#1C2640",
  border: "#2A3555",
  primary: "#6C8CFF",
  primaryMuted: "#4A6BE0",
  accent: "#34D399",
  accentMuted: "#10B981",
  warning: "#FBBF24",
  error: "#F87171",
  text: "#F1F5F9",
  textSecondary: "#94A3B8",
  textMuted: "#64748B",
  userBubble: "#2563EB",
  assistantBubble: "#1C2640",
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
};

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  full: 999,
};

export const typography = {
  title: { fontSize: 28, fontWeight: "700" as const },
  heading: { fontSize: 20, fontWeight: "600" as const },
  body: { fontSize: 16, fontWeight: "400" as const },
  caption: { fontSize: 13, fontWeight: "400" as const },
  label: { fontSize: 12, fontWeight: "600" as const, letterSpacing: 0.5 },
};
