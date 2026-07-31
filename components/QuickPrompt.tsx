import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { colors, radius, spacing } from "@/constants/theme";

interface QuickPromptProps {
  label: string;
  onPress: () => void;
}

export function QuickPrompt({ label, onPress }: QuickPromptProps) {
  return (
    <Pressable
      style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
      onPress={onPress}
    >
      <Ionicons name="search" size={14} color={colors.primary} />
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pressed: {
    opacity: 0.8,
    backgroundColor: colors.surface,
  },
  text: {
    color: colors.textSecondary,
    fontSize: 13,
  },
});

interface QuickPromptsRowProps {
  prompts: string[];
  onSelect: (prompt: string) => void;
}

export function QuickPromptsRow({ prompts, onSelect }: QuickPromptsRowProps) {
  return (
    <View style={rowStyles.container}>
      {prompts.map((prompt) => (
        <QuickPrompt key={prompt} label={prompt} onPress={() => onSelect(prompt)} />
      ))}
    </View>
  );
}

const rowStyles = StyleSheet.create({
  container: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
});
