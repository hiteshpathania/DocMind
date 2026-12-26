import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ChatBubble } from "@/components/ChatBubble";
import { ChatInput } from "@/components/ChatInput";
import { QuickPromptsRow } from "@/components/QuickPrompt";
import { STORAGE_KEYS } from "@/constants/config";
import { initialChatMessages } from "@/constants/mockData";
import { colors, spacing, radius } from "@/constants/theme";
import { ChatMessage, DocumentItem, SyncFolder } from "@/constants/types";
import {
  checkBackendHealth,
  fetchBackendSyncStatus,
  sendBackendChat,
} from "@/services/api";
import { queryGeminiChat, isGeminiKeyConfigured } from "@/utils/gemini";
import { buildLocalAnswer, searchDocuments } from "@/utils/search";
import {
  getAllFullTextsForDocs,
  getStoredChatMessages,
  getStoredDocuments,
  getStoredSyncFolders,
  saveStoredChatMessages,
} from "@/utils/storage";

const QUICK_PROMPTS = [
  "Which documents are indexed?",
  "College admission letter",
  "March electricity bill",
  "My Aadhaar scan",
];

const PURE_GREETINGS = new Set([
  "hi",
  "hello",
  "hey",
  "good morning",
  "good evening",
  "good afternoon",
  "thanks",
  "thank you",
  "who are you",
  "what can you do",
  "help",
]);

const isGreetingMessage = (msg: string): boolean => {
  const cleaned = msg.toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();
  if (PURE_GREETINGS.has(cleaned)) return true;
  // Only treat very short casual greetings (e.g. "hi there", "hey docmind") as greetings —
  // never swallow queries like "help me find my aadhaar".
  const words = cleaned.split(/\s+/);
  return words.length <= 3 && (words[0] === "hi" || words[0] === "hello" || words[0] === "hey");
};

