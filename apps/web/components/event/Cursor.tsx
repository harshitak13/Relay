import type { CSSProperties } from "react";
import { colorFor } from "@/lib/format";

export function Cursor({ id, name, style }: { id: string; name: string; style: CSSProperties }) {
  const color = colorFor(id);
  return (
    <div className="cursor" style={style} aria-hidden>
      <svg width="16" height="18" viewBox="0 0 16 18">
        <path d="M1 1 L15 9 L8 10.5 L5 17 Z" fill={color} stroke="white" />
      </svg>
      <span style={{ background: color }}>{name}</span>
    </div>
  );
}
