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
import { ChatMessage, DocumentItem } from "@/constants/types";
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

  const GREETINGS = [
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
  ];

  const isGreetingMessage = (msg: string): boolean => {
    const cleaned = msg.toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();
    return GREETINGS.some((g) => cleaned === g || cleaned.startsWith(g + " "));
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
        if (!isGeminiKeyConfigured()) {
          throw new Error("Groq API Key is missing. Please configure EXPO_PUBLIC_GROQ_API_KEY.");
        }

        const docs = await getStoredDocuments();
        const fullTextsData = await AsyncStorage.getItem("docmind_full_texts");
        const fullTexts = fullTextsData ? JSON.parse(fullTextsData) : {};

        let context = "";
        let topDocs: DocumentItem[] = [];
        let replyText = "";

        if (isGreetingMessage(trimmed)) {
          console.log(`[Retrieval Trace] Greeting detected ("${trimmed}"). Skipping document search.`);
          context = "Conversational chat (no document search requested). You may greet the user politely.";
          topDocs = [];

          const chatHistory: { role: "user" | "assistant"; content: string }[] = [];
          const recentMessages = messages.slice(-6);
          for (const msg of recentMessages) {
            if (msg.id === "welcome") continue;
            chatHistory.push({
              role: msg.role === "user" ? "user" : "assistant",
              content: msg.content,
            });
          }
          replyText = await queryGeminiChat(trimmed, context, chatHistory);
        } else {
          const searchResults = searchDocuments(docs, trimmed, fullTexts);
          const relevantResults = searchResults.filter((r) => r.score > 0);

          console.log(`Question: ${trimmed}`);
          console.log(`Matched documents: ${relevantResults.map((r) => r.doc.name).join(", ") || "None"}`);
          console.log(`Scores: ${searchResults.map((r) => `${r.doc.name}: ${r.score}`).join(", ") || "None"}`);

          if (relevantResults.length > 0) {
            const topScore = relevantResults[0].score;
            const filteredResults = topScore >= 200
              ? relevantResults.filter((r) => r.score >= Math.max(100, topScore * 0.25))
              : relevantResults;

            topDocs = filteredResults.slice(0, 3).map((r) => r.doc);
          } else {
            topDocs = [];
          }

          if (topDocs.length > 0) {
            // Build context from ALL matched documents
            const contextParts = topDocs.map((doc, i) => {
              const docText = fullTexts[doc.id] || doc.summary || "";
              return `Document [${i + 1}]: ${doc.name}\nType: ${doc.type}\nTags: ${doc.tags.join(", ")}\nSummary: ${doc.summary}\nExtracted Content:\n${docText.slice(0, 6000)}`;
            });
            context = contextParts.join("\n\n");

            console.log(`Context length: ${context.length}`);
            console.log(`Groq request sent: true`);

            const chatHistory: { role: "user" | "assistant"; content: string }[] = [];
            const recentMessages = messages.slice(-6);
            for (const msg of recentMessages) {
              if (msg.id === "welcome") continue;
              chatHistory.push({
                role: msg.role === "user" ? "user" : "assistant",
                content: msg.content,
              });
            }

            replyText = await queryGeminiChat(trimmed, context, chatHistory);
          } else {
            // Only return fallback when NO documents are found
            console.log("[Retrieval Trace] No relevant documents found. Returning fallback response.");
            replyText = "I couldn't find this information in your uploaded documents.";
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
        console.error("[Chat] error in query flow:", error);

        const assistantMessage: ChatMessage = {
          id: `assistant-${Date.now()}`,
          role: "assistant",
          content: "AI is temporarily unavailable.",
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
            <Text style={styles.subtitle}>Serverless Document AI Assistant (Groq LLM)</Text>
          </View>
          <View style={styles.headerRight}>
            <Pressable
              style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}
              onPress={handleClearChat}
            >
              <Ionicons name="trash-outline" size={16} color={colors.textSecondary} />
              <Text style={styles.clearBtnText}>Clear Chat</Text>
            </Pressable>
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
            Groq API key is not configured. Please set the EXPO_PUBLIC_GROQ_API_KEY environment variable.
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

