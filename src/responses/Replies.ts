import { keywordStore } from "@/responses/KeywordStore.ts";

/** Case-insensitive substring anywhere in a message → text reply. */
export const Replies = keywordStore("replies", "text");
