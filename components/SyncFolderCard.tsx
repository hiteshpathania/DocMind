import { Ionicons } from "@expo/vector-icons";
import { StyleSheet, Text, View } from "react-native";
import { colors, radius, spacing } from "@/constants/theme";
import { SyncFolder } from "@/constants/types";

const statusConfig: Record<
  SyncFolder["status"],
  { icon: keyof typeof Ionicons.glyphMap; color: string; label: string }
> = {
  synced: { icon: "checkmark-circle", color: colors.accent, label: "Synced" },
  syncing: { icon: "sync", color: colors.primary, label: "Syncing" },
  pending: { icon: "time", color: colors.textMuted, label: "Pending" },
  error: { icon: "alert-circle", color: colors.error, label: "Error" },
};

interface SyncFolderCardProps {
  folder: SyncFolder;
}

export function SyncFolderCard({ folder }: SyncFolderCardProps) {
  const status = statusConfig[folder.status];

  return (
    <View style={styles.card}>
      <View style={styles.left}>
        <View style={[styles.iconWrap, { backgroundColor: `${status.color}18` }]}>
          <Ionicons name="folder" size={20} color={status.color} />
        </View>
        <View style={styles.info}>
          <Text style={styles.name}>{folder.name}</Text>
          <Text style={styles.path} numberOfLines={1}>
            {folder.path}
          </Text>
          <Text style={styles.meta}>
            {folder.fileCount} files • {folder.lastSynced}
          </Text>
        </View>
      </View>
      <View style={[styles.badge, { backgroundColor: `${status.color}18` }]}>
        <Ionicons name={status.icon} size={14} color={status.color} />
        <Text style={[styles.badgeText, { color: status.color }]}>{status.label}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.sm,
  },
  left: {
    flex: 1,
    flexDirection: "row",
    gap: spacing.md,
    alignItems: "center",
  },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  info: {
    flex: 1,
    gap: 2,
  },
  name: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  path: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
  },
  meta: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.full,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
});
