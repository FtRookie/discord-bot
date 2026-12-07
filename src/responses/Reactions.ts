import { keywordStore } from "@/responses/KeywordStore.ts";

/** Case-insensitive substring anywhere in a message → emoji reaction. */
export const Reactions = keywordStore("reactions", "emoji");
