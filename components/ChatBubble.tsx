import { Ionicons } from "@expo/vector-icons";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { colors, radius, spacing } from "@/constants/theme";
import { ChatMessage, DocumentItem } from "@/constants/types";
import { DocumentCard } from "./DocumentCard";
import * as Sharing from "expo-sharing";

interface ChatBubbleProps {
  message: ChatMessage;
}

function formatContent(content: string) {
  const parts = content.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <Text key={i} style={styles.bold}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    return part;
  });
}

export function ChatBubble({ message }: ChatBubbleProps) {
  const isUser = message.role === "user";

  const handleOpenDoc = async (doc: DocumentItem) => {
    const localUri = doc.localUri;
    if (!localUri) {
      Alert.alert("Error", "Local file path is missing.");
      return;
    }

    const isAvailable = await Sharing.isAvailableAsync();
    if (!isAvailable) {
      Alert.alert("Error", "Local file viewer is not supported on this platform.");
      return;
    }

    try {
      await Sharing.shareAsync(localUri);
    } catch (e) {
      console.error("Failed to open doc from bubble:", e);
    }
  };

  return (
    <View style={[styles.row, isUser && styles.rowUser]}>
      {!isUser && (
        <View style={styles.avatar}>
          <Ionicons name="sparkles" size={16} color={colors.primary} />
        </View>
      )}
      <View style={[styles.bubbleWrap, isUser && styles.bubbleWrapUser]}>
        <View style={[styles.bubble, isUser ? styles.userBubble : styles.assistantBubble]}>
          <Text style={[styles.text, isUser && styles.userText]}>{formatContent(message.content)}</Text>
        </View>
        {message.documents && message.documents.length > 0 && (
          <View style={styles.docList}>
            {message.documents.map((doc) => (
              <Pressable
                key={doc.id}
                style={({ pressed }) => [pressed && styles.pressed]}
                onPress={() => handleOpenDoc(doc)}
              >
                <DocumentCard document={doc} compact />
              </Pressable>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  rowUser: {
    flexDirection: "row-reverse",
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: radius.full,
    backgroundColor: colors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  bubbleWrap: {
    maxWidth: "82%",
    gap: spacing.sm,
  },
  bubbleWrapUser: {
    alignItems: "flex-end",
  },
  bubble: {
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 4,
  },
  userBubble: {
    backgroundColor: colors.userBubble,
    borderBottomRightRadius: 4,
  },
  assistantBubble: {
    backgroundColor: colors.assistantBubble,
    borderWidth: 1,
    borderColor: colors.border,
    borderBottomLeftRadius: 4,
  },
  text: {
    color: colors.text,
    fontSize: 15,
    lineHeight: 22,
  },
  userText: {
    color: "#FFFFFF",
  },
  bold: {
    fontWeight: "700",
  },
  docList: {
    gap: spacing.sm,
  },
  pressed: {
    opacity: 0.85,
  },
});
