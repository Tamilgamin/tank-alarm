const colors = {
  primary: "#0A84FF",
  primaryDark: "#0066CC",
  background: "#0C1B2A",
  backgroundCard: "#142638",
  backgroundCardLight: "#1A3048",
  surface: "#1E3A54",
  text: "#FFFFFF",
  textSecondary: "#8EA8C3",
  textMuted: "#5A7A9A",
  statusLow: "#FF453A",
  statusOk: "#30D158",
  statusFull: "#0A84FF",
  accent: "#64D2FF",
  warning: "#FFD60A",
  danger: "#FF453A",
  border: "#1E3A54",
  offline: "#FF6B6B",
};

export default {
  light: {
    ...colors,
    tint: colors.primary,
    tabIconDefault: colors.textMuted,
    tabIconSelected: colors.primary,
  },
};
