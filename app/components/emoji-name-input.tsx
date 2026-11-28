"use client";

import { useRef, type InputHTMLAttributes } from "react";
import { ConversationEmojiPicker } from "./conversation-emoji-picker";

type EmojiNameInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  /** Picker in the document flow (inside scrolling dialogs) instead of floating. */
  inlinePicker?: boolean;
};

/** Text field with the same emoji picker as the conversations (names like "1️⃣🅰️ João 😊"). */
export function EmojiNameInput({ value, onValueChange, inlinePicker = false, className, ...inputProps }: EmojiNameInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const insert = (emoji: string) => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? value.length;
    onValueChange(`${value.slice(0, start)}${emoji}${value.slice(end)}`);
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };
  return (
    <span className={`emoji-name-field${inlinePicker ? " is-inline" : ""}${className ? ` ${className}` : ""}`}>
      <input {...inputProps} ref={inputRef} value={value} onChange={(event) => onValueChange(event.target.value)} />
      <ConversationEmojiPicker onSelect={insert} />
    </span>
  );
}
