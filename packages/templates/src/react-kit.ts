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
  "src/components/ui/layout.tsx": `import { ImageIcon } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/cn";

const tones = {
  plain: "",
  muted: "bg-[var(--surface-2)]",
  accent: "bg-[var(--accent-soft)]",
};
const widths = { prose: "max-w-3xl", normal: "max-w-5xl", wide: "max-w-7xl" };

/** One band of a page: a full-width background, with the content centred at a width. */
export function Section({
  tone = "plain",
  width = "normal",
  className,
  children,
  ...props
}: HTMLAttributes<HTMLElement> & { tone?: keyof typeof tones; width?: keyof typeof widths }) {
  return (
    <section className={cn("w-full py-16 sm:py-24", tones[tone], className)} {...props}>
      <div className={cn("mx-auto w-full px-4 sm:px-6", widths[width])}>{children}</div>
    </section>
  );
}

/** Text beside media, stacked on phones. The media goes on the end side unless side is "start". */
export function Split({
  media,
  side = "end",
  className,
  children,
}: {
  media: ReactNode;
  side?: "start" | "end";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("grid items-center gap-8 md:grid-cols-2 md:gap-12", className)}>
      <div className={cn("flex flex-col gap-4", side === "start" && "md:order-2")}>{children}</div>
      <div className={cn(side === "start" && "md:order-1")}>{media}</div>
    </div>
  );
}

/** Running text at a width that stays easy to read. */
export function Prose({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex max-w-[65ch] flex-col gap-4 leading-relaxed", className)} {...props} />;
}

const ratios = { square: "aspect-square", video: "aspect-video", portrait: "aspect-[3/4]", landscape: "aspect-[4/3]" };

/** An image at a fixed shape. Without src it is a placeholder, labelled with the alt text, for the person to replace. */
export function Media({
  src,
  alt,
  ratio = "landscape",
  className,
}: {
  src?: string;
  alt: string;
  ratio?: keyof typeof ratios;
  className?: string;
}) {
  return (
    <div className={cn("overflow-hidden rounded-[var(--radius)] bg-[var(--surface-2)]", ratios[ratio], className)}>
      {src ? (
        <img src={src} alt={alt} className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 border border-dashed border-[var(--line)] rounded-[var(--radius)] p-4 text-center text-sm text-[var(--muted)]">
          <ImageIcon aria-hidden className="size-6" />
          <span>{alt}</span>
        </div>
      )}
    </div>
  );
}
`,
  "src/components/ui/data.tsx": `import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/** A figure from the site's data, with what it counts. The value comes from the backend or the person, never made up. */
export function Stat({ value, label, className }: { value: ReactNode; label: string; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <span className="text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
      <span className="text-sm text-[var(--muted)]">{label}</span>
    </div>
  );
}

/** Names of partners or customers the person gave, as text: no logos nobody supplied. Nothing when there are none. */
export function NameRow({ names, label, className }: { names: string[]; label?: string; className?: string }) {
  if (names.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {label && <p className="text-sm text-[var(--muted)]">{label}</p>}
      <ul className="flex flex-wrap gap-x-8 gap-y-2 font-medium text-[var(--muted)]">
        {names.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </div>
  );
}
`,
  "src/components/ui/index.ts": `export { Badge } from "./badge";
export { Button } from "./button";
export { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "./card";
export { NameRow, Stat } from "./data";
export { Alert, EmptyState, Spinner } from "./feedback";
export { Field, Input, Label, Textarea } from "./input";
export { Media, Prose, Section, Split } from "./layout";
export { Page } from "./page";
export { Table, Td, Th } from "./table";
`,
};

/**
 * Two rules on what a page is made of, told only with the layout pieces (D6 in docs/web-templates-anti-slop.md):
 * the eval found every page built as a stack of cards, with invented addresses and phone numbers.
 */
export const CONTENT_RULES = `Build page content from these; use cards only for repeated items in a list (products, posts, people).`;

/**
 * The ban list (D3 in docs/web-templates-anti-slop.md), told to every site with the kit. Only lines aimed at
 * what the eval still found on the models' pages; the tells they no longer write (gradients, emoji, hype words)
 * are left to the checks.
 */
export const COPY_RULES = `Copy:
- Start the page with its heading: no small label, badge or tagline above the h1.
- Write plain sentences, without em dashes.
- State only facts the request or the backend gives. Never invent addresses, phone numbers, emails or opening hours, nor anything else about the business (where it is, what it is registered as, the areas it serves, how fast it replies, features the backend does not offer): write a short placeholder in brackets such as "[Your address]" or "[Opening hours]" for the person to fill in.
- Write every line for the site's visitors. Never a note to the owner ("edit this list", "replace these times"), and no placeholder that describes what to write ("[A sentence about the bakery]"): leave that part out.`;

/**
 * The layout pieces, told apart from the rest of the guide because sites made before them lack the file: the
 * model is told about them only when the file is there (see `hasLayout`).
 */
export const REACT_LAYOUT_GUIDE = `Layout pieces in src/components/ui/layout.tsx (import them from that file):
- Section({ tone?: "plain" | "muted" | "accent", width?: "prose" | "normal" | "wide", children }): one band of the page.
- Split({ media, side?: "start" | "end", children }): text beside media, stacked on phones.
- Prose({ children }): running text at a readable width.
- Media({ src?, alt, ratio?: "square" | "video" | "portrait" | "landscape" }): an image; without src a placeholder the person replaces. Never invent image URLs.
A home or landing page can be a <main> holding Sections instead of a Page; the first Section holds the h1.
${CONTENT_RULES}`;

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
For colours in your own markup use the variables, e.g. text-[var(--muted)], bg-[var(--surface)], border-[var(--line)].
${COPY_RULES}`;

export const REACT_LAYOUT = {
  file: "src/components/ui/layout.tsx",
  marker: "export function Split",
  guide: REACT_LAYOUT_GUIDE,
};

/** Shown with the data pieces: they exist for real figures and names, which is exactly what models invent. */
export const DATA_RULES = `Use them only with real data: a value from the backend's response (a list's length, a total it returns) or from the person's request, and names the person gave. Never type in a figure, a customer or a logo yourself; leave the piece out when there is no such data.`;

export const REACT_DATA = {
  file: "src/components/ui/data.tsx",
  marker: "export function Stat",
  guide: `Data pieces in src/components/ui/data.tsx (import them from that file):
- Stat({ value, label }): a figure with what it counts.
- NameRow({ names, label? }): names of partners or customers, as text.
${DATA_RULES}`,
};
