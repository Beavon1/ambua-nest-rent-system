"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Loader2, PenLine, Type, Upload } from "lucide-react";

/**
 * Reusable signature capture.
 *
 * Three ways to sign, all producing the same value shape:
 *   • Draw   — finger/stylus/mouse on the canvas (transparent PNG on submit)
 *   • Type   — a script-font name, stored as plain text
 *   • Upload — an existing transparent PNG (scanned signature)
 *
 * The component never touches the network: the parent decides what to save, so
 * the same pad works for the agency vault, the landlord vault, the public
 * signing page and the staff-side agreement signing.
 */
export interface SignatureValue {
  signatureUrl: string;
  typedSignature: string;
  signatureKind: "drawn" | "uploaded" | "typed" | "";
}

export const EMPTY_SIGNATURE_VALUE: SignatureValue = {
  signatureUrl: "",
  typedSignature: "",
  signatureKind: "",
};

type Mode = "draw" | "type" | "upload";

const CANVAS_WIDTH = 640;
const CANVAS_HEIGHT = 220;
const MAX_BYTES = 600_000;

export function SignaturePad({
  value,
  onChange,
  defaultName = "",
  signerNameLabel = "Full name",
  onNameChange,
  compact = false,
  disabled = false,
}: {
  value: SignatureValue;
  onChange: (next: SignatureValue) => void;
  defaultName?: string;
  signerNameLabel?: string;
  onNameChange?: (name: string) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const hasInk = useRef(false);
  const [mode, setMode] = useState<Mode>(
    value.signatureKind === "typed" ? "type" : value.signatureUrl ? "draw" : "type"
  );
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Size the canvas backing store once so strokes are crisp on retina screens.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== CANVAS_WIDTH) {
      canvas.width = CANVAS_WIDTH;
      canvas.height = CANVAS_HEIGHT;
    }
  }, []);

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const begin = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.setPointerCapture?.(event.pointerId);
    drawing.current = true;
    hasInk.current = true;
    const { x, y } = point(event);
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#0f172a";
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || disabled) return;
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const { x, y } = point(event);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const end = () => {
    drawing.current = false;
    const canvas = canvasRef.current;
    if (!canvas || !hasInk.current) return;
    onChange({
      signatureUrl: canvas.toDataURL("image/png"),
      typedSignature: "",
      signatureKind: "drawn",
    });
  };

  const clear = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasInk.current = false;
    onChange(EMPTY_SIGNATURE_VALUE);
    setError(null);
  }, [onChange]);

  const handleUpload = async (file: File | null) => {
    if (!file) return;
    setError(null);
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setError("Upload a PNG (transparent background preferred).");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("That image is too large — keep it under 600 KB.");
      return;
    }
    setBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read that file"));
        reader.readAsDataURL(file);
      });
      if (!dataUrl.startsWith("data:image/")) throw new Error("That file is not an image");
      onChange({ signatureUrl: dataUrl, typedSignature: "", signatureKind: "uploaded" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read that file");
    } finally {
      setBusy(false);
    }
  };

  const commitTyped = (text: string) => {
    setName(text);
    onNameChange?.(text);
    onChange({ signatureUrl: "", typedSignature: text, signatureKind: text.trim() ? "typed" : "" });
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            { id: "draw" as const, label: "Draw", icon: PenLine },
            { id: "type" as const, label: "Type", icon: Type },
            { id: "upload" as const, label: "Upload PNG", icon: Upload },
          ]
        ).map((item) => {
          const Icon = item.icon;
          const active = mode === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              onClick={() => {
                setMode(item.id);
                if (item.id !== "type") setName(name);
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                active
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              } disabled:opacity-50`}
            >
              <Icon className="h-3 w-3" /> {item.label}
            </button>
          );
        })}
        {mode === "draw" && (
          <button
            type="button"
            onClick={clear}
            disabled={disabled}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            <Eraser className="h-3 w-3" /> Clear
          </button>
        )}
      </div>

      {mode === "draw" && (
        <div className="overflow-hidden rounded-xl border border-dashed border-slate-300 bg-white">
          <canvas
            ref={canvasRef}
            onPointerDown={begin}
            onPointerMove={move}
            onPointerUp={end}
            onPointerLeave={end}
            onPointerCancel={end}
            className={`touch-none w-full ${compact ? "h-28" : "h-40"} cursor-crosshair`}
            style={{ touchAction: "none" }}
          />
          <p className="border-t border-slate-100 px-2 py-1 text-[10px] text-slate-500">
            Sign with your finger, stylus or mouse — the drawn line becomes a transparent PNG.
          </p>
        </div>
      )}

      {mode === "type" && (
        <div className="space-y-1.5">
          <label className="block text-[10px] font-bold tracking-wide text-slate-500 uppercase">
            {signerNameLabel}
          </label>
          <input
            value={name}
            disabled={disabled}
            onChange={(event) => commitTyped(event.target.value)}
            placeholder="Type your full name"
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[13px] outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-200 disabled:bg-slate-100"
          />
          <div className="flex min-h-[52px] items-end justify-center rounded-xl border border-slate-200 bg-slate-50/60 px-3">
            <span
              className="text-2xl leading-tight text-[#064E3B] italic"
              style={{
                fontFamily:
                  '"Brush Script MT", "Segoe Script", "Snell Roundhand", "Apple Chancery", Georgia, serif',
              }}
            >
              {name || "Your signature"}
            </span>
          </div>
        </div>
      )}

      {mode === "upload" && (
        <div className="space-y-1.5">
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={disabled || busy}
            onChange={(event) => void handleUpload(event.target.files?.[0] ?? null)}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] file:mr-2 file:rounded-md file:border-0 file:bg-emerald-600 file:px-2 file:py-1 file:text-[11px] file:font-bold file:text-white"
          />
          <p className="text-[10px] text-slate-500">
            Transparent PNG, under 600 KB. A photo of a signature on white paper works too — the
            white background stays white and prints cleanly.
          </p>
          {value.signatureUrl && value.signatureKind === "uploaded" && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={value.signatureUrl}
              alt="Uploaded signature preview"
              className="max-h-20 rounded-lg border border-slate-200 bg-white object-contain p-1"
            />
          )}
        </div>
      )}

      {busy && (
        <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <Loader2 className="h-3 w-3 animate-spin" /> Reading image…
        </p>
      )}
      {error && <p className="text-[11px] font-semibold text-rose-700">{error}</p>}
      {mode !== "type" && value.signatureUrl && value.signatureKind !== "uploaded" && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={value.signatureUrl}
          alt="Signature preview"
          className="max-h-16 object-contain opacity-70"
        />
      )}
    </div>
  );
}
