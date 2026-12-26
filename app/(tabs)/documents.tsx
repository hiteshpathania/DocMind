import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import { DocumentCard } from "@/components/DocumentCard";
import { colors, radius, spacing } from "@/constants/theme";
import { DocumentItem, ScanProgress, SyncFolder } from "@/constants/types";
import { addAndScanPermissionedFolder } from "@/utils/folderScanner";
import { detectDocType, parseDocument } from "@/utils/parser";
import { searchDocuments } from "@/utils/search";
import {
  deleteDocumentFullText,
  deleteLocalFile,
  formatBytes,
  getAllFullTextsForDocs,
  getStoredDocuments,
  getStoredSyncFolders,
  openLocalDocument,
  saveFileLocally,
  saveStoredDocuments,
  setDocumentFullText,
} from "@/utils/storage";

type FilterType = "all" | DocumentItem["type"];

const FILTERS: { key: FilterType; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pdf", label: "PDF" },
  { key: "image", label: "Images" },
  { key: "docx", label: "Word" },
  { key: "xlsx", label: "Excel" },
  { key: "csv", label: "CSV" },
  { key: "txt", label: "Text" },
];

export default function DocumentsScreen() {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [folders, setFolders] = useState<SyncFolder[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterType>("all");
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);

  const loadDocuments = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      const [docs, storedFolders] = await Promise.all([
        getStoredDocuments(),
        getStoredSyncFolders(),
      ]);
      setDocuments(docs);
      setFolders(storedFolders);
    } catch (e) {
      console.error("Error loading documents:", e);
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadDocuments(false);
    }, [loadDocuments])
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadDocuments(false);
    setRefreshing(false);
  };

  const notify = (title: string, message: string) => {
    if (Platform.OS === "web") {
      alert(`${title}\n\n${message}`);
    } else {
      Alert.alert(title, message);
    }
  };

  const handleScanFolder = async () => {
    if (isScanning || isUploading) return;
    setIsScanning(true);
    setScanProgress(null);

    try {
      const result = await addAndScanPermissionedFolder((progress) => {
        setScanProgress(progress);
      });
      if (!result) return;

      await loadDocuments(false);
      notify(
        "Folder Scan Complete",
        `Scanned "${result.folder.name}" (${result.subfoldersVisited} subfolders).\n` +
          `Added: ${result.added} • Updated: ${result.updated} • Unchanged: ${result.skipped}` +
          (result.failed > 0 ? `\nErrors: ${result.failed}` : "")
      );
    } catch (error) {
      notify(
        "Folder Scan Failed",
        error instanceof Error ? error.message : "Could not scan folder."
      );
    } finally {
      setIsScanning(false);
      setScanProgress(null);
    }
  };

  const handleUpload = async () => {
    try {
      console.log("[Upload] Launching Document Picker...");
      const res = await DocumentPicker.getDocumentAsync({
        type: [
          "application/pdf",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "text/csv",
          "application/json",
          "text/plain",
          "image/*",
        ],
        copyToCacheDirectory: true,
      });

      if (res.canceled || !res.assets || res.assets.length === 0) {
        return;
      }

      setIsUploading(true);
      const asset = res.assets[0];
      const docType = detectDocType(asset.name);

      const localUri = await saveFileLocally(asset);
      const parsed = await parseDocument(localUri, asset.name, `Local/${asset.name}`);

      const newDoc: DocumentItem = {
        id: `doc_${Date.now()}`,
        name: asset.name,
        type: docType,
        folder: "Local",
        relativePath: asset.name,
        source: "upload",
        size: formatBytes(asset.size || 0),
        sizeBytes: asset.size || 0,
        modifiedAt: new Date().toISOString().split("T")[0],
        summary: parsed.summary,
        tags: parsed.tags,
        synced: true,
        localUri,
        extractionStatus: parsed.extractionStatus,
        extractionNote: parsed.extractionNote,
      };

      const currentDocs = await getStoredDocuments();
      const updatedDocs = [newDoc, ...currentDocs];
      await saveStoredDocuments(updatedDocs);
      await setDocumentFullText(newDoc.id, parsed.text);

      // Quick sanity verification using static searchDocuments import
      const fullTexts = await getAllFullTextsForDocs(updatedDocs);
      const testSearch = searchDocuments(updatedDocs, asset.name.split(".")[0], fullTexts);
      console.log(`[Upload] Search check hits: ${testSearch.filter((r) => r.score > 0).length}`);

      setDocuments(updatedDocs);
      const statusMsg =
        parsed.extractionStatus === "metadata_only"
          ? `${asset.name} added (metadata only — ${parsed.extractionNote || "no extractable text"}).`
          : `${asset.name} is indexed and ready!`;
      notify("Document Added", statusMsg);
    } catch (error) {
      console.error("[Upload] Failure:", error);
      notify("Upload Failed", error instanceof Error ? error.message : "Unknown error occurred");
    } finally {
      setIsUploading(false);
    }
  };

  const handleOpenDocument = async (doc: DocumentItem) => {
    await openLocalDocument(doc.localUri || "", doc.name);
  };

  const handleDownloadDocument = async (doc: DocumentItem) => {
    if (!doc.localUri) {
      notify(
        "File Preview Unavailable",
        `This entry was indexed from "${doc.folder}/${doc.relativePath || doc.name}". Re-open it from the original folder on your device.`
      );
      return;
    }

    if (Platform.OS === "web") {
      await openLocalDocument(doc.localUri, doc.name);
      return;
    }

    try {
      const canShare = await Sharing.isAvailableAsync();
      if (!canShare) {
        await openLocalDocument(doc.localUri, doc.name);
        return;
      }
      await Sharing.shareAsync(doc.localUri);
    } catch {
      await openLocalDocument(doc.localUri, doc.name);
    }
  };

  const handleDeleteDocument = (doc: DocumentItem) => {
    const isScanned = doc.source === "folder_scan";
    const description = isScanned
      ? `Remove "${doc.name}" from DocMind's index? Your original file inside "${doc.folder}" will NOT be deleted.`
      : `Are you sure you want to delete "${doc.name}"?`;

    const performDelete = async () => {
      try {
        // Only delete copied local files for manual uploads — never delete user's original files inside permissioned folders
        if (!isScanned && doc.localUri) {
          await deleteLocalFile(doc.localUri);
        }

        const currentDocs = await getStoredDocuments();
        const updatedDocs = currentDocs.filter((d) => d.id !== doc.id);
        await saveStoredDocuments(updatedDocs);
        await deleteDocumentFullText(doc.id);
        setDocuments(updatedDocs);
      } catch (e) {
        console.error("Error deleting document:", e);
        notify("Error", "Failed to delete document.");
      }
    };

    if (Platform.OS === "web") {
      if (window.confirm(description)) performDelete();
      return;
    }

    Alert.alert(isScanned ? "Remove from Index" : "Delete Document", description, [
      { text: "Cancel", style: "cancel" },
      { text: isScanned ? "Remove" : "Delete", style: "destructive", onPress: performDelete },
    ]);
  };

  const folderChips = useMemo(() => {
    const chips: { key: string; label: string }[] = [{ key: "all", label: "All Folders" }];
    for (const f of folders) {
      chips.push({ key: f.id, label: f.name });
    }
    const hasLocalUploads = documents.some((d) => d.source !== "folder_scan");
    if (hasLocalUploads) {
      chips.push({ key: "local", label: "Manual Uploads" });
    }
    return chips;
  }, [folders, documents]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return documents.filter((doc) => {
      const matchesFolder =
        selectedFolder === "all" ||
        (selectedFolder === "local"
          ? doc.source !== "folder_scan"
          : doc.folderId === selectedFolder);
      const matchesFilter = filter === "all" || doc.type === filter;
      const matchesSearch =
        !q ||
        doc.name.toLowerCase().includes(q) ||
        doc.summary.toLowerCase().includes(q) ||
        doc.folder.toLowerCase().includes(q) ||
        (doc.relativePath || "").toLowerCase().includes(q) ||
        doc.tags.some((t) => t.toLowerCase().includes(q));
      return matchesFolder && matchesFilter && matchesSearch;
    });
  }, [documents, search, filter, selectedFolder]);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <View style={styles.headerTitleWrap}>
            <Text style={styles.title}>Documents</Text>
            <Text style={styles.subtitle}>
              {documents.length} files indexed across {folders.length} folder
              {folders.length === 1 ? "" : "s"}
            </Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              style={({ pressed }) => [
                styles.scanBtn,
                pressed && styles.pressed,
                (isScanning || isUploading) && styles.btnDisabled,
              ]}
              onPress={handleScanFolder}
              disabled={isScanning || isUploading}
            >
              {isScanning ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <>
                  <Ionicons name="folder-open" size={16} color={colors.primary} />
                  <Text style={styles.scanBtnText}>Scan</Text>
                </>
              )}
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.uploadBtn,
                pressed && styles.pressed,
                (isUploading || isScanning) && styles.btnDisabled,
              ]}
              onPress={handleUpload}
              disabled={isUploading || isScanning}
            >
              {isUploading ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Ionicons name="cloud-upload" size={16} color="#FFFFFF" />
                  <Text style={styles.uploadBtnText}>Upload</Text>
                </>
              )}
            </Pressable>
          </View>
        </View>
      </View>

      {scanProgress && (
        <View style={styles.progressBanner}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={styles.progressText} numberOfLines={1}>
            Scanning {scanProgress.currentPath} ({scanProgress.filesScanned} indexed)
          </Text>
        </View>
      )}

      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.textMuted} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search name, folder path, tags, or summary..."
          placeholderTextColor={colors.textMuted}
          value={search}
          onChangeText={setSearch}
        />
        {search.length > 0 && (
          <Pressable onPress={() => setSearch("")}>
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      {folderChips.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.folderFilters}
        >
          {folderChips.map((chip) => (
            <Pressable
              key={chip.key}
              style={[
                styles.folderChip,
                selectedFolder === chip.key && styles.folderChipActive,
              ]}
              onPress={() => setSelectedFolder(chip.key)}
            >
              <Ionicons
                name="folder-outline"
                size={13}
                color={selectedFolder === chip.key ? colors.accent : colors.textMuted}
              />
              <Text
                style={[
                  styles.folderChipText,
                  selectedFolder === chip.key && styles.folderChipTextActive,
                ]}
              >
                {chip.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filters}
      >
        {FILTERS.map((f) => (
          <Pressable
            key={f.key}
            style={[styles.filterChip, filter === f.key && styles.filterChipActive]}
            onPress={() => setFilter(f.key)}
          >
            <Text style={[styles.filterText, filter === f.key && styles.filterTextActive]}>
              {f.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        renderItem={({ item }) => (
          <DocumentCard
            document={item}
            onOpen={() => handleOpenDocument(item)}
            onDownload={() => handleDownloadDocument(item)}
            onDelete={() => handleDeleteDocument(item)}
          />
        )}
        ListEmptyComponent={
          loading ? (
            <View style={styles.empty}>
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={styles.emptyText}>Loading documents...</Text>
            </View>
          ) : (
            <View style={styles.empty}>
              <Ionicons name="folder-open-outline" size={48} color={colors.textMuted} />
              <Text style={styles.emptyText}>
                {documents.length === 0
                  ? 'Tap "Scan" to index a permissioned folder or "Upload" a file'
                  : "No matching documents found"}
              </Text>
            </View>
          )
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.sm,
  },
  headerTitleWrap: {
    flex: 1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs + 2,
  },
  title: {
    color: colors.text,
    fontSize: 26,
    fontWeight: "700",
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  scanBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: `${colors.primary}18`,
    borderWidth: 1,
    borderColor: `${colors.primary}44`,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: spacing.sm + 1,
    borderRadius: radius.md,
    gap: 5,
  },
  scanBtnText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: "600",
  },
  uploadBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    gap: 5,
  },
  btnDisabled: {
    opacity: 0.6,
  },
  uploadBtnText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "600",
  },
  progressBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: `${colors.primary}18`,
    borderWidth: 1,
    borderColor: `${colors.primary}44`,
  },
  progressText: {
    color: colors.text,
    fontSize: 12,
    flex: 1,
  },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  searchInput: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
  },
  folderFilters: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm + 2,
    gap: spacing.xs + 2,
  },
  folderChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  folderChipActive: {
    backgroundColor: `${colors.accent}18`,
    borderColor: colors.accent,
  },
  folderChipText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  folderChipTextActive: {
    color: colors.accent,
  },
  filters: {
    flexDirection: "row",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 4,
  },
  filterChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
    borderRadius: radius.full,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  filterChipActive: {
    backgroundColor: `${colors.primary}22`,
    borderColor: colors.primary,
  },
  filterText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
  },
  filterTextActive: {
    color: colors.primary,
  },
  list: {
    padding: spacing.md,
    gap: spacing.sm,
    paddingBottom: spacing.xl,
  },
  pressed: {
    opacity: 0.8,
  },
  empty: {
    alignItems: "center",
    paddingTop: spacing.xl * 2,
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
  },
});
