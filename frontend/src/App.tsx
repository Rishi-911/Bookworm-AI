import { useState, useRef, useCallback, useEffect } from "react";
import axios from "axios";
import MarkdownMessage, { copyTextToClipboard } from "./components/MarkdownMessage";

// ── Constants & Config ─────────────────────────────────────────────────────
const API_BASE_URL = (
  (import.meta.env.VITE_API_URL as string | undefined)?.trim() ?? ""
).replace(/\/+$/, "");

const UPLOAD_TIMEOUT_MS = 120_000;
const QUERY_TIMEOUT_MS = 60_000;
const READY_TRANSITION_MS = 650;
const INITIAL_AI =
  "Hello, friend! I've read your file. Feel free to ask me anything. 😉";

// ── Types ──────────────────────────────────────────────────────────────────
type Step = "upload" | "processing" | "results";
type UploadPhase = "idle" | "uploading" | "processing" | "done" | "error";

interface ChatMessage {
  id: string;
  role: "user" | "ai";
  text: string;
  timestamp: string;
  isError?: boolean;
  retryQuestion?: string;
}

// ── Helpers ────────────────────────────────────────────────────────────────
function formatTimeNow(): string {
  return new Date().toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function isCanceledError(error: unknown): boolean {
  if (axios.isCancel(error)) return true;
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ERR_CANCELED"
  ) {
    return true;
  }
  return false;
}

function extractErrorMessage(
  error: unknown,
  context: "upload" | "query",
): string {
  if (axios.isAxiosError(error)) {
    if (
      error.code === "ECONNABORTED" ||
      error.message.toLowerCase().includes("timeout")
    ) {
      return context === "upload"
        ? "Upload timed out while processing the PDF. Please try again."
        : "The request timed out while waiting for an answer. Please try again.";
    }

    if (!error.response) {
      return "Unable to reach the server. Please check your connection and try again.";
    }

    const data = error.response.data as { detail?: unknown; message?: unknown } | undefined;
    if (typeof data?.detail === "string" && data.detail.trim()) {
      return data.detail.trim();
    }
    if (typeof data?.message === "string" && data.message.trim()) {
      return data.message.trim();
    }

    const status = error.response.status;
    if (status === 400) {
      return context === "upload"
        ? "The server rejected this file. Please upload a valid PDF with extractable text."
        : "The question could not be processed. Please rephrase and try again.";
    }
    if (status === 413) {
      return "This PDF is too large for the server to accept.";
    }
    if (status === 422) {
      return "Invalid request data. Please restart the upload and try again.";
    }
    if (status === 429) {
      return "Too many requests right now. Please wait a moment and try again.";
    }
    if (status >= 500) {
      return context === "upload"
        ? "The server encountered an error while processing your PDF. Please try again."
        : "The server encountered an error while generating an answer. Please try again.";
    }
  }

  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }

  return context === "upload"
    ? "Failed to upload and process the PDF. Please try again."
    : "Failed to get an answer. Please try again.";
}

async function validatePdfFile(
  file: File,
): Promise<{ file?: File; error?: string }> {
  const lowerName = file.name.toLowerCase();
  const hasPdfExt = lowerName.endsWith(".pdf");
  const mime = file.type.toLowerCase();

  if (!hasPdfExt || (mime && mime !== "application/pdf")) {
    return {
      error: "Only PDF files (.pdf) are supported. Please select a valid PDF document.",
    };
  }

  if (file.size === 0) {
    return {
      error: "This PDF file is empty (0 bytes). Please choose a non-empty PDF.",
    };
  }

  try {
    const headerBuffer = await file.slice(0, 5).arrayBuffer();
    const header = new TextDecoder("ascii").decode(headerBuffer);
    if (header !== "%PDF-") {
      return {
        error: "This file does not appear to be a valid PDF document.",
      };
    }
  } catch {
    return {
      error: "Could not read the selected file. Please try choosing it again.",
    };
  }

  // Some browsers omit MIME type on drag-and-drop; normalize so backend content_type matches.
  if (mime !== "application/pdf") {
    return {
      file: new File([file], file.name, {
        type: "application/pdf",
        lastModified: file.lastModified,
      }),
    };
  }

  return { file };
}