export default function ChatScreen() {
  const [messages, setMessages] = useState<ChatMessage[]>(initialChatMessages);
  const [folders, setFolders] = useState<SyncFolder[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [backendConnected, setBackendConnected] = useState(false);
  const [input, setInput] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [isApiKeyPresent, setIsApiKeyPresent] = useState(true);
  const scrollRef = useRef<ScrollView>(null);

  const loadState = useCallback(async () => {
    try {
      const [stored, storedFolders, health] = await Promise.all([
        getStoredChatMessages(),
        getStoredSyncFolders(),
        checkBackendHealth(),
      ]);
      if (stored.length > 0) {
        setMessages(stored);
      }
      let nextFolders = storedFolders;
      const connected = Boolean(health);
      setBackendConnected(connected);
      if (connected) {
        try {
          const syncStatus = await fetchBackendSyncStatus();
          const backendIds = new Set(syncStatus.folders.map((f) => f.id));
          const offlineFolders = storedFolders.filter(
            (f) => f.id.startsWith("folder_") && !backendIds.has(f.id)
          );
          nextFolders = [...syncStatus.folders, ...offlineFolders];
        } catch {
          // Keep cached folders on transient error
        }
      }
      setFolders(nextFolders);
      setIsApiKeyPresent(isGeminiKeyConfigured());
      setSelectedFolderId((prev) =>
        prev && !nextFolders.some((f) => f.id === prev) ? null : prev
      );
    } catch (e) {
      console.error("[Chat] Failed to load state:", e);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadState();
    }, [loadState])
  );

  const handleClearChat = async () => {
    try {
      await AsyncStorage.removeItem(STORAGE_KEYS.CHAT_MESSAGES);
      setMessages(initialChatMessages);
      setSessionId(null);
    } catch (e) {
      console.error("[Chat] Failed to clear chat:", e);
    }
  };

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isThinking) return;

      const userMessage: ChatMessage = {
        id: `user-${Date.now()}`,
        role: "user",
        content: trimmed,
        timestamp: new Date().toISOString(),
      };

      const newMsgs = [...messages, userMessage];
      setMessages(newMsgs);
      saveStoredChatMessages(newMsgs);
      setInput("");
      setIsThinking(true);

      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);

      try {
        const health = await checkBackendHealth();
        setBackendConnected(Boolean(health));

        if (health) {
          try {
            const folderName = selectedFolderId
              ? folders.find((f) => f.id === selectedFolderId)?.name || null
              : null;
            const backendReply = await sendBackendChat(trimmed, sessionId, folderName);
            if (backendReply.sessionId) {
              setSessionId(backendReply.sessionId);
            }
            const assistantMessage: ChatMessage = {
              id: backendReply.id,
              role: "assistant",
              content: backendReply.content,
              timestamp: backendReply.timestamp,
              documents: backendReply.documents,
            };
            const updated = [...newMsgs, assistantMessage];
            setMessages(updated);
            saveStoredChatMessages(updated);
            return;
          } catch (backendErr) {
            console.warn("[Chat] Backend RAG query failed, falling back to local index:", backendErr);
          }
        }

        const [docs, storedFolders] = await Promise.all([
          getStoredDocuments(),
          getStoredSyncFolders(),
        ]);
        const fullTexts = await getAllFullTextsForDocs(docs);

        let topDocs: DocumentItem[] = [];
        let replyText = "";

        const chatHistory: { role: "user" | "assistant"; content: string }[] = [];
        for (const msg of messages.slice(-6)) {
          if (msg.id === "welcome") continue;
          chatHistory.push({
            role: msg.role === "user" ? "user" : "assistant",
            content: msg.content,
          });
        }

        if (isGreetingMessage(trimmed)) {
          if (isGeminiKeyConfigured()) {
            try {
              const scopeHint =
                storedFolders.length > 0
                  ? `The user has ${storedFolders.length} permissioned folder(s) indexed with ${docs.length} document(s).`
                  : `The user currently has ${docs.length} document(s) indexed.`;
              replyText = await queryGeminiChat(
                trimmed,
                `Conversational greeting. ${scopeHint} Greet politely and offer to search inside their permissioned folders.`,
                chatHistory
              );
            } catch {
              replyText =
                `Hi! I'm DocMind. I currently have **${docs.length}** document(s) indexed across **${storedFolders.length}** permissioned folder(s). Ask me about any file or data inside them!`;
            }
          } else {
            replyText =
              `Hi! I'm DocMind (local search mode). I have **${docs.length}** document(s) indexed across **${storedFolders.length}** permissioned folder(s). Ask me about any file, subfolder, or content inside them!`;
          }
        } else {
          const searchResults = searchDocuments(docs, trimmed, fullTexts, selectedFolderId);
          const relevantResults = searchResults.filter((r) => r.score > 0);

          let pickedResults = relevantResults;
          if (relevantResults.length > 0) {
            const topScore = relevantResults[0].score;
            pickedResults =
              topScore >= 200
                ? relevantResults.filter((r) => r.score >= Math.max(100, topScore * 0.25))
                : relevantResults;
            pickedResults = pickedResults.slice(0, 3);
            topDocs = pickedResults.map((r) => r.doc);
          }

          if (pickedResults.length === 0) {
            replyText = buildLocalAnswer(trimmed, [], docs, storedFolders);
          } else if (!isGeminiKeyConfigured()) {
            replyText = buildLocalAnswer(
              trimmed,
              pickedResults,
              docs,
              storedFolders,
              "no Groq API key configured"
            );
          } else {
            const contextParts = pickedResults.map((result, i) => {
              const doc = result.doc;
              const docText = fullTexts[doc.id] || doc.summary || "";
              const rel = doc.relativePath || "";
              const parentDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
              const directory =
                doc.directory || (parentDir ? `${doc.folder}/${parentDir}` : doc.folder);
              const location = rel ? `${doc.folder}/${rel}` : doc.folder;
              const status = doc.extractionStatus || "extracted";
              const contentExcerpt =
                docText.length > 5000
                  ? `Most relevant excerpt:\n${result.snippet}\n\nDocument start:\n${docText.slice(0, 3500)}`
                  : docText;

              return (
                `Document [${i + 1}] File Name: ${doc.name}\n` +
                `Directory: ${directory}\n` +
                `Folder Path: ${location}\n` +
                `Type: ${doc.type}\n` +
                `Extraction Status: ${status}${doc.extractionNote ? ` (${doc.extractionNote})` : ""}\n` +
                `Keywords: ${doc.tags.join(", ")}\n` +
                `Summary: ${doc.summary}\n` +
                `Extracted Content:\n${contentExcerpt}`
              );
            });
            const context = contextParts.join("\n\n---\n\n");

            try {
              replyText = await queryGeminiChat(trimmed, context, chatHistory);
            } catch (apiError) {
              console.warn("[Chat] Cloud AI failed, falling back to local answer:", apiError);
              replyText = buildLocalAnswer(
                trimmed,
                pickedResults,
                docs,
                storedFolders,
                "AI endpoint unreachable"
              );
            }
          }
        }

        const assistantMessage: ChatMessage = {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content: replyText,
          timestamp: new Date().toISOString(),
          documents: topDocs.length > 0 ? topDocs : undefined,
        };

        const updated = [...newMsgs, assistantMessage];
        setMessages(updated);
        saveStoredChatMessages(updated);
      } catch (error) {
        console.error("[Chat] Unexpected error in query flow:", error);
        const assistantMessage: ChatMessage = {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content: "Could not search your indexed folders right now. Please try again.",
          timestamp: new Date().toISOString(),
        };
        const updated = [...newMsgs, assistantMessage];
        setMessages(updated);
        saveStoredChatMessages(updated);
      } finally {
        setIsThinking(false);
      }

      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
    },
    [messages, isThinking, selectedFolderId, sessionId, folders]
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <LinearGradient colors={["#141B2D", colors.background]} style={styles.header}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.title}>DocMind</Text>
            <Text style={styles.subtitle}>
              {backendConnected
                ? "SQLite RAG Database • Keywords & Directory Search"
                : isApiKeyPresent
                  ? "Local AI Search over Permissioned Folders"
                  : "Local Search Mode over Permissioned Folders"}
            </Text>
          </View>
          <View style={styles.headerRight}>
            <Pressable
              style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}
              onPress={handleClearChat}
            >
              <Ionicons name="trash-outline" size={16} color={colors.textSecondary} />
              <Text style={styles.clearBtnText}>Clear</Text>
            </Pressable>
            <View style={[styles.statusDot, isApiKeyPresent && styles.statusOnline]}>
              <Ionicons
                name={isApiKeyPresent ? "sparkles" : "search"}
                size={18}
                color={isApiKeyPresent ? colors.accent : colors.warning}
              />
            </View>
          </View>
        </View>
      </LinearGradient>

      {!isApiKeyPresent && (
        <View style={styles.warningBanner}>
          <Ionicons name="information-circle" size={16} color={colors.warning} />
          <Text style={styles.warningText}>
            Local search fallback active. Set EXPO_PUBLIC_GROQ_API_KEY for full AI summaries.
          </Text>
        </View>
      )}

      {folders.length > 0 && (
        <View style={styles.scopeBar}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.scopeChips}
          >
            <Pressable
              style={[styles.scopeChip, selectedFolderId === null && styles.scopeChipActive]}
              onPress={() => setSelectedFolderId(null)}
            >
              <Ionicons
                name="layers-outline"
                size={12}
                color={selectedFolderId === null ? colors.primary : colors.textMuted}
              />
              <Text
                style={[
                  styles.scopeChipText,
                  selectedFolderId === null && styles.scopeChipTextActive,
                ]}
              >
                All Folders
              </Text>
            </Pressable>
            {folders.map((folder) => (
              <Pressable
                key={folder.id}
                style={[
                  styles.scopeChip,
                  selectedFolderId === folder.id && styles.scopeChipActive,
                ]}
                onPress={() => setSelectedFolderId(folder.id)}
              >
                <Ionicons
                  name="folder-outline"
                  size={12}
                  color={selectedFolderId === folder.id ? colors.primary : colors.textMuted}
                />
                <Text
                  style={[
                    styles.scopeChipText,
                    selectedFolderId === folder.id && styles.scopeChipTextActive,
                  ]}
                >
                  {folder.name}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={0}
      >
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={styles.messages}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
        >
          {messages.map((msg) => (
            <ChatBubble key={msg.id} message={msg} />
          ))}
          {isThinking && (
            <View style={styles.thinking}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={styles.thinkingText}>Searching indexed folders...</Text>
            </View>
          )}
        </ScrollView>

        {!isThinking && messages.length <= 1 && (
          <QuickPromptsRow prompts={QUICK_PROMPTS} onSelect={sendMessage} />
        )}

        <ChatInput
          value={input}
          onChangeText={setInput}
          onSend={() => sendMessage(input)}
          disabled={isThinking}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  flex: {
    flex: 1,
  },
  header: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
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
  statusDot: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.border,
  },
  statusOnline: {
    borderColor: `${colors.accent}44`,
  },
  clearBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
  },
  clearBtnText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "500",
  },
  warningBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: `${colors.warning}14`,
    borderColor: `${colors.warning}33`,
    borderBottomWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
  },
  warningText: {
    color: colors.warning,
    fontSize: 12,
    flex: 1,
  },
  scopeBar: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  scopeChips: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
    gap: spacing.xs + 2,
  },
  scopeChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: 5,
    borderRadius: radius.full,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  scopeChipActive: {
    backgroundColor: `${colors.primary}22`,
    borderColor: colors.primary,
  },
  scopeChipText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "500",
  },
  scopeChipTextActive: {
    color: colors.primary,
  },
  messages: {
    padding: spacing.md,
    paddingBottom: spacing.lg,
  },
  thinking: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.md,
  },
  thinkingText: {
    color: colors.textSecondary,
    fontSize: 14,
  },
  pressed: {
    opacity: 0.8,
  },
});
