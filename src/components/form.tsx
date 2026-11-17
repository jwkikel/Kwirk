"use client";

import {
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from "react";

/**
 * False until React has hydrated the page. Submit buttons stay disabled until then: a click
 * before hydration would fall back to a native form submission. Forms also declare
 * method="post" so credentials can never end up in a URL, even if that happens.
 */
export function useHydrated(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}

export const card: CSSProperties = {
  border: "1px solid color-mix(in srgb, CanvasText 25%, transparent)",
  borderRadius: 8,
  padding: 16,
  marginBottom: 16,
  maxWidth: 420,
};

export function Field({
  label,
  error,
  hint,
  ...input
}: { label: string; error?: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  // useId keeps ids unique even when the same field name appears in several forms on one page.
  const autoId = useId();
  const id = input.id ?? autoId;
  const errId = `${id}-err`;
  return (
    <div style={{ marginBottom: 12 }}>
      <label htmlFor={id} style={{ display: "block", marginBottom: 4 }}>
        {label}
      </label>
      <input
        {...input}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        style={{ width: "100%", boxSizing: "border-box", padding: 6 }}
      />
      {hint && !error && <small style={{ color: "GrayText" }}>{hint}</small>}
      {error && (
        <small id={errId} style={{ color: "#d33", display: "block" }}>
          {error}
        </small>
      )}
    </div>
  );
}

export function FormError({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" data-testid="form-error" style={{ color: "#d33", margin: "0 0 12px" }}>
      {children}
    </p>
  );
}

export function FormNotice({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <p role="status" data-testid="form-notice" style={{ color: "#2a8", margin: "0 0 12px" }}>
      {children}
    </p>
  );
}