// ── Circuit Cube ────────────────────────────────────────────────────────────
function CircuitCube({
  size = 180,
  glowing = false,
  className = "",
}: {
  size?: number;
  glowing?: boolean;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 200 200"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`${glowing ? "cube-pulse" : ""} ${className}`}
      aria-hidden="true"
    >
      {glowing && (
        <circle
          cx="100"
          cy="100"
          r="96"
          fill="rgba(14,165,233,0.06)"
          stroke="rgba(125,211,252,0.25)"
          strokeWidth="2"
          strokeDasharray="8 6"
        />
      )}
      <rect
        x="28"
        y="28"
        width="144"
        height="144"
        rx="22"
        fill="url(#cubeGrad)"
        stroke="rgba(125,211,252,0.7)"
        strokeWidth="2"
      />
      <g stroke="rgba(20,184,166,0.6)" strokeWidth="1.5" strokeLinecap="round">
        <line x1="28" y1="72" x2="56" y2="72" />
        <line x1="56" y1="72" x2="56" y2="56" />
        <line x1="56" y1="56" x2="80" y2="56" />
        <line x1="172" y1="72" x2="144" y2="72" />
        <line x1="144" y1="72" x2="144" y2="56" />
        <line x1="144" y1="56" x2="120" y2="56" />
        <line x1="28" y1="128" x2="56" y2="128" />
        <line x1="56" y1="128" x2="56" y2="144" />
        <line x1="56" y1="144" x2="80" y2="144" />
        <line x1="172" y1="128" x2="144" y2="128" />
        <line x1="144" y1="128" x2="144" y2="144" />
        <line x1="144" y1="144" x2="120" y2="144" />
        <line x1="100" y1="28" x2="100" y2="52" />
        <line x1="100" y1="172" x2="100" y2="148" />
      </g>
      {[
        [56, 56],
        [144, 56],
        [56, 144],
        [144, 144],
      ].map(([cx, cy], i) => (
        <circle
          key={i}
          cx={cx}
          cy={cy}
          r="5"
          fill="rgba(20,184,166,0.4)"
          stroke="#14b8a6"
          strokeWidth="1.5"
        />
      ))}
      <rect
        x="72"
        y="72"
        width="56"
        height="56"
        rx="10"
        fill="rgba(186,230,253,0.5)"
        stroke="rgba(125,211,252,0.8)"
        strokeWidth="1.5"
      />
      <rect
        x="84"
        y="84"
        width="32"
        height="32"
        rx="6"
        fill="rgba(20,184,166,0.25)"
        stroke="#14b8a6"
        strokeWidth="1.2"
      />
      <circle cx="100" cy="100" r="8" fill="#14b8a6" opacity="0.9" />
      <circle cx="100" cy="100" r="4" fill="white" opacity="0.9" />
      <g transform="translate(148, 50)">
        <circle
          cx="0"
          cy="0"
          r="12"
          fill="rgba(186,230,253,0.6)"
          stroke="rgba(125,211,252,0.8)"
          strokeWidth="1.5"
        />
        <circle cx="0" cy="0" r="5" fill="rgba(20,184,166,0.5)" />
        {[0, 45, 90, 135, 180, 225, 270, 315].map((a, i) => (
          <rect
            key={i}
            x="-2"
            y="-14"
            width="4"
            height="5"
            rx="1"
            fill="rgba(125,211,252,0.9)"
            transform={`rotate(${a})`}
          />
        ))}
      </g>
      <g transform="translate(52, 150)">
        <circle
          cx="0"
          cy="0"
          r="10"
          fill="rgba(186,230,253,0.5)"
          stroke="rgba(125,211,252,0.7)"
          strokeWidth="1.5"
        />
        <circle cx="0" cy="0" r="4" fill="rgba(20,184,166,0.4)" />
        {[0, 60, 120, 180, 240, 300].map((a, i) => (
          <rect
            key={i}
            x="-2"
            y="-12"
            width="4"
            height="4"
            rx="1"
            fill="rgba(125,211,252,0.8)"
            transform={`rotate(${a})`}
          />
        ))}
      </g>
      <circle cx="100" cy="38" r="3.5" fill="#38bdf8" opacity="0.8" />
      <circle cx="100" cy="162" r="3.5" fill="#38bdf8" opacity="0.8" />
      <defs>
        <linearGradient
          id="cubeGrad"
          x1="28"
          y1="28"
          x2="172"
          y2="172"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="rgba(224,242,254,0.9)" />
          <stop offset="100%" stopColor="rgba(186,230,253,0.7)" />
        </linearGradient>
      </defs>
    </svg>
  );
}

// Open-door cube (step 3)
function OpenCube({ size = 200 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 220 220"
      fill="none"
      aria-hidden="true"
    >
      <ellipse cx="110" cy="160" rx="70" ry="18" fill="rgba(20,184,166,0.12)" />
      <rect
        x="30"
        y="40"
        width="150"
        height="150"
        rx="22"
        fill="url(#openGrad)"
        stroke="rgba(125,211,252,0.7)"
        strokeWidth="2"
      />
      <g stroke="rgba(20,184,166,0.5)" strokeWidth="1.5" strokeLinecap="round">
        <line x1="30" y1="88" x2="55" y2="88" />
        <line x1="55" y1="88" x2="55" y2="70" />
        <line x1="180" y1="88" x2="155" y2="88" />
        <line x1="155" y1="88" x2="155" y2="70" />
        <line x1="30" y1="140" x2="55" y2="140" />
        <line x1="55" y1="140" x2="55" y2="158" />
        <line x1="180" y1="140" x2="155" y2="140" />
        <line x1="155" y1="140" x2="155" y2="158" />
      </g>
      <rect
        x="72"
        y="80"
        width="58"
        height="100"
        rx="6"
        fill="url(#doorGlow)"
        stroke="rgba(20,184,166,0.7)"
        strokeWidth="1.5"
      />
      <g transform="translate(72,80) skewX(-18) scaleX(0.38)">
        <rect
          width="58"
          height="100"
          rx="6"
          fill="rgba(186,230,253,0.6)"
          stroke="rgba(125,211,252,0.8)"
          strokeWidth="1.5"
        />
        <line
          x1="18"
          y1="20"
          x2="18"
          y2="80"
          stroke="rgba(20,184,166,0.4)"
          strokeWidth="1.2"
        />
        <circle
          cx="42"
          cy="50"
          r="4"
          fill="rgba(20,184,166,0.5)"
          stroke="#14b8a6"
        />
      </g>
      {[
        [55, 70],
        [155, 70],
        [55, 158],
        [155, 158],
      ].map(([cx, cy], i) => (
        <circle
          key={i}
          cx={cx}
          cy={cy}
          r="5"
          fill="rgba(20,184,166,0.35)"
          stroke="#14b8a6"
          strokeWidth="1.5"
        />
      ))}
      <defs>
        <linearGradient
          id="openGrad"
          x1="30"
          y1="40"
          x2="180"
          y2="190"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="rgba(224,242,254,0.9)" />
          <stop offset="100%" stopColor="rgba(186,230,253,0.7)" />
        </linearGradient>
        <linearGradient
          id="doorGlow"
          x1="0"
          y1="0"
          x2="0"
          y2="100"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="rgba(20,184,166,0.5)" />
          <stop offset="100%" stopColor="rgba(14,165,233,0.3)" />
        </linearGradient>
      </defs>
    </svg>
  );
}

