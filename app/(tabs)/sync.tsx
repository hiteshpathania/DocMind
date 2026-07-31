import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useState } from "react";
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system";
import { colors, radius, spacing } from "@/constants/theme";
import { getStoredDocuments, saveStoredDocuments, DOCUMENTS_DIR, formatBytes } from "@/utils/storage";
import { isGeminiKeyConfigured } from "@/utils/gemini";
import { GEMINI_MODEL, GEMINI_API_VERSION } from "@/constants/config";

export default function SettingsScreen() {
  const [docCount, setDocCount] = useState(0);
  const [totalSize, setTotalSize] = useState("0 B");
  const [apiKeyStatus, setApiKeyStatus] = useState(false);

  const loadStats = async () => {
    try {
      const docs = await getStoredDocuments();
      setDocCount(docs.length);
      setApiKeyStatus(isGeminiKeyConfigured());

      // Calculate total local files size
      const dirInfo = await FileSystem.getInfoAsync(DOCUMENTS_DIR);
      if (dirInfo.exists) {
        // Expo documentDirectory files read
        const files = await FileSystem.readDirectoryAsync(DOCUMENTS_DIR);
        let bytes = 0;
        for (const file of files) {
          const fileInfo = await FileSystem.getInfoAsync(DOCUMENTS_DIR + file);
          if (fileInfo.exists && !fileInfo.isDirectory) {
            bytes += fileInfo.size;
          }
        }
        setTotalSize(formatBytes(bytes));
      } else {
        setTotalSize("0 B");
      }
    } catch (e) {
      console.error("Failed to load settings stats", e);
    }
  };

  useEffect(() => {
    loadStats();
  }, []);

  const handleClearData = async () => {
    Alert.alert(
      "Reset Local Data",
      "Are you sure you want to delete all local documents and chat history? This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear All",
          style: "destructive",
          onPress: async () => {
            try {
              // Delete local files folder
              const dirInfo = await FileSystem.getInfoAsync(DOCUMENTS_DIR);
              if (dirInfo.exists) {
                await FileSystem.deleteAsync(DOCUMENTS_DIR, { idempotent: true });
              }
              // Clear AsyncStorage keys
              await AsyncStorage.clear();
              Alert.alert("Success", "All local data has been cleared!");
              loadStats();
            } catch (e) {
              Alert.alert("Error", "Failed to clear data.");
            }
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>System Settings</Text>
          <Text style={styles.subtitle}>Manage local storage and API keys for offline search</Text>
        </View>

        <LinearGradient
          colors={[`${colors.primary}33`, colors.surface]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.serverCard}
        >
          <View style={styles.serverTop}>
            <View style={styles.serverIcon}>
              <Ionicons name="folder-open" size={24} color={colors.primary} />
            </View>
            <View style={[styles.badge, styles.badgeOnline]}>
              <View style={[styles.badgeDot, { backgroundColor: colors.accent }]} />
              <Text style={styles.badgeLabel}>Local Only</Text>
            </View>
          </View>
          <Text style={styles.serverUrl}>Storage Location: Device Filesystem</Text>
          <View style={styles.serverStats}>
            <View style={styles.stat}>
              <Text style={styles.statValue}>{docCount}</Text>
              <Text style={styles.statLabel}>Local Files</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.stat}>
              <Text style={styles.statValue}>{totalSize}</Text>
              <Text style={styles.statLabel}>Disk Space</Text>
            </View>
          </View>
        </LinearGradient>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Gemini AI Integration</Text>
          <View style={[styles.infoBox, apiKeyStatus ? styles.infoBoxSuccess : styles.infoBoxWarning]}>
            <Ionicons
              name={apiKeyStatus ? "checkmark-circle" : "alert-circle"}
              size={24}
              color={apiKeyStatus ? colors.accent : colors.error}
            />
            <View style={styles.infoTextWrap}>
              <Text style={[styles.infoTitle, { color: apiKeyStatus ? colors.accent : colors.error }]}>
                {apiKeyStatus ? "Gemini API Key Configured" : "Gemini API Key Missing"}
              </Text>
              <Text style={styles.infoText}>
                {apiKeyStatus
                  ? `EXPO_PUBLIC_GEMINI_API_KEY environment variable is successfully loaded.\n\nActive Model: ${GEMINI_MODEL}\nAPI Endpoint: v1 (Stable)\n\nMultimodal PDF/Image parsing and document context-aware chat are fully functional.`
                  : "AI features require the EXPO_PUBLIC_GEMINI_API_KEY environment variable to be configured. Please set it in your local environment and restart Expo."}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Actions</Text>
          <Pressable style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]} onPress={loadStats}>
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
    fontSize: 13,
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
    fontSize: 18,
    fontWeight: "700",
  },
  statLabel: {
    color: colors.textMuted,
    fontSize: 12,
  },
  statDivider: {
    width: 1,
    backgroundColor: colors.border,
  },
  section: {
    marginTop: spacing.lg,
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  sectionTitle: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.xs,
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
    backgroundColor: `${colors.error}0a`,
    borderColor: `${colors.error}44`,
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
