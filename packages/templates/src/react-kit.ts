import type { Files } from "@ezzo-low/graph";

/**
 * Components preinstalled in the React template, in the shadcn style: small, readable, copied into the project
 * so the person owns them. They read the theme's CSS variables through Tailwind arbitrary values, which work
 * in a real build and in the CDN Tailwind the browser preview uses. Models compose these instead of
 * inventing layouts from raw utilities.
 */
export const reactKit: Files = {
  "src/lib/cn.ts": `/** Joins class names, skipping empty ones. */
export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
`,
  "src/components/ui/button.tsx": `import type { ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

const variants: Record<Variant, string> = {
  primary: "bg-[var(--accent)] text-[var(--accent-ink)] hover:brightness-110 shadow-sm",
  secondary: "bg-[var(--surface)] text-[var(--ink)] border border-[var(--line)] hover:bg-[var(--surface-2)]",
  ghost: "text-[var(--ink)] hover:bg-[var(--surface-2)]",
  danger: "bg-[var(--danger)] text-white hover:brightness-110",
};
const sizes: Record<Size, string> = {
  sm: "h-8 px-3 text-sm",
  md: "h-10 px-4 text-sm",
  lg: "h-12 px-6 text-base",
};

export function Button({
  variant = "primary",
  size = "md",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-[var(--radius-control)] font-medium transition",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]",
        "disabled:pointer-events-none disabled:opacity-50",
        variants[variant],
        sizes[size],
        className,
      )}
      {...props}
    />
  );
}
`,
  "src/components/ui/card.tsx": `import type { HTMLAttributes } from "react";
import { cn } from "../../lib/cn";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-[var(--radius)] border border-[var(--line)] bg-[var(--surface)] shadow-[shadow:var(--shadow)]",
        className,
      )}
      {...props}
    />
  );
}
export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col gap-1 p-6 pb-0", className)} {...props} />;
}
export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn("text-lg font-semibold leading-tight", className)} {...props} />;
}
export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-sm text-[var(--muted)]", className)} {...props} />;
}
export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("p-6", className)} {...props} />;
}
export function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex items-center gap-2 border-t border-[var(--line)] px-6 py-4", className)}
      {...props}
    />
  );
}
`,
  "src/components/ui/input.tsx": `import type { InputHTMLAttributes, LabelHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

const field =
  "w-full rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)] placeholder:text-[var(--muted)] transition focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-soft)] disabled:opacity-50";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(field, "h-10", className)} {...props} />;
}
export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(field, "min-h-24 py-2", className)} {...props} />;
}
export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-sm font-medium text-[var(--ink)]", className)} {...props} />;
}
/** A label, its control and an optional hint or error, stacked. */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{label}</Label>
      {children}
      {error ? (
        <p className="text-xs text-[var(--danger)]">{error}</p>
      ) : hint ? (
        <p className="text-xs text-[var(--muted)]">{hint}</p>
      ) : null}
    </div>
  );
}
`,
  "src/components/ui/badge.tsx": `import type { HTMLAttributes } from "react";
import { cn } from "../../lib/cn";

type Tone = "neutral" | "accent" | "ok" | "danger";
const tones: Record<Tone, string> = {
  neutral: "bg-[var(--surface-2)] text-[var(--muted)]",
  accent: "bg-[var(--accent-soft)] text-[var(--accent)]",
  ok: "bg-[color-mix(in_srgb,var(--ok)_15%,transparent)] text-[var(--ok)]",
  danger: "bg-[color-mix(in_srgb,var(--danger)_15%,transparent)] text-[var(--danger)]",
};

export function Badge({
  tone = "neutral",
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium", tones[tone], className)}
      {...props}
    />
  );
}
`,
  "src/components/ui/table.tsx": `import type { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { cn } from "../../lib/cn";

export function Table({ className, ...props }: HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="w-full overflow-x-auto">
      <table className={cn("w-full border-collapse text-sm", className)} {...props} />
    </div>
  );
}
export function Th({ className, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn("border-b border-[var(--line)] px-4 py-3 text-left text-sm font-medium text-[var(--muted)]", className)}
      {...props}
    />
  );
}
export function Td({ className, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn("border-b border-[var(--line)] px-4 py-3 align-middle", className)} {...props} />;
}
`,
  "src/components/ui/feedback.tsx": `import { AlertTriangle, CheckCircle2, Inbox, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

export function Spinner({ className }: { className?: string }) {
  return <Loader2 aria-hidden data-motion="essential" className={cn("size-4 animate-spin", className)} />;
}

/** A message in the flow of the page: an error, or a success. */
export function Alert({
  tone = "danger",
  title,
  children,
}: {
  tone?: "danger" | "ok";
  title: string;
  children?: ReactNode;
}) {
  const Icon = tone === "ok" ? CheckCircle2 : AlertTriangle;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex gap-3 rounded-[var(--radius)] border p-4 text-sm",
        tone === "ok"
          ? "border-[color-mix(in_srgb,var(--ok)_30%,transparent)] bg-[color-mix(in_srgb,var(--ok)_8%,transparent)]"
          : "border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)]",
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tone === "ok" ? "text-[var(--ok)]" : "text-[var(--danger)]")} />
      <div>
        <p className="font-medium">{title}</p>
        {children && <div className="mt-1 text-[var(--muted)]">{children}</div>}
      </div>
    </div>
  );
}

/** What a list shows when it has nothing yet: say why, and offer the next step. */
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-[var(--radius)] border border-dashed border-[var(--line)] px-6 py-12 text-center">
      <Inbox aria-hidden className="size-8 text-[var(--muted)]" />
      <div>
        <p className="font-medium">{title}</p>
        {description && <p className="mt-1 text-sm text-[var(--muted)]">{description}</p>}
      </div>
      {action}
    </div>
  );
}
`,
  "src/components/ui/page.tsx": `import type { ReactNode } from "react";

/** The frame of a screen: a header with the title, a one-line purpose and actions, then the content. */
export function Page({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 lg:py-16">
      <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          {description && <p className="mt-2 max-w-prose text-[var(--muted)]">{description}</p>}
        </div>
        {actions && <div className="flex gap-2">{actions}</div>}
      </header>
      {children}
    </main>
  );
}
`,
  "src/components/ui/index.ts": `export { Badge } from "./badge";
export { Button } from "./button";
export { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "./card";
export { Alert, EmptyState, Spinner } from "./feedback";
export { Field, Input, Label, Textarea } from "./input";
export { Page } from "./page";
export { Table, Td, Th } from "./table";
`,
};

/** What the model is told about the kit, so it can use it without spending a call to read the files. */
export const REACT_KIT_GUIDE = `Components in src/components/ui (import from "./components/ui" in src/App.tsx):
- Page({ title, description?, actions?, children }): the frame of every screen.
- Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter.
- Button({ variant?: "primary" | "secondary" | "ghost" | "danger", size?: "sm" | "md" | "lg" }).
- Field({ label, hint?, error?, children }) around Input or Textarea; Label.
- Table with Th and Td.
- Badge({ tone?: "neutral" | "accent" | "ok" | "danger" }).
- Alert({ tone?: "danger" | "ok", title, children? }), EmptyState({ title, description?, action? }), Spinner.
Icons: lucide-react (e.g. import { Link2, Copy } from "lucide-react"); size them with className="size-4".
For colours in your own markup use the variables, e.g. text-[var(--muted)], bg-[var(--surface)], border-[var(--line)].`;