// PDF file icon
function PdfIcon({ size = 80 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 90 110" fill="none" aria-hidden="true">
      <rect
        x="4"
        y="4"
        width="68"
        height="88"
        rx="10"
        fill="url(#pdfGrad)"
        stroke="rgba(125,211,252,0.8)"
        strokeWidth="2"
      />
      <path
        d="M48 4 L72 28 L48 28 Z"
        fill="rgba(186,230,253,0.8)"
        stroke="rgba(125,211,252,0.6)"
        strokeWidth="1.5"
      />
      <rect x="12" y="48" width="48" height="22" rx="5" fill="rgba(14,165,233,0.85)" />
      <text
        x="36"
        y="63"
        textAnchor="middle"
        fill="white"
        fontFamily="Outfit,sans-serif"
        fontWeight="700"
        fontSize="11"
      >
        PDF
      </text>
      <line
        x1="16"
        y1="82"
        x2="56"
        y2="82"
        stroke="rgba(125,211,252,0.6)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <line
        x1="16"
        y1="90"
        x2="44"
        y2="90"
        stroke="rgba(125,211,252,0.4)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <ellipse
        cx="38"
        cy="8"
        rx="20"
        ry="10"
        fill="rgba(186,230,253,0.6)"
        filter="url(#pdfBlur)"
      />
      <defs>
        <linearGradient
          id="pdfGrad"
          x1="4"
          y1="4"
          x2="72"
          y2="92"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="rgba(224,242,254,0.95)" />
          <stop offset="100%" stopColor="rgba(186,230,253,0.85)" />
        </linearGradient>
        <filter id="pdfBlur">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
    </svg>
  );
}

