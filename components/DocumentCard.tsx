import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, radius, spacing } from "@/constants/theme";
import { DocumentItem } from "@/constants/types";

const typeIcons: Record<DocumentItem["type"], keyof typeof Ionicons.glyphMap> = {
  pdf: "document-text",
  image: "image",
  docx: "document",
  xlsx: "grid",
  csv: "stats-chart",
  json: "code-slash",
  txt: "reader",
  other: "folder-open",
};

const typeColors: Record<DocumentItem["type"], string> = {
  pdf: "#F87171",
  image: "#34D399",
  docx: "#6C8CFF",
  xlsx: "#34D399",
  csv: "#22D3EE",
  json: "#FBBF24",
  txt: "#94A3B8",
  other: "#64748B",
};

interface DocumentCardProps {
  document: DocumentItem;
  compact?: boolean;
  onOpen?: () => void;
  onDownload?: () => void;
  onDelete?: () => void;
}

export function DocumentCard({
  document,
  compact = false,
  onOpen,
  onDownload,
  onDelete,
}: DocumentCardProps) {
  const rel = document.relativePath || "";
  const parentRel = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  const directoryLabel =
    document.directory || (parentRel ? `${document.folder}/${parentRel}` : document.folder);
  const displayTags = (document.matchedKeywords && document.matchedKeywords.length > 0
    ? document.matchedKeywords
    : document.tags || []
  ).slice(0, 4);

  return (
    <View style={[styles.card, compact && styles.cardCompact]}>
      <View style={styles.mainRow}>
        <View style={[styles.iconWrap, { backgroundColor: `${typeColors[document.type]}22` }]}>
          <Ionicons name={typeIcons[document.type]} size={22} color={typeColors[document.type]} />
        </View>
        <View style={styles.content}>
          <Text style={styles.name} numberOfLines={1}>
            {document.name}
          </Text>
          {!compact && (
            <Text style={styles.summary} numberOfLines={2}>
              {document.matchedSnippet || document.summary}
            </Text>
          )}
          <View style={styles.meta}>
            <Text style={[styles.metaText, styles.pathText]} numberOfLines={1}>
              {directoryLabel}
            </Text>
            <Text style={styles.dot}>•</Text>
            <Text style={styles.metaText}>{document.size}</Text>
            {document.extractionStatus === "extracted" && (
              <>
                <Text style={styles.dot}>•</Text>
                <Text style={styles.extractedBadge}>Indexed</Text>
              </>
            )}
            {document.extractionStatus === "metadata_only" && (
              <>
                <Text style={styles.dot}>•</Text>
                <Text style={styles.pending}>Metadata only</Text>
              </>
            )}
            {document.extractionStatus === "error" && (
              <>
                <Text style={styles.dot}>•</Text>
                <Text style={styles.errorBadge}>Parse error</Text>
              </>
            )}
            {!document.synced && (
              <>
                <Text style={styles.dot}>•</Text>
                <Text style={styles.pending}>Not synced</Text>
              </>
            )}
          </View>
          {!compact && displayTags.length > 0 && (
            <View style={styles.tagsRow}>
              {displayTags.map((tag) => (
                <View key={tag} style={styles.tagChip}>
                  <Text style={styles.tagText}>#{tag}</Text>
                </View>
              ))}
            </View>
          )}
        </View>
        {compact && <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />}
      </View>

      {!compact && (onOpen || onDownload || onDelete) && (
        <View style={styles.actionsRow}>
          {onOpen && (
            <Pressable style={({ pressed }) => [styles.actionChip, pressed && styles.pressed]} onPress={onOpen}>
              <Ionicons name="eye-outline" size={14} color={colors.primary} />
              <Text style={[styles.actionChipText, { color: colors.primary }]}>Open</Text>
            </Pressable>
          )}
          {onDownload && (
            <Pressable style={({ pressed }) => [styles.actionChip, pressed && styles.pressed]} onPress={onDownload}>
              <Ionicons name="download-outline" size={14} color={colors.accent} />
              <Text style={[styles.actionChipText, { color: colors.accent }]}>Download</Text>
            </Pressable>
          )}
          {onDelete && (
            <Pressable style={({ pressed }) => [styles.actionChip, styles.deleteChip, pressed && styles.pressed]} onPress={onDelete}>
              <Ionicons name="trash-outline" size={14} color={colors.error} />
              <Text style={[styles.actionChipText, { color: colors.error }]}>Delete</Text>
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
    gap: spacing.sm + 2,
  },
  cardCompact: {
    padding: spacing.sm + 4,
  },
  mainRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    flex: 1,
    gap: 4,
  },
  name: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  summary: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 2,
  },
  metaText: {
    color: colors.textMuted,
    fontSize: 12,
  },
  pathText: {
    flexShrink: 1,
    maxWidth: 180,
  },
  dot: {
    color: colors.textMuted,
    fontSize: 12,
  },
  extractedBadge: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: "600",
  },
  pending: {
    color: colors.warning,
    fontSize: 12,
  },
  errorBadge: {
    color: colors.error,
    fontSize: 12,
  },
  tagsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  tagChip: {
    backgroundColor: `${colors.primary}16`,
    borderRadius: radius.full,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  tagText: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: "500",
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: 4,
    paddingTop: spacing.xs + 2,
    borderTopWidth: 1,
    borderTopColor: `${colors.border}66`,
  },
  actionChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 5,
    borderRadius: radius.full,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  deleteChip: {
    borderColor: `${colors.error}33`,
  },
  actionChipText: {
    fontSize: 12,
    fontWeight: "600",
  },
  pressed: {
    opacity: 0.75,
  },
});
