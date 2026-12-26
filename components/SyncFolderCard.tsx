import { Ionicons } from "@expo/vector-icons";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { colors, radius, spacing } from "@/constants/theme";
import { SyncFolder } from "@/constants/types";
import { formatRelativeTime, getReadableFolderPathFallback } from "@/utils/folderDisplay";

const statusConfig: Record<
  SyncFolder["status"],
  { icon: keyof typeof Ionicons.glyphMap; color: string; label: string }
> = {
  synced: { icon: "checkmark-circle", color: colors.accent, label: "Synced" },
  syncing: { icon: "sync", color: colors.primary, label: "Scanning" },
  pending: { icon: "time", color: colors.textMuted, label: "Pending" },
  error: { icon: "alert-circle", color: colors.error, label: "Error" },
  revoked: { icon: "lock-closed", color: colors.warning, label: "Revoked" },
};

interface SyncFolderCardProps {
  folder: SyncFolder;
  isScanning?: boolean;
  onRescan?: () => void;
  onRemove?: () => void;
}

export function SyncFolderCard({
  folder,
  isScanning = false,
  onRescan,
  onRemove,
}: SyncFolderCardProps) {
  const status = statusConfig[isScanning ? "syncing" : folder.status] || statusConfig.pending;
  const displayPath = getReadableFolderPathFallback(folder.path);
  const lastSyncLabel = formatRelativeTime(folder.lastSynced);

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <View style={styles.left}>
          <View style={[styles.iconWrap, { backgroundColor: `${status.color}18` }]}>
            <Ionicons name="folder-open" size={20} color={status.color} />
          </View>
          <View style={styles.info}>
            <Text style={styles.name} numberOfLines={1}>
              {folder.name}
            </Text>
            <Text style={styles.path} numberOfLines={1}>
              {displayPath}
            </Text>
            <Text style={styles.meta}>
              {folder.fileCount} files
              {typeof folder.subfolderCount === "number" && folder.subfolderCount > 0
                ? ` • ${folder.subfolderCount} subfolders`
                : ""}
              {` • ${lastSyncLabel}`}
            </Text>
          </View>
        </View>
        <View style={[styles.badge, { backgroundColor: `${status.color}18` }]}>
          {isScanning ? (
            <ActivityIndicator size="small" color={status.color} />
          ) : (
            <Ionicons name={status.icon} size={14} color={status.color} />
          )}
          <Text style={[styles.badgeText, { color: status.color }]}>{status.label}</Text>
        </View>
      </View>

      <View style={styles.permissionRow}>
        <Ionicons
          name={folder.permissionGranted ? "shield-checkmark-outline" : "shield-outline"}
          size={13}
          color={folder.permissionGranted ? colors.accent : colors.warning}
        />
        <Text
          style={[
            styles.permissionText,
            { color: folder.permissionGranted ? colors.accent : colors.warning },
          ]}
        >
          {folder.permissionGranted
            ? folder.recursive !== false
              ? "Permitted • Recursive scan enabled"
              : "Permitted • Batch selected"
            : "Permission revoked"}
        </Text>
        {typeof folder.skippedCount === "number" && folder.skippedCount > 0 && (
          <Text style={styles.skippedText}>• {folder.skippedCount} skipped</Text>
        )}
      </View>

      {folder.errorMessage ? (
        <View style={styles.errorBox}>
          <Ionicons name="warning-outline" size={14} color={colors.error} />
          <Text style={styles.errorText} numberOfLines={2}>
            {folder.errorMessage}
          </Text>
        </View>
      ) : null}

      {(onRescan || onRemove) && (
        <View style={styles.actionsRow}>
          {onRescan && (
            <Pressable
              style={({ pressed }) => [
                styles.actionBtn,
                pressed && styles.pressed,
                isScanning && styles.disabled,
              ]}
              onPress={onRescan}
              disabled={isScanning}
            >
              <Ionicons name="refresh" size={14} color={colors.primary} />
              <Text style={[styles.actionText, { color: colors.primary }]}>
                {isScanning ? "Scanning..." : "Re-scan"}
              </Text>
            </Pressable>
          )}
          {onRemove && (
            <Pressable
              style={({ pressed }) => [
                styles.actionBtn,
                styles.removeBtn,
                pressed && styles.pressed,
                isScanning && styles.disabled,
              ]}
              onPress={onRemove}
              disabled={isScanning}
            >
              <Ionicons name="trash-outline" size={14} color={colors.error} />
              <Text style={[styles.actionText, { color: colors.error }]}>Remove</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.sm,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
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
  permissionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexWrap: "wrap",
  },
  permissionText: {
    fontSize: 11,
    fontWeight: "500",
  },
  skippedText: {
    fontSize: 11,
    color: colors.textMuted,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: `${colors.error}14`,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
  },
  errorText: {
    color: colors.error,
    fontSize: 11,
    flex: 1,
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingTop: spacing.xs + 2,
    borderTopWidth: 1,
    borderTopColor: `${colors.border}66`,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  removeBtn: {
    borderColor: `${colors.error}33`,
  },
  actionText: {
    fontSize: 12,
    fontWeight: "600",
  },
  pressed: {
    opacity: 0.75,
  },
  disabled: {
    opacity: 0.5,
  },
});