// ── Upload Step ─────────────────────────────────────────────────────────────
function UploadStep({
  onUpload,
  validationError,
  onClearError,
  onValidationError,
}: {
  onUpload: (file: File) => void;
  validationError: string | null;
  onClearError: () => void;
  onValidationError: (msg: string) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const [validating, setValidating] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const processSelectedFiles = async (files: FileList | null) => {
    if (validating) return;
    if (!files || files.length === 0) return;

    if (files.length > 1) {
      onValidationError("Please upload one PDF file at a time.");
      return;
    }

    const candidate = files[0];
    setValidating(true);
    onClearError();
    try {
      const result = await validatePdfFile(candidate);
      if (result.error || !result.file) {
        onValidationError(result.error ?? "Please select a valid PDF file.");
        return;
      }
      onUpload(result.file);
    } finally {
      setValidating(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    void processSelectedFiles(e.dataTransfer.files);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    void processSelectedFiles(files);
    // Reset input value so re-selecting the same file triggers onChange.
    e.target.value = "";
  };

  const openFilePicker = () => {
    if (!validating) {
      inputRef.current?.click();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openFilePicker();
    }
  };

  return (
    <div className="flex flex-col items-center gap-6 w-full">
      {/* Step header */}
      <div className="text-center">
        <p
          className="text-xs font-semibold tracking-widest uppercase mb-1"
          style={{ color: "#0ea5e9" }}
        >
          Step 1
        </p>
        <h2 className="step-label text-3xl md:text-4xl" style={{ color: "#0c4a6e" }}>
          <span className="italic">CATCH</span> the file!
        </h2>
      </div>

      {/* Main illustration row */}
      <div className="relative w-full flex flex-col sm:flex-row items-center sm:items-end justify-center gap-6 sm:gap-8 md:gap-16 py-2">
        {/* Upload box */}
        <div className="flex flex-col items-center gap-2">
          <div
            role="button"
            tabIndex={0}
            aria-label="Upload a PDF file by clicking or dragging and dropping"
            aria-disabled={validating}
            className={`upload-dashed rounded-2xl flex flex-col items-center justify-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${dragOver ? "drag-over" : ""} ${validating ? "opacity-70 pointer-events-none" : ""}`}
            style={{ width: 150, height: 120 }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOver(false);
              }
            }}
            onDrop={handleDrop}
            onClick={openFilePicker}
            onKeyDown={handleKeyDown}
          >
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#38bdf8"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <p className="text-xs font-semibold mt-2" style={{ color: "#0369a1" }}>
              {validating ? "CHECKING…" : "DROP PDF"}
            </p>
            <p className="text-[10px] mt-0.5" style={{ color: "#0284c7" }}>
              or click to browse
            </p>
          </div>
          <p
            className="mono text-[10px] tracking-widest uppercase"
            style={{ color: "#0284c7" }}
          >
            PDF Files Only
          </p>
          <input
            ref={inputRef}
            type="file"
            className="hidden"
            onChange={handleFileChange}
            accept=".pdf,application/pdf"
          />
        </div>

        {/* Floating PDF */}
        <div className="float-slow relative flex items-center justify-center sm:my-auto">
          <div style={{ filter: "drop-shadow(0 8px 24px rgba(14,165,233,0.35))" }}>
            <PdfIcon size={72} />
          </div>
        </div>

        {/* Vault cube */}
        <div className="relative hidden sm:block">
          <div
            className="absolute -inset-4 rounded-full"
            style={{
              background:
                "radial-gradient(circle, rgba(125,211,252,0.25) 0%, transparent 70%)",
            }}
          />
          <CircuitCube size={130} glowing />
          <div className="absolute -top-3 left-0 right-0 flex justify-center">
            <div className="result-dot" />
          </div>
        </div>
      </div>

      {/* Validation error alert */}
      {validationError && (
        <div
          role="alert"
          className="alert-error rounded-2xl px-4 py-3 w-full max-w-md flex items-start gap-3 shadow-sm slide-up"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="shrink-0 mt-0.5"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <p className="text-xs sm:text-sm leading-snug flex-1">{validationError}</p>
          <button
            type="button"
            onClick={onClearError}
            aria-label="Dismiss error"
            className="text-red-700/70 hover:text-red-900 transition-colors cursor-pointer shrink-0"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {/* Step 2 teaser */}
      <div className="text-center sm:text-right w-full sm:pr-4 md:pr-16">
        <p
          className="text-xs font-semibold tracking-widest uppercase"
          style={{ color: "#0ea5e9" }}
        >
          Step 2
        </p>
        <h3 className="step-label text-xl md:text-2xl" style={{ color: "#0c4a6e" }}>
          <span className="italic">PROCESS</span>
          <br />
          in the data vault!
        </h3>
      </div>
    </div>
  );
}

// ── Processing Step ─────────────────────────────────────────────────────────
function ProcessingStep({
  fileName,
  fileSize,
  phase,
  uploadProgress,
  errorMessage,
  onRetry,
  onCancel,
}: {
  fileName: string;
  fileSize: number;
  phase: UploadPhase;
  uploadProgress: number | null;
  errorMessage: string | null;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const isError = phase === "error";
  const isUploadingWithPercent = phase === "uploading" && uploadProgress !== null;
  const isIndeterminate =
    phase === "processing" || (phase === "uploading" && uploadProgress === null);
  const isDone = phase === "done";

  const statusLabel = isError
    ? "Upload failed"
    : isDone
      ? "Indexed & ready!"
      : isUploadingWithPercent
        ? "Uploading PDF…"
        : "Processing & indexing PDF…";

  const statusDetail = isError
    ? errorMessage ?? "Something went wrong while processing your PDF."
    : isDone
      ? "Opening your chat session…"
      : isUploadingWithPercent
        ? "Sending your document to the server."
        : "Extracting text, generating embeddings, and indexing vectors. This may take a moment.";

  return (
    <div className="flex flex-col items-center gap-6 sm:gap-8 w-full">
      <div className="text-center px-2 max-w-xl w-full">
        <p
          className="text-xs font-semibold tracking-widest uppercase mb-1"
          style={{ color: isError ? "#dc2626" : "#0ea5e9" }}
        >
          Step 2
        </p>
        <h2 className="step-label text-3xl md:text-4xl" style={{ color: "#0c4a6e" }}>
          <span className="italic">PROCESS</span> in the data vault!
        </h2>
        {fileName && (
          <p
            className="text-sm mt-2 font-medium truncate"
            style={{ color: "#0369a1" }}
            title={`${fileName} (${formatFileSize(fileSize)})`}
          >
            {fileName}{" "}
            <span className="mono text-xs opacity-75">
              · {formatFileSize(fileSize)}
            </span>
          </p>
        )}
      </div>

      {/* Animated cube */}
      <div className="relative flex items-center justify-center my-2">
        <div
          className="absolute rounded-full pointer-events-none"
          style={{
            background: isError
              ? "radial-gradient(circle, rgba(248,113,113,0.18) 0%, transparent 70%)"
              : "radial-gradient(circle, rgba(14,165,233,0.16) 0%, transparent 70%)",
            width: 240,
            height: 240,
          }}
        />
        {!isError && (
          <>
            <div
              className="absolute w-48 h-48 sm:w-56 sm:h-56 rounded-full border-2 border-dashed spin-anim pointer-events-none"
              style={{ borderColor: "rgba(125,211,252,0.4)" }}
            />
            <div
              className="absolute w-60 h-60 sm:w-68 sm:h-68 rounded-full border border-dashed spin-reverse-slow pointer-events-none"
              style={{ borderColor: "rgba(20,184,166,0.25)" }}
            />
          </>
        )}
        <CircuitCube size={156} glowing={!isError} className="sm:w-[176px] sm:h-[176px]" />
      </div>

      {/* Single unified status/progress card */}
      {isError ? (
        <div
          role="alert"
          className="alert-error rounded-2xl p-5 w-full max-w-md shadow-lg flex flex-col gap-4 slide-up"
        >
          <div className="flex items-start gap-3">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className="shrink-0 mt-0.5"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <div className="min-w-0">
              <p className="text-sm font-bold" style={{ fontFamily: "Outfit,sans-serif" }}>
                {statusLabel}
              </p>
              <p className="text-xs sm:text-sm mt-1 leading-relaxed break-words">
                {statusDetail}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="pill-btn px-3.5 py-2 rounded-xl"
            >
              CHOOSE ANOTHER PDF
            </button>
            <button
              type="button"
              onClick={onRetry}
              className="send-btn text-white text-xs font-semibold px-4 py-2 rounded-xl"
              style={{ fontFamily: "Outfit,sans-serif", letterSpacing: "0.04em" }}
            >
              RETRY UPLOAD
            </button>
          </div>
        </div>
      ) : (
        <div
          className="glass-strong rounded-2xl p-5 w-full max-w-sm shadow-lg"
          aria-live="polite"
        >
          <div className="flex justify-between items-center gap-3 mb-3">
            <span
              className="text-sm font-semibold truncate"
              style={{ color: "#0369a1", fontFamily: "Outfit,sans-serif" }}
            >
              {statusLabel}
            </span>
            <span
              className="mono text-xs sm:text-sm font-bold shrink-0"
              style={{ color: isDone ? "#0d9488" : "#0ea5e9" }}
            >
              {isDone
                ? "100%"
                : isUploadingWithPercent
                  ? `${uploadProgress}%`
                  : "Indexing"}
            </span>
          </div>

          <div
            className="w-full h-2.5 rounded-full overflow-hidden relative"
            style={{ background: "rgba(125,211,252,0.22)" }}
            role="progressbar"
            aria-label={statusLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              isDone ? 100 : isUploadingWithPercent ? uploadProgress : undefined
            }
          >
            {isIndeterminate ? (
              <div className="h-full rounded-full progress-indeterminate" />
            ) : (
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${isDone ? 100 : (uploadProgress ?? 0)}%`,
                  background: "linear-gradient(90deg,#38bdf8,#14b8a6)",
                  boxShadow: "0 0 10px rgba(14,165,233,0.5)",
                }}
              />
            )}
          </div>

          <p className="text-xs mt-2.5 leading-relaxed" style={{ color: "#475569" }}>
            {statusDetail}
          </p>

          <div className="flex items-center justify-between mt-3 pt-3 border-t border-sky-200/50">
            <div className="flex items-center gap-3">
              <span
                className="mono text-[10px] uppercase tracking-wider font-semibold"
                style={{
                  color:
                    phase === "uploading" || phase === "processing" || isDone
                      ? "#0ea5e9"
                      : "#94a3b8",
                }}
              >
                1. Upload
              </span>
              <span
                className="mono text-[10px] uppercase tracking-wider font-semibold"
                style={{
                  color:
                    phase === "processing" || isDone ? "#0d9488" : "#94a3b8",
                }}
              >
                2. Index
              </span>
            </div>
            {!isDone && (
              <button
                type="button"
                onClick={onCancel}
                className="text-[11px] font-semibold text-sky-700 hover:text-sky-900 underline underline-offset-2 cursor-pointer"
                style={{ fontFamily: "Outfit,sans-serif" }}
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Thinking Icon ───────────────────────────────────────────────────────────
function ThinkingIcon({ size = 28 }: { size?: number }) {
  return (
    <div
      className="relative flex items-center justify-center shrink-0 rounded-full"
      style={{
        width: size,
        height: size,
        background: "linear-gradient(135deg, rgba(56,189,248,0.22) 0%, rgba(20,184,166,0.22) 100%)",
        border: "1px solid rgba(56,189,248,0.4)",
      }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        className="absolute inset-0 thinking-ring"
        fill="none"
      >
        <circle
          cx="16"
          cy="16"
          r="14"
          stroke="url(#thinkRingGrad)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray="28 60"
        />
        <defs>
          <linearGradient id="thinkRingGrad" x1="0" y1="0" x2="32" y2="32">
            <stop offset="0%" stopColor="#0ea5e9" />
            <stop offset="100%" stopColor="#14b8a6" />
          </linearGradient>
        </defs>
      </svg>
      <svg
        width={Math.round(size * 0.54)}
        height={Math.round(size * 0.54)}
        viewBox="0 0 24 24"
        fill="url(#sparkleGrad)"
        className="thinking-sparkle"
      >
        <path d="M12 2l2.15 6.35L20.5 10.5l-6.35 2.15L12 19l-2.15-6.35L3.5 10.5l6.35-2.15L12 2z" />
        <defs>
          <linearGradient id="sparkleGrad" x1="3" y1="2" x2="21" y2="20">
            <stop offset="0%" stopColor="#0ea5e9" />
            <stop offset="100%" stopColor="#14b8a6" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
}

// ── Results Step ────────────────────────────────────────────────────────────
function ResultsStep({
  fileName,
  fileSize,
  messages,
  isQuerying,
  onRetryQuery,
  onRestart,
}: {
  fileName: string;
  fileSize: number;
  messages: ChatMessage[];
  isQuerying: boolean;
  onRetryQuery: (errorMessageId: string, question: string) => void;
  onRestart: () => void;
}) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lastMessageRef = useRef<HTMLDivElement>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const rafId = window.requestAnimationFrame(() => {
      if (isQuerying) {
        container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
        return;
      }

      const lastMsg = messages[messages.length - 1];
      if (!lastMsg || lastMsg.id === "ai-0") return;

      if (lastMsg.role === "user") {
        container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
        return;
      }

      const lastEl = lastMessageRef.current;
      if (!lastEl) return;

      // If the AI response is tall, align its top near the top of the viewport instead of jumping to the end.
      const fitsInView = lastEl.offsetHeight + 24 <= container.clientHeight;
      if (fitsInView) {
        container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
      } else {
        const targetTop =
          container.scrollTop +
          (lastEl.getBoundingClientRect().top -
            container.getBoundingClientRect().top) -
          12;
        container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      }
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [messages, isQuerying]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyMessage = async (msg: ChatMessage) => {
    const ok = await copyTextToClipboard(msg.text);
    if (!ok) return;
    setCopiedId(msg.id);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedId(null);
      copyTimerRef.current = null;
    }, 1800);
  };

  const displayMeta = fileSize > 0 ? `${fileName} (${formatFileSize(fileSize)})` : fileName;

  return (
    <div className="flex flex-col items-center gap-4 sm:gap-6 w-full max-w-5xl mx-auto">
      <div className="text-center px-2 max-w-2xl w-full">
        <p
          className="text-xs font-semibold tracking-widest uppercase mb-1"
          style={{ color: "#0ea5e9" }}
        >
          Step 3
        </p>
        <h2 className="step-label text-2xl sm:text-3xl md:text-4xl" style={{ color: "#0c4a6e" }}>
          <span className="italic">GIVE</span> the results!
        </h2>
        <p
          className="text-xs sm:text-sm mt-1 truncate"
          style={{ color: "#0369a1" }}
          title={displayMeta}
        >
          {fileName}
          {fileSize > 0 && (
            <span className="mono text-[11px] opacity-75">
              {" "}· {formatFileSize(fileSize)}
            </span>
          )}{" "}
          · Indexed
        </p>
      </div>

      {/* Layout row: Open cube on left (desktop) + Chat card on right */}
      <div className="flex flex-col lg:flex-row items-center lg:items-stretch justify-between gap-6 lg:gap-10 w-full px-1 sm:px-4">
        {/* Open cube */}
        <div className="hidden lg:flex float-anim items-center justify-center shrink-0 self-center">
          <OpenCube size={210} />
        </div>

        {/* Chat card */}
        <div
          className="glass-strong rounded-3xl shadow-2xl flex-1 w-full max-w-2xl mx-auto lg:mx-0 flex flex-col overflow-hidden slide-up min-w-0 h-[56vh] min-h-[340px] max-h-[520px]"
          style={{ border: "1.5px solid rgba(125,211,252,0.6)" }}
        >
          {/* Card header */}
          <div
            className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 border-b shrink-0"
            style={{ borderColor: "rgba(125,211,252,0.28)" }}
          >
            <div className="min-w-0 flex-1">
              <p
                className="text-sm font-bold"
                style={{ color: "#0369a1", fontFamily: "Outfit,sans-serif" }}
              >
                AI Assistant
              </p>
              <div className="flex items-center gap-1.5 min-w-0">
                {isQuerying ? (
                  <span
                    className="inline-block w-2.5 h-2.5 rounded-full border-2 border-sky-200 border-t-sky-500 thinking-ring shrink-0"
                    aria-hidden="true"
                  />
                ) : (
                  <div className="result-dot shrink-0" style={{ width: 6, height: 6 }} />
                )}
                <span
                  className="text-xs truncate"
                  style={{ color: isQuerying ? "#0284c7" : "#0d9488" }}
                  title={displayMeta}
                >
                  {isQuerying ? "Thinking…" : `Ready · ${fileName}`}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={onRestart}
              className="pill-btn flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-[10px] sm:text-[11px] shrink-0"
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                aria-hidden="true"
              >
                <polyline points="1 4 1 10 7 10" />
                <path d="M3.51 15a9 9 0 1 0 .49-3.1" />
              </svg>
              <span className="hidden sm:inline">RESTART UPLOAD</span>
              <span className="sm:hidden">RESTART</span>
            </button>
          </div>

          {/* Scrollable Messages */}
          <div
            ref={scrollContainerRef}
            className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 space-y-4 min-h-0"
            role="log"
            aria-live="polite"
            aria-label="Chat messages"
          >
            {messages.map((m, idx) => {
              const isUser = m.role === "user";
              const canCopy = !isUser && !m.isError && m.id !== "ai-0";
              const isLast = idx === messages.length - 1;

              return (
                <div
                  key={m.id}
                  ref={isLast ? lastMessageRef : null}
                  className={`flex ${isUser ? "justify-end" : "justify-start"} slide-up`}
                >
                  <div
                    className={`rounded-2xl px-3.5 sm:px-4 py-2.5 sm:py-3 max-w-[92%] sm:max-w-[85%] min-w-0 text-sm leading-relaxed shadow-sm ${
                      isUser
                        ? "bg-sky-100/85 text-sky-950 border border-sky-200/85"
                        : m.isError
                          ? "alert-error"
                          : "bg-white/85 text-slate-800 border border-sky-100/95"
                    }`}
                  >
                    {isUser ? (
                      <p className="whitespace-pre-wrap break-words">{m.text}</p>
                    ) : m.isError ? (
                      <div className="flex flex-col gap-2">
                        <p className="text-xs sm:text-sm leading-relaxed break-words">
                          {m.text}
                        </p>
                        {m.retryQuestion && (
                          <div className="flex justify-start">
                            <button
                              type="button"
                              disabled={isQuerying}
                              onClick={() =>
                                onRetryQuery(m.id, m.retryQuestion!)
                              }
                              className="pill-btn px-3 py-1 rounded-lg text-[10px]"
                            >
                              RETRY QUESTION
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <MarkdownMessage content={m.text} />
                    )}

                    {/* Message footer: timestamp & copy */}
                    <div
                      className={`mt-2 flex items-center gap-3 text-[10px] ${
                        isUser
                          ? "justify-end text-sky-700/70"
                          : m.isError
                            ? "justify-between text-red-700/70"
                            : "justify-between text-slate-400"
                      }`}
                    >
                      <span>{m.timestamp}</span>
                      {canCopy && (
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(m)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-sky-700 hover:bg-sky-50 transition-colors cursor-pointer font-medium"
                          aria-label="Copy response"
                        >
                          {copiedId === m.id ? (
                            <>
                              <svg
                                width="11"
                                height="11"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="#0d9488"
                                strokeWidth="2.5"
                                aria-hidden="true"
                              >
                                <polyline points="20 6 9 17 4 12" />
                              </svg>
                              <span className="text-teal-600">Copied</span>
                            </>
                          ) : (
                            <>
                              <svg
                                width="11"
                                height="11"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                aria-hidden="true"
                              >
                                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                              </svg>
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Typing indicator inside the scrollable messages area */}
            {isQuerying && (
              <div
                className="flex justify-start slide-up"
                role="status"
                aria-label="AI is thinking and generating a response"
              >
                <div className="flex items-center gap-3 px-4 py-3 rounded-2xl bg-white/88 border border-sky-200/80 shadow-sm">
                  <ThinkingIcon size={28} />
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="text-xs font-semibold"
                        style={{ color: "#0c4a6e", fontFamily: "Outfit,sans-serif" }}
                      >
                        Thinking
                      </span>
                      <div className="flex gap-1 items-center" aria-hidden="true">
                        <div className="w-1.5 h-1.5 rounded-full bg-sky-400 t1" />
                        <div className="w-1.5 h-1.5 rounded-full bg-teal-400 t2" />
                        <div className="w-1.5 h-1.5 rounded-full bg-sky-400 t3" />
                      </div>
                    </div>
                    <span className="text-[11px]" style={{ color: "#64748b" }}>
                      Searching your PDF &amp; drafting an answer…
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Root App ────────────────────────────────────────────────────────────────
export default function App() {
  const [step, setStep] = useState<Step>("upload");
  const [fileName, setFileName] = useState("");
  const [fileSize, setFileSize] = useState(0);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);

  const [uploadPhase, setUploadPhase] = useState<UploadPhase>("idle");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [isQuerying, setIsQuerying] = useState(false);

  // Refs to cancel in-flight requests and prevent stale cross-session updates.
  const sessionIdRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const queryAbortRef = useRef<AbortController | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const queryInFlightRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-resize the query textarea so long text wraps and stays visible without scrolling horizontally.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, 140);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 140 ? "auto" : "hidden";
  }, [chatInput]);

  const cancelPendingWork = useCallback(() => {
    sessionIdRef.current += 1;

    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
    }
    if (queryAbortRef.current) {
      queryAbortRef.current.abort();
      queryAbortRef.current = null;
    }
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    queryInFlightRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingWork();
    };
  }, [cancelPendingWork]);

  const startUpload = useCallback(
    async (file: File) => {
      cancelPendingWork();
      const sessionId = sessionIdRef.current;

      setLastFile(file);
      setFileName(file.name);
      setFileSize(file.size);
      setDocumentId(null);
      setMessages([]);
      setChatInput("");
      setIsQuerying(false);
      setUploadError(null);
      setUploadProgress(0);
      setUploadPhase("uploading");
      setStep("processing");

      if (!API_BASE_URL) {
        setUploadPhase("error");
        setUploadProgress(null);
        setUploadError(
          "API URL is not configured. Please set VITE_API_URL in the frontend environment.",
        );
        return;
      }

      const controller = new AbortController();
      uploadAbortRef.current = controller;

      const formData = new FormData();
      formData.append("file", file);

      try {
        const response = await axios.post<{
          document_id?: string;
          source?: string;
          message?: string;
        }>(`${API_BASE_URL}/upload_file`, formData, {
          timeout: UPLOAD_TIMEOUT_MS,
          signal: controller.signal,
          onUploadProgress: (progressEvent) => {
            if (sessionId !== sessionIdRef.current) return;

            if (
              typeof progressEvent.total === "number" &&
              progressEvent.total > 0
            ) {
              const pct = Math.min(
                100,
                Math.round((progressEvent.loaded / progressEvent.total) * 100),
              );
              setUploadProgress(pct);
              setUploadPhase(pct >= 100 ? "processing" : "uploading");
            } else {
              // No Content-Length/total available: show honest indeterminate animation.
              setUploadProgress(null);
              setUploadPhase("processing");
            }
          },
        });

        if (sessionId !== sessionIdRef.current) return;

        const returnedId =
          typeof response.data?.document_id === "string"
            ? response.data.document_id.trim()
            : "";

        if (!returnedId) {
          throw new Error(
            "The server did not return a valid document ID. Please try uploading again.",
          );
        }

        uploadAbortRef.current = null;
        setDocumentId(returnedId);
        setUploadProgress(100);
        setUploadPhase("done");

        transitionTimerRef.current = window.setTimeout(() => {
          transitionTimerRef.current = null;
          if (sessionId !== sessionIdRef.current) return;
          setMessages([
            {
              id: "ai-0",
              role: "ai",
              text: INITIAL_AI,
              timestamp: formatTimeNow(),
            },
          ]);
          setStep("results");
        }, READY_TRANSITION_MS);
      } catch (error) {
        if (sessionId !== sessionIdRef.current || isCanceledError(error)) {
          return;
        }
        uploadAbortRef.current = null;
        setUploadPhase("error");
        setUploadProgress(null);
        setUploadError(extractErrorMessage(error, "upload"));
      }
    },
    [cancelPendingWork],
  );

  const handleRetryUpload = useCallback(() => {
    if (lastFile) {
      void startUpload(lastFile);
    }
  }, [lastFile, startUpload]);

  const executeQuery = useCallback(
    async (question: string, options?: { replaceErrorId?: string }) => {
      const trimmed = question.trim();
      if (!trimmed) return;
      if (step !== "results" || !documentId || uploadPhase !== "done") return;
      if (queryInFlightRef.current) return;

      const sessionId = sessionIdRef.current;
      const activeDocId = documentId;

      queryInFlightRef.current = true;
      setIsQuerying(true);

      if (options?.replaceErrorId) {
        setMessages((prev) =>
          prev.filter((msg) => msg.id !== options.replaceErrorId),
        );
      } else {
        const userMsg: ChatMessage = {
          id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: "user",
          text: trimmed,
          timestamp: formatTimeNow(),
        };
        setMessages((prev) => [...prev, userMsg]);
        setChatInput("");
      }

      if (!API_BASE_URL) {
        queryInFlightRef.current = false;
        setIsQuerying(false);
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "ai",
            text: "API URL is not configured. Please set VITE_API_URL in the frontend environment.",
            timestamp: formatTimeNow(),
            isError: true,
            retryQuestion: trimmed,
          },
        ]);
        return;
      }

      const controller = new AbortController();
      queryAbortRef.current = controller;

      try {
        const response = await axios.post<{ answer?: string }>(
          `${API_BASE_URL}/ask_query`,
          {
            question: trimmed,
            document_id: activeDocId,
          },
          {
            timeout: QUERY_TIMEOUT_MS,
            signal: controller.signal,
          },
        );

        if (sessionId !== sessionIdRef.current) return;

        const answer =
          typeof response.data?.answer === "string"
            ? response.data.answer.trim()
            : "";

        if (!answer) {
          throw new Error("The server returned an empty answer. Please try again.");
        }

        const aiMsg: ChatMessage = {
          id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: "ai",
          text: answer,
          timestamp: formatTimeNow(),
        };
        setMessages((prev) => [...prev, aiMsg]);
      } catch (error) {
        if (sessionId !== sessionIdRef.current || isCanceledError(error)) {
          return;
        }
        const errorMsg: ChatMessage = {
          id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: "ai",
          text: extractErrorMessage(error, "query"),
          timestamp: formatTimeNow(),
          isError: true,
          retryQuestion: trimmed,
        };
        setMessages((prev) => [...prev, errorMsg]);
      } finally {
        if (sessionId === sessionIdRef.current) {
          queryAbortRef.current = null;
          queryInFlightRef.current = false;
          setIsQuerying(false);
        }
      }
    },
    [step, documentId, uploadPhase],
  );

  const handleRetryQuery = useCallback(
    (errorMessageId: string, question: string) => {
      void executeQuery(question, { replaceErrorId: errorMessageId });
    },
    [executeQuery],
  );

  const handleRestart = useCallback(() => {
    cancelPendingWork();
    setStep("upload");
    setFileName("");
    setFileSize(0);
    setLastFile(null);
    setDocumentId(null);
    setUploadPhase("idle");
    setUploadProgress(null);
    setUploadError(null);
    setMessages([]);
    setChatInput("");
    setIsQuerying(false);
  }, [cancelPendingWork]);

  const isIndexed =
    step === "results" && Boolean(documentId) && uploadPhase === "done";
  const canSend = isIndexed && !isQuerying && chatInput.trim().length > 0;

  const handleFormSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSend) return;
    void executeQuery(chatInput);
  };

  const handleTextareaKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (canSend) {
        void executeQuery(chatInput);
      }
    }
  };

  const navStatusLabel =
    uploadPhase === "error"
      ? "Upload failed"
      : step === "processing"
        ? uploadPhase === "uploading"
          ? "Uploading…"
          : uploadPhase === "done"
            ? "Indexed"
            : "Processing…"
        : isIndexed
          ? "Indexed"
          : null;

  const inputPlaceholder = isIndexed
    ? isQuerying
      ? "Waiting for response…"
      : "Ask me anything about your PDF!"
    : step === "processing"
      ? uploadPhase === "error"
        ? "Fix the upload error to start chatting…"
        : "Processing your PDF before chat opens…"
      : "Upload and index a PDF to ask questions…";

  return (
    <div className="page-bg min-h-dvh flex flex-col">
      {/* Top nav bar */}
      <nav
        className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4"
        style={{ borderBottom: "1px solid rgba(125,211,252,0.25)" }}
      >
        <div className="flex items-center gap-2.5">
          <span
            className="text-sm sm:text-base font-extrabold tracking-tight"
            style={{ color: "#0c4a6e", fontFamily: "Outfit,sans-serif" }}
          >
            Bookworm<span style={{ color: "#0ea5e9" }}>-AI</span>
          </span>
        </div>
        <div className="flex items-center gap-3">
          {navStatusLabel && (
            <div
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full glass"
              style={{
                border:
                  uploadPhase === "error"
                    ? "1px solid rgba(248,113,113,0.45)"
                    : "1px solid rgba(125,211,252,0.4)",
              }}
            >
              <div
                className={uploadPhase === "error" ? "w-2 h-2 rounded-full bg-red-500" : "result-dot"}
              />
              <span
                className="text-xs font-medium"
                style={{
                  color: uploadPhase === "error" ? "#b91c1c" : "#0369a1",
                  fontFamily: "Outfit,sans-serif",
                }}
              >
                {navStatusLabel}
              </span>
            </div>
          )}
          <div
            className="w-8 h-8 rounded-full"
            style={{
              background: "linear-gradient(135deg,#38bdf8,#14b8a6)",
              boxShadow: "0 0 12px rgba(14,165,233,0.3)",
            }}
          />
        </div>
      </nav>

      {/* Main content */}
      <main
        className={`flex-1 flex flex-col items-center justify-center px-3 sm:px-6 md:px-8 ${
          step === "results"
            ? "py-3 sm:py-5 gap-3 sm:gap-5"
            : "py-5 sm:py-8 gap-5 sm:gap-8"
        }`}
      >
        {/* Step progress dots */}
        <div className="flex items-center gap-3" aria-label="Upload progress steps">
          {(["upload", "processing", "results"] as Step[]).map((s, i) => (
            <div key={s} className="flex items-center gap-3">
              <div
                className={`w-2.5 h-2.5 rounded-full transition-all duration-500 ${step === s ? "scale-125" : ""}`}
                style={{
                  background:
                    step === s
                      ? uploadPhase === "error" && s === "processing"
                        ? "#ef4444"
                        : "#0ea5e9"
                      : ["upload", "processing", "results"].indexOf(step) > i
                        ? "#14b8a6"
                        : "rgba(125,211,252,0.35)",
                  boxShadow:
                    step === s
                      ? uploadPhase === "error" && s === "processing"
                        ? "0 0 10px rgba(239,68,68,0.55)"
                        : "0 0 10px rgba(14,165,233,0.6)"
                      : "none",
                }}
              />
              {i < 2 && (
                <div
                  className="w-8 h-px"
                  style={{ background: "rgba(125,211,252,0.35)" }}
                />
              )}
            </div>
          ))}
        </div>

        {/* Step content */}
        <div key={step} className="w-full max-w-5xl step-enter">
          {step === "upload" && (
            <UploadStep
              onUpload={(file) => void startUpload(file)}
              validationError={uploadError}
              onClearError={() => setUploadError(null)}
              onValidationError={(msg) => setUploadError(msg)}
            />
          )}
          {step === "processing" && (
            <ProcessingStep
              fileName={fileName}
              fileSize={fileSize}
              phase={uploadPhase}
              uploadProgress={uploadProgress}
              errorMessage={uploadError}
              onRetry={handleRetryUpload}
              onCancel={handleRestart}
            />
          )}
          {step === "results" && (
            <ResultsStep
              fileName={fileName}
              fileSize={fileSize}
              messages={messages}
              isQuerying={isQuerying}
              onRetryQuery={handleRetryQuery}
              onRestart={handleRestart}
            />
          )}
        </div>
      </main>

      {/* Bottom search bar — sticky and auto-expanding so full query stays visible */}
      <footer className="sticky bottom-0 z-10 px-3 sm:px-4 pb-4 sm:pb-5 pt-2 flex justify-center pointer-events-none">
        <form
          onSubmit={handleFormSubmit}
          className={`pointer-events-auto search-pill rounded-[28px] w-full max-w-2xl flex items-end gap-2.5 sm:gap-3 px-4 sm:px-5 py-2.5 sm:py-3 ${!isIndexed ? "search-pill-disabled" : ""}`}
        >
          {/* left decorative dots */}
          <div className="hidden sm:flex gap-1.5 shrink-0 mb-3.5" aria-hidden="true">
            <div
              className="w-2 h-2 rounded-full"
              style={{ background: "rgba(125,211,252,0.5)" }}
            />
            <div
              className={isIndexed ? "result-dot" : "w-2 h-2 rounded-full bg-slate-300"}
              style={{ width: 8, height: 8 }}
            />
          </div>

          <textarea
            ref={textareaRef}
            rows={1}
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            disabled={!isIndexed}
            placeholder={inputPlaceholder}
            aria-label="Ask a question about the uploaded PDF"
            className="flex-1 min-w-0 bg-transparent outline-none resize-none text-sm leading-6 py-1.5 max-h-[140px] overflow-y-auto disabled:cursor-not-allowed disabled:text-slate-400"
            style={{ color: isIndexed ? "#0369a1" : "#64748b", fontFamily: "Inter,sans-serif" }}
          />

          {/* right decorative dots */}
          <div className="hidden sm:flex gap-1.5 shrink-0 mb-3.5" aria-hidden="true">
            <div
              className={isIndexed ? "result-dot" : "w-2 h-2 rounded-full bg-slate-300"}
              style={{ width: 8, height: 8 }}
            />
            <div
              className="w-2 h-2 rounded-full"
              style={{ background: "rgba(125,211,252,0.5)" }}
            />
          </div>

          <button
            type="submit"
            disabled={!canSend}
            aria-label={isQuerying ? "AI is thinking" : "Send question"}
            className="send-btn w-9 h-9 rounded-full flex items-center justify-center shrink-0"
          >
            {isQuerying ? (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="white"
                strokeWidth="2.5"
                className="animate-spin"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" strokeOpacity="0.3" />
                <path d="M21 12a9 9 0 0 0-9-9" strokeLinecap="round" />
              </svg>
            ) : (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="white"
                strokeWidth="2.5"
                aria-hidden="true"
              >
                <line x1="22" y1="2" x2="11" y2="13" />
                <polygon points="22 2 15 22 11 13 2 9 22 2" />
              </svg>
            )}
          </button>
        </form>
      </footer>
    </div>
  );
}
