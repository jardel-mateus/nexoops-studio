"use client";

import EmojiPicker, { EmojiStyle, SuggestionMode, Theme } from "emoji-picker-react";
import { Smile } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import portugueseEmojiData from "emoji-picker-react/dist/data/emojis-pt";

export function ConversationEmojiPicker({ onSelect, dark = false }: { onSelect: (emoji: string) => void; dark?: boolean }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);
  return (
    <span className="conversation-emoji-picker">
      <button ref={triggerRef} type="button" className="conversation-media-button" onClick={() => setOpen((value) => !value)} aria-label="Inserir emoji" aria-expanded={open} title="Inserir emoji"><Smile size={15} /></button>
      {open && <span className="conversation-emoji-popover" role="dialog" aria-label="Escolher emoji">
        <EmojiPicker
          onEmojiClick={(item) => { onSelect(item.emoji); setOpen(false); }}
          emojiData={portugueseEmojiData}
          emojiStyle={EmojiStyle.NATIVE}
          theme={dark ? Theme.DARK : Theme.LIGHT}
          suggestedEmojisMode={SuggestionMode.RECENT}
          searchPlaceHolder="Buscar emoji"
          searchPlaceholder="Buscar emoji"
          searchClearButtonLabel="Limpar busca"
          skinTonesDisabled={false}
          /* Render the complete catalog like WhatsApp Web. Lazy image loading
             left lower categories visibly empty on slower/offline installs. */
          lazyLoadEmojis={false}
          width={320}
          height={350}
          previewConfig={{ showPreview: false }}
        />
      </span>}
    </span>
  );
}
