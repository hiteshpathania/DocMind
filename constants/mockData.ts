import { ChatMessage } from "@/constants/types";

export const initialChatMessages: ChatMessage[] = [
  {
    id: "welcome",
    role: "assistant",
    content:
      "Hi! I'm DocMind. Ask me about any document on your device — by name or by describing what's inside. For example:\n\n• \"Find my college admission letter\"\n• \"What was my electricity bill amount in March?\"\n• \"Show me my Aadhaar scan\"",
    timestamp: new Date().toISOString(),
  },
];

