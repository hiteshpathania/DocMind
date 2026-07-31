import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useCallback, useRef, useState, useEffect } from "react";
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
import { initialChatMessages } from "@/constants/mockData";
import { colors, spacing, radius } from "@/constants/theme";
import { ChatMessage } from "@/constants/types";
import { getStoredDocuments, getStoredChatMessages, saveStoredChatMessages } from "@/utils/storage";
import { queryGeminiChat, isGeminiKeyConfigured } from "@/utils/gemini";
import { searchDocuments } from "@/utils/search";

const QUICK_PROMPTS = [
  "College admission letter",
  "March electricity bill",
  "My Aadhaar scan",
  "Rent agreement details",
];

export default function ChatScreen() {
  const [messages, setMessages] = useState<ChatMessage[]>(initialChatMessages);
  const [input, setInput] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [isApiKeyPresent, setIsApiKeyPresent] = useState(true);
  const scrollRef = useRef<ScrollView>(null);

  const loadChat = async () => {
    try {
      const stored = await getStoredChatMessages();
      if (stored.length > 0) {
        setMessages(stored);
      }
      const keyPresent = isGeminiKeyConfigured();
      console.log("[Chat] Checked Gemini key presence during loadChat:", keyPresent);
      setIsApiKeyPresent(keyPresent);
    } catch (e) {
      console.error("[Chat] Failed to load chat history:", e);
    }
  };

  useEffect(() => {
    console.log("[Chat] Screen component mounted. Checking settings...");
    loadChat();
  }, []);

  const handleClearChat = async () => {
    try {
      console.log("[Chat] Clearing chat history...");
      await AsyncStorage.removeItem("docmind_chat_messages");
      setMessages(initialChatMessages);
    } catch (e) {
      console.error("[Chat] Failed to clear chat:", e);
    }
  };

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isThinking) return;

      console.log(`[Chat] sendMessage triggered. Text: "${trimmed}"`);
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
        console.log("[Chat] Verifying Gemini API Key...");
        if (!isGeminiKeyConfigured()) {
          console.error("[Chat] Gemini API Key check failed.");
          throw new Error("Gemini API Key is missing. Please configure EXPO_PUBLIC_GEMINI_API_KEY.");
        }

        console.log("[Chat] Loading local documents...");
        const docs = await getStoredDocuments();
        console.log(`[Chat] Loaded ${docs.length} local documents.`);

        const fullTextsData = await AsyncStorage.getItem("docmind_full_texts");
        const fullTexts = fullTextsData ? JSON.parse(fullTextsData) : {};

        console.log(`[Chat] Running search matching for query: "${trimmed}"`);
        const searchResults = searchDocuments(docs, trimmed, fullTexts);
        const relevantResults = searchResults.filter((r) => r.score > 0);
        console.log(`[Chat] Found ${relevantResults.length} relevant search results.`);

        // Build context from top relevant documents (even if empty)
        const topDocs = relevantResults.slice(0, 3);
        const contextParts = topDocs.map((r, i) => {
          const docText = fullTexts[r.doc.id] || "";
          return `Document [${i + 1}]: ${r.doc.name}\nContent:\n${docText.slice(0, 6000)}`;
        });
        const context = contextParts.join("\n\n");
        console.log(`[Chat] Created context. Characters length: ${context.length}`);

        // Format history for Gemini chat (alternate user and model role)
        const chatHistory: { role: "user" | "model"; parts: { text: string }[] }[] = [];
        const recentMessages = messages.slice(-6);
        for (const msg of recentMessages) {
          if (msg.id === "welcome") continue;
          chatHistory.push({
            role: msg.role === "user" ? "user" : "model",
            parts: [{ text: msg.content }],
          });
        }

        console.log("[Chat] Calling queryGeminiChat API helper...");
        const replyText = await queryGeminiChat(trimmed, context, chatHistory);
        console.log(`[Chat] queryGeminiChat returned response. Length: ${replyText.length}`);

        const assistantMessage: ChatMessage = {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content: replyText,
          timestamp: new Date().toISOString(),
          documents: topDocs.length > 0 ? topDocs.map((r) => r.doc) : undefined,
        };

        const updated = [...newMsgs, assistantMessage];
        setMessages(updated);
        saveStoredChatMessages(updated);
      } catch (error) {
        console.error("[Chat] error in query flow:", error);

        const assistantMessage: ChatMessage = {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content:
            error instanceof Error
              ? `AI Connection Error: ${error.message}`
              : "An unknown error occurred while communicating with the Gemini API.",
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
    [messages, isThinking]
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <LinearGradient colors={["#141B2D", colors.background]} style={styles.header}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.title}>DocMind</Text>
            <Text style={styles.subtitle}>Serverless Document AI Assistant</Text>
          </View>
          <View style={styles.headerRight}>
            {messages.length > 1 && (
              <Pressable
                style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}
                onPress={handleClearChat}
              >
                <Ionicons name="trash-outline" size={18} color={colors.textSecondary} />
              </Pressable>
            )}
            <View style={[styles.statusDot, isApiKeyPresent && styles.statusOnline]}>
              <Ionicons
                name={isApiKeyPresent ? "sparkles" : "alert-circle"}
                size={18}
                color={isApiKeyPresent ? colors.accent : colors.error}
              />
            </View>
          </View>
        </View>
      </LinearGradient>

      {!isApiKeyPresent && (
        <View style={styles.warningBanner}>
          <Ionicons name="warning" size={16} color={colors.warning} />
          <Text style={styles.warningText}>
            Gemini API key is not configured. Please set the EXPO_PUBLIC_GEMINI_API_KEY environment variable.
          </Text>
        </View>
      )}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 0 : 0}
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
              <Text style={styles.thinkingText}>Searching documents offline...</Text>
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
    fontSize: 13,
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
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: colors.border,
  },
  warningBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: `${colors.warning}18`,
    borderColor: `${colors.warning}33`,
    borderBottomWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  warningText: {
    color: colors.warning,
    fontSize: 12,
    flex: 1,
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

