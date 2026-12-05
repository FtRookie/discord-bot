import { keywordStore } from "./KeywordStore.ts";

// case-insensitive substrings matched anywhere in a message → text reply
export const Replies = keywordStore("replies", "text");
