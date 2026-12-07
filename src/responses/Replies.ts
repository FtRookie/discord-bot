import { keywordStore } from "@/responses/KeywordStore.ts";

// case-insensitive substrings matched anywhere in a message → text reply
export const Replies = keywordStore("replies", "text");
