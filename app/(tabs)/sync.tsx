import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as FileSystem from "expo-file-system";
import { SyncFolderCard } from "@/components/SyncFolderCard";
import { GROQ_MODEL } from "@/constants/config";
import { colors, radius, spacing } from "@/constants/theme";
import { ScanProgress, SyncFolder } from "@/constants/types";
import {
  checkBackendHealth,
  deleteBackendSyncFolder,
  fetchBackendDocuments,
  fetchBackendSyncStatus,
  getEffectiveBackendUrl,
  isBackendOnline,
  rescanServerFolder,
  resetBackendDatabase,
} from "@/services/api";
import {
  addAndScanPermissionedFolder,
  removePermissionedFolder,
  rescanAllPermissionedFolders,
  rescanPermissionedFolder,
} from "@/utils/folderScanner";
import { isGeminiKeyConfigured } from "@/utils/gemini";
import {
  clearAllLocalData,
  DOCUMENTS_DIR,
  formatBytes,
  getStoredDocuments,
  getStoredSyncFolders,
  saveStoredDocuments,
  saveStoredSyncFolders,
} from "@/utils/storage";

export default function SyncScreen() {
  const [folders, setFolders] = useState<SyncFolder[]>([]);
  const [docCount, setDocCount] = useState(0);
  const [extractedCount, setExtractedCount] = useState(0);
  const [totalSize, setTotalSize] = useState("0 B");
  const [apiKeyStatus, setApiKeyStatus] = useState(false);
  const [backendConnected, setBackendConnected] = useState(false);
  const [backendUrl, setBackendUrl] = useState("");
  const [isScanningAll, setIsScanningAll] = useState(false);
  const [scanningFolderId, setScanningFolderId] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);

  const loadStats = useCallback(async () => {
    try {
      const [localDocs, localFolders, health] = await Promise.all([
        getStoredDocuments(),
        getStoredSyncFolders(),
        checkBackendHealth(),
      ]);

      let docs = localDocs;
      let storedFolders = localFolders;
      const connected = Boolean(health);
      setBackendConnected(connected);
      setBackendUrl(getEffectiveBackendUrl());

      if (connected) {
        try {
          const [backendDocs, syncStatus] = await Promise.all([
            fetchBackendDocuments(),
            fetchBackendSyncStatus(),
          ]);
          const localUriById = new Map(localDocs.map((d) => [d.id, d.localUri]));
          const sizeBytesById = new Map(localDocs.map((d) => [d.id, d.sizeBytes]));
          const mergedBackend = backendDocs.map((d) => ({
            ...d,
            localUri: localUriById.get(d.id) || d.localUri,
            sizeBytes: sizeBytesById.get(d.id) ?? d.sizeBytes,
          }));
          const backendIds = new Set(mergedBackend.map((d) => d.id));
          const offlineDocs = localDocs.filter(
            (d) => (d.id.startsWith("doc_") || d.id.startsWith("scan_")) && !backendIds.has(d.id)
          );
          docs = [...mergedBackend, ...offlineDocs];

          const backendFolderIds = new Set(syncStatus.folders.map((f) => f.id));
          const offlineFolders = localFolders.filter(
            (f) => f.id.startsWith("folder_") && !backendFolderIds.has(f.id)
          );
          storedFolders = [...syncStatus.folders, ...offlineFolders];

          await saveStoredDocuments(docs);
          await saveStoredSyncFolders(storedFolders);
        } catch {
          // Keep local cache on transient error
        }
      }

      setDocCount(docs.length);
      setExtractedCount(
        docs.filter((d) => d.extractionStatus !== "metadata_only" && d.extractionStatus !== "error")
          .length
      );
      setFolders(storedFolders);
      setApiKeyStatus(isGeminiKeyConfigured());

      let bytes = 0;
      if (Platform.OS !== "web") {
        const dirInfo = await FileSystem.getInfoAsync(DOCUMENTS_DIR);
        if (dirInfo.exists) {
          const files = await FileSystem.readDirectoryAsync(DOCUMENTS_DIR);
          for (const file of files) {
            const fileInfo = await FileSystem.getInfoAsync(DOCUMENTS_DIR + file);
            if (fileInfo.exists && !fileInfo.isDirectory) {
              bytes += fileInfo.size;
            }
          }
        }
      }
      for (const d of docs) {
        if (
          (Platform.OS === "web" || d.source === "folder_scan") &&
          typeof d.sizeBytes === "number"
        ) {
          bytes += d.sizeBytes;
        }
      }
      setTotalSize(formatBytes(bytes));
    } catch (e) {
      console.error("Failed to load sync stats", e);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadStats();
    }, [loadStats])
  );

  const notify = (title: string, message: string) => {
    if (Platform.OS === "web") {
      alert(`${title}\n\n${message}`);
    } else {
      Alert.alert(title, message);
    }
  };

  const handleGrantAndScan = async () => {
    if (isScanningAll || scanningFolderId) return;
    setIsScanningAll(true);
    setScanProgress(null);

    try {
      const result = await addAndScanPermissionedFolder((progress) => {
        setScanProgress(progress);
      });

      if (!result) {
        return;
      }

      await loadStats();
      const summaryLines = [
        `Folder: ${result.folder.name}`,
        `Subfolders scanned: ${result.subfoldersVisited}`,
        `Added: ${result.added} • Updated: ${result.updated} • Unchanged: ${result.skipped}`,
      ];
      if (result.removed > 0) summaryLines.push(`Removed stale entries: ${result.removed}`);
      if (result.failed > 0) summaryLines.push(`Errors: ${result.failed}`);
      notify("Folder Scan Complete", summaryLines.join("\n"));
    } catch (e) {
      notify(
        "Scan Failed",
        e instanceof Error ? e.message : "Could not grant permission or scan this folder."
      );
    } finally {
      setIsScanningAll(false);
      setScanProgress(null);
    }
  };

  const handleRescanFolder = async (folder: SyncFolder) => {
    if (isScanningAll || scanningFolderId) return;
    setScanningFolderId(folder.id);
    setScanProgress(null);

    try {
      const isServerFolder =
        folder.platform === "server" ||
        (!folder.platform &&
          !folder.path.startsWith("content://") &&
          !folder.path.startsWith("ios://") &&
          !folder.path.startsWith("/"));

      const result = isServerFolder
        ? await rescanServerFolder(folder.id)
        : await rescanPermissionedFolder(folder.id, (progress) => {
            setScanProgress(progress);
          });
      await loadStats();
      notify(
        "Re-scan Complete",
        `${result.folder.name}\nSubfolders: ${result.subfoldersVisited}\nAdded: ${result.added} • Updated: ${result.updated} • Unchanged: ${result.skipped}` +
          (result.removed > 0 ? ` • Removed: ${result.removed}` : "") +
          (result.failed > 0 ? `\nErrors: ${result.failed}` : "")
      );
    } catch (e) {
      await loadStats();
      notify("Re-scan Failed", e instanceof Error ? e.message : "Could not re-scan folder.");
    } finally {
      setScanningFolderId(null);
      setScanProgress(null);
    }
  };

  const handleRescanAll = async () => {
    if (folders.length === 0 || isScanningAll || scanningFolderId) return;
    setIsScanningAll(true);
    setScanProgress(null);

    try {
      const results = await rescanAllPermissionedFolders((progress) => {
        setScanProgress(progress);
      });
      await loadStats();
      const totals = results.reduce(
        (acc, r) => ({
          added: acc.added + r.added,
          updated: acc.updated + r.updated,
          skipped: acc.skipped + r.skipped,
          removed: acc.removed + r.removed,
          failed: acc.failed + r.failed,
        }),
        { added: 0, updated: 0, skipped: 0, removed: 0, failed: 0 }
      );
      notify(
        "All Folders Re-scanned",
        `Scanned ${results.length} folder(s).\nAdded: ${totals.added} • Updated: ${totals.updated} • Unchanged: ${totals.skipped}` +
          (totals.removed > 0 ? ` • Removed: ${totals.removed}` : "") +
          (totals.failed > 0 ? `\nErrors: ${totals.failed}` : "")
      );
    } catch (e) {
      notify("Re-scan Failed", e instanceof Error ? e.message : "Could not re-scan folders.");
    } finally {
      setIsScanningAll(false);
      setScanProgress(null);
    }
  };

  const handleRemoveFolder = (folder: SyncFolder) => {
    const performRemove = async () => {
      if (!folder.id.startsWith("folder_") && (await isBackendOnline())) {
        await deleteBackendSyncFolder(folder.id).catch(() => {});
      }
      await removePermissionedFolder(folder.id, true);
      await loadStats();
    };

    if (Platform.OS === "web") {
      if (
        window.confirm(
          `Remove "${folder.name}" from DocMind?\n\nThis revokes tracking and clears its indexed entries. Your real files on disk will NOT be deleted.`
        )
      ) {
        performRemove();
      }
      return;
    }

    Alert.alert(
      "Remove Permissioned Folder",
      `Remove "${folder.name}" and its indexed entries? Your original files on the device will NOT be deleted.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Remove", style: "destructive", onPress: performRemove },
      ]
    );
  };

  const handleClearData = async () => {
    const clearAll = async () => {
      try {
        if (await isBackendOnline()) {
          await resetBackendDatabase().catch(() => {});
        }
        await clearAllLocalData();
        notify("Success", "All database, index data, and chat history have been cleared!");
        loadStats();
      } catch {
        notify("Error", "Failed to clear data.");
      }
    };

    if (Platform.OS === "web") {
      if (
        window.confirm(
          "Reset all local DocMind index data, permissioned folder list, and chat history?"
        )
      ) {
        clearAll();
      }
      return;
    }

    Alert.alert(
      "Reset Local Data",
      "Are you sure you want to delete all indexed entries, permissioned folder records, and chat history? Original files inside your device folders will NOT be deleted.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Clear All", style: "destructive", onPress: clearAll },
      ]
    );
  };

  const isBusy = isScanningAll || scanningFolderId !== null;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>Sync & Folders</Text>
          <Text style={styles.subtitle}>
            Grant folder access so DocMind can recursively scan inside subfolders
          </Text>
        </View>

        <LinearGradient
          colors={[`${colors.primary}33`, colors.surface]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.serverCard}
        >
          <View style={styles.serverTop}>
            <View style={styles.serverIcon}>
              <Ionicons name="shield-checkmark" size={24} color={colors.primary} />
            </View>
            <View style={[styles.badge, styles.badgeOnline]}>
              <View
                style={[
                  styles.badgeDot,
                  { backgroundColor: backendConnected ? colors.accent : colors.warning },
                ]}
              />
              <Text style={styles.badgeLabel}>
                {backendConnected ? "SQLite RAG DB Connected" : "Local Fallback Mode"}
              </Text>
            </View>
          </View>
          <Text style={styles.serverUrl}>
            {backendConnected
              ? `${backendUrl} • SQLite + Chunk/Keyword RAG`
              : backendUrl
                ? `Backend unreachable (${backendUrl}) — using local browser storage`
                : "On-Device Recursive Scanner (No Backend URL Set)"}
          </Text>
          <View style={styles.serverStats}>
            <View style={styles.stat}>
              <Text style={styles.statValue}>{folders.length}</Text>
              <Text style={styles.statLabel}>Folders</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{docCount}</Text>
              <Text style={styles.statLabel}>Indexed</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{extractedCount}</Text>
              <Text style={styles.statLabel}>Readable</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{totalSize}</Text>
              <Text style={styles.statLabel}>Size</Text>
            </View>
          </View>

          <Pressable
            style={({ pressed }) => [
              styles.primaryBtn,
              pressed && styles.pressed,
              isBusy && styles.disabled,
            ]}
            onPress={handleGrantAndScan}
            disabled={isBusy}
          >
            {isBusy ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="folder-open" size={18} color="#FFFFFF" />
            )}
            <Text style={styles.primaryBtnText}>
              {isBusy ? "Scanning Folder..." : "Grant Folder Access & Scan"}
            </Text>
          </Pressable>
        </LinearGradient>

        {scanProgress && (
          <View style={styles.progressCard}>
            <View style={styles.progressHeader}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={styles.progressTitle}>Scanning {scanProgress.folderName}</Text>
            </View>
            <Text style={styles.progressPath} numberOfLines={2}>
              {scanProgress.currentPath}
            </Text>
            <Text style={styles.progressMeta}>
              Subfolders: {scanProgress.subfoldersVisited} • Indexed: {scanProgress.filesScanned} •
              Added: {scanProgress.filesAdded} • Updated: {scanProgress.filesUpdated} • Skipped:{" "}
              {scanProgress.filesSkipped}
            </Text>
          </View>
        )}

        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitle}>Permissioned Folders ({folders.length})</Text>
            {folders.length > 0 && (
              <Pressable
                style={({ pressed }) => [styles.rescanAllBtn, pressed && styles.pressed]}
                onPress={handleRescanAll}
                disabled={isBusy}
              >
                <Ionicons name="sync" size={13} color={colors.primary} />
                <Text style={styles.rescanAllText}>Re-scan All</Text>
              </Pressable>
            )}
          </View>

          {folders.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="folder-outline" size={36} color={colors.textMuted} />
              <Text style={styles.emptyTitle}>No folders permitted yet</Text>
              <Text style={styles.emptyText}>
                Tap "Grant Folder Access & Scan" above to choose a folder. DocMind will scan all
                supported files and nested subfolders inside it so you can ask questions about your
                data.
              </Text>
            </View>
          ) : (
            folders.map((folder) => (
              <SyncFolderCard
                key={folder.id}
                folder={folder}
                isScanning={scanningFolderId === folder.id}
                onRescan={() => handleRescanFolder(folder)}
                onRemove={() => handleRemoveFolder(folder)}
              />
            ))
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>AI Assistant Status</Text>
          <View
            style={[styles.infoBox, apiKeyStatus ? styles.infoBoxSuccess : styles.infoBoxWarning]}
          >
            <Ionicons
              name={apiKeyStatus ? "checkmark-circle" : "information-circle"}
              size={24}
              color={apiKeyStatus ? colors.accent : colors.warning}
            />
            <View style={styles.infoTextWrap}>
              <Text
                style={[styles.infoTitle, { color: apiKeyStatus ? colors.accent : colors.warning }]}
              >
                {apiKeyStatus ? "Groq AI Active" : "Local Search Fallback Mode"}
              </Text>
              <Text style={styles.infoText}>
                {apiKeyStatus
                  ? `Model: ${GROQ_MODEL}\nDocMind answers questions using text extracted from your permissioned folders.`
                  : "EXPO_PUBLIC_GROQ_API_KEY is not set. You can still scan folders and find matching files/snippets locally in the Ask tab."}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Actions</Text>
          <Pressable
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            onPress={loadStats}
          >
            <Ionicons name="refresh" size={20} color={colors.primary} />
            <Text style={styles.actionText}>Reload Statistics</Text>
            <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
          </Pressable>
          <Pressable
            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            onPress={handleClearData}
          >
            <Ionicons name="trash-outline" size={20} color={colors.error} />
            <Text style={[styles.actionText, { color: colors.error }]}>Reset local database</Text>
            <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingBottom: spacing.xl,
  },
  header: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  title: {
    color: colors.text,
    fontSize: 26,
    fontWeight: "700",
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    marginTop: 2,
  },
  serverCard: {
    marginHorizontal: spacing.md,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    gap: spacing.md,
  },
  serverTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  serverIcon: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: `${colors.primary}22`,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: 6,
    borderRadius: radius.full,
  },
  badgeOnline: {
    backgroundColor: `${colors.accent}18`,
  },
  badgeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  badgeLabel: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "600",
  },
  serverUrl: {
    color: colors.textSecondary,
    fontSize: 12,
    fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
  },
  serverStats: {
    flexDirection: "row",
    backgroundColor: colors.background,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  stat: {
    flex: 1,
    alignItems: "center",
    gap: 4,
  },
  statValue: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "700",
  },
  statLabel: {
    color: colors.textMuted,
    fontSize: 11,
  },
  statDivider: {
    width: 1,
    backgroundColor: colors.border,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: spacing.sm + 4,
  },
  primaryBtnText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
  },
  progressCard: {
    marginHorizontal: spacing.md,
    marginTop: spacing.md,
    backgroundColor: `${colors.primary}14`,
    borderWidth: 1,
    borderColor: `${colors.primary}44`,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: 6,
  },
  progressHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  progressTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "600",
  },
  progressPath: {
    color: colors.textSecondary,
    fontSize: 12,
    fontFamily: Platform.OS === "ios" ? "Courier" : "monospace",
  },
  progressMeta: {
    color: colors.textMuted,
    fontSize: 11,
  },
  section: {
    marginTop: spacing.lg,
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.xs,
  },
  sectionTitle: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    marginBottom: spacing.xs,
  },
  rescanAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 4,
    borderRadius: radius.full,
    backgroundColor: `${colors.primary}18`,
    borderWidth: 1,
    borderColor: `${colors.primary}44`,
  },
  rescanAllText: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: "600",
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    alignItems: "center",
    gap: spacing.sm,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  emptyText: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  actionText: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: "500",
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
  infoBox: {
    flexDirection: "row",
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  infoBoxSuccess: {
    backgroundColor: `${colors.accent}0a`,
    borderColor: `${colors.accent}44`,
  },
  infoBoxWarning: {
    backgroundColor: `${colors.warning}0a`,
    borderColor: `${colors.warning}44`,
  },
  infoTextWrap: {
    flex: 1,
    gap: 4,
  },
  infoTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  infoText: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
});
