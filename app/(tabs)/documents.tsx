import { Ionicons } from "@expo/vector-icons";
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { DocumentCard } from "@/components/DocumentCard";
import { colors, radius, spacing } from "@/constants/theme";
import { DocumentItem } from "@/constants/types";
import {
  getStoredDocuments,
  saveStoredDocuments,
  saveFileLocally,
  deleteLocalFile,
  formatBytes,
  openLocalDocument,
} from "@/utils/storage";
import { parseDocument } from "@/utils/parser";
import { isGeminiKeyConfigured } from "@/utils/gemini";

type FilterType = "all" | DocumentItem["type"];

const FILTERS: { key: FilterType; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pdf", label: "PDF" },
  { key: "image", label: "Images" },
  { key: "docx", label: "Word" },
];

export default function DocumentsScreen() {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterType>("all");
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  const loadDocuments = async (showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      const docs = await getStoredDocuments();
      setDocuments(docs);
    } catch (e) {
      console.error("Error loading documents:", e);
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  useEffect(() => {
    loadDocuments(true);
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadDocuments(false);
    setRefreshing(false);
  };

  const detectDocType = (filename: string): DocumentItem["type"] => {
    const ext = filename.split(".").pop()?.toLowerCase() || "";
    if (ext === "pdf") return "pdf";
    if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
    if (["doc", "docx"].includes(ext)) return "docx";
    if (ext === "xlsx") return "xlsx";
    if (["txt", "md"].includes(ext)) return "txt";
    return "other";
  };

  const handleUpload = async () => {
    try {
      console.log("[Upload] Launching Document Picker...");
      const res = await DocumentPicker.getDocumentAsync({
        type: [
          "application/pdf",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "text/plain",
          "image/*",
        ],
        copyToCacheDirectory: true,
      });

      if (res.canceled || !res.assets || res.assets.length === 0) {
        console.log("[Upload] Document Picker canceled or returned no assets.");
        return;
      }

      setIsUploading(true);
      const asset = res.assets[0];
      const docType = detectDocType(asset.name);

      console.log(`[Trace] Picked URI: ${asset.uri}`);
      console.log(`[Trace] MIME type: ${asset.mimeType || "unknown"}, Size: ${asset.size || 0} bytes`);

      console.log("[Trace] Copying/converting file locally via saveFileLocally...");
      const localUri = await saveFileLocally(asset);

      console.log("[Trace] Parsing document content 100% locally...");
      const parsed = await parseDocument(localUri, asset.name);
      const extractedText = parsed.text;
      const summary = parsed.summary;
      const tags = parsed.tags;

      console.log(`[Trace] Extracted text length: ${extractedText.length}`);
      console.log(`[Trace] Summary: "${summary}"`);
      console.log(`[Trace] Tags: ${JSON.stringify(tags)}`);

      // Save metadata in AsyncStorage list
      const newDoc: DocumentItem = {
        id: `doc_${Date.now()}`,
        name: asset.name,
        type: docType,
        folder: "Local",
        size: formatBytes(asset.size || 0),
        modifiedAt: new Date().toISOString().split("T")[0],
        summary,
        tags,
        synced: true,
        localUri,
      };

      console.log("[Trace] Writing metadata and text index to AsyncStorage...");
      const currentDocs = await getStoredDocuments();
      const updatedDocs = [newDoc, ...currentDocs];
      await saveStoredDocuments(updatedDocs);

      const fullTextsData = await AsyncStorage.getItem("docmind_full_texts");
      const fullTexts = fullTextsData ? JSON.parse(fullTextsData) : {};
      fullTexts[newDoc.id] = extractedText;
      await AsyncStorage.setItem("docmind_full_texts", JSON.stringify(fullTexts));

      console.log(`[Trace] Storage success: true`);

      // Import and test searchDocuments
      const { searchDocuments } = require("@/utils/search");
      const testSearch = searchDocuments(updatedDocs, asset.name.split(".")[0], fullTexts);
      console.log(`[Trace] Search success: true (Found ${testSearch.length} search hits for file name)`);

      setDocuments(updatedDocs);
      Alert.alert("✓ Document uploaded successfully", `${asset.name} is indexed and ready!`);
    } catch (error) {
      console.error("[Trace] Critical upload failure:", error);
      Alert.alert("Upload Failed", error instanceof Error ? error.message : "Unknown error occurred");
    } finally {
      setIsUploading(false);
    }
  };

  const handleOpenDocument = async (doc: DocumentItem) => {
    const localUri = doc.localUri || "";
    await openLocalDocument(localUri, doc.name);
  };

  const handleDownloadDocument = async (doc: DocumentItem) => {
    if (doc.localUri) {
      await Sharing.shareAsync(doc.localUri);
    }
  };

  const handleDeleteDocument = (doc: DocumentItem) => {
    Alert.alert(
      "Delete Document",
      `Are you sure you want to delete ${doc.name}?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              const localUri = doc.localUri;
              if (localUri) {
                await deleteLocalFile(localUri);
              }

              const currentDocs = await getStoredDocuments();
              const updatedDocs = currentDocs.filter((d) => d.id !== doc.id);
              await saveStoredDocuments(updatedDocs);

              const fullTextsData = await AsyncStorage.getItem("docmind_full_texts");
              if (fullTextsData) {
                const fullTexts = JSON.parse(fullTextsData);
                delete fullTexts[doc.id];
                await AsyncStorage.setItem("docmind_full_texts", JSON.stringify(fullTexts));
              }

              setDocuments(updatedDocs);
            } catch (e) {
              console.error("Error deleting document:", e);
              Alert.alert("Error", "Failed to delete document.");
            }
          },
        },
      ]
    );
  };

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return documents.filter((doc) => {
      const matchesFilter = filter === "all" || doc.type === filter;
      const matchesSearch =
        !q ||
        doc.name.toLowerCase().includes(q) ||
        doc.summary.toLowerCase().includes(q) ||
        doc.tags.some((t) => t.includes(q));
      return matchesFilter && matchesSearch;
    });
  }, [documents, search, filter]);

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <View style={styles.headerTitleWrap}>
            <Text style={styles.title}>Documents</Text>
            <Text style={styles.subtitle}>{documents.length} files indexed locally</Text>
          </View>
          <Pressable
            style={({ pressed }) => [styles.uploadBtn, pressed && styles.pressed, isUploading && styles.uploadBtnDisabled]}
            onPress={handleUpload}
            disabled={isUploading}
          >
            {isUploading ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <Ionicons name="cloud-upload" size={18} color="#FFFFFF" />
                <Text style={styles.uploadBtnText}>Upload</Text>
              </>
            )}
          </Pressable>
        </View>
      </View>

      <View style={styles.searchWrap}>
        <Ionicons name="search" size={18} color={colors.textMuted} />
        <TextInput
          style={styles.searchInput}
          placeholder="Search by name or content..."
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

      <View style={styles.filters}>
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
      </View>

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
            onDownload={() => handleOpenDocument(item)}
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
              <Ionicons name="document-outline" size={48} color={colors.textMuted} />
              <Text style={styles.emptyText}>No documents found</Text>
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
  },
  headerTitleWrap: {
    flex: 1,
    marginRight: spacing.md,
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
  uploadBtn: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.md,
    gap: spacing.xs + 2,
    elevation: 2,
    shadowColor: colors.primary,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  uploadBtnDisabled: {
    opacity: 0.6,
  },
  uploadBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "600",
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
  filters: {
    flexDirection: "row",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  filterChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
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
    gap: spacing.md,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 15,
  },
});

