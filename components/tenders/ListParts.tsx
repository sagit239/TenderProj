import Link from "next/link";
import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { buttonClasses } from "@/components/ui/Button";
import { FilterPills } from "@/components/ui/FilterPills";
import { DEPARTMENTS } from "@/lib/tenders";
import type { Department } from "@/lib/types";

// "הכול / רפואי / בטיחות" pills for a list page
export function DepartmentPills({ basePath, active }: { basePath: string; active: Department | null }) {
  return (
    <FilterPills
      label="סינון לפי מחלקה"
      active={active ?? "all"}
      pills={[
        { key: "all", label: "הכול", href: basePath },
        ...DEPARTMENTS.map((d) => ({ key: d.key, label: d.label, href: `${basePath}?dept=${d.key}` })),
      ]}
    />
  );
}

export function LoadError({ retryHref }: { retryHref: string }) {
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-control bg-accent-tint px-4 py-2.5 text-accent"
    >
      <span>לא הצלחנו לטעון את המכרזים.</span>
      <a href={retryHref} className="font-semibold underline">
        ניסיון חוזר
      </a>
    </div>
  );
}

export function EmptyState({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="rounded-card border border-line bg-white px-6 py-12 text-center shadow-card">
      <p className={`text-body text-muted ${action ? "mb-4" : ""}`}>{text}</p>
      {action}
    </div>
  );
}

export function ShowAllLink({ href }: { href: string }) {
  return (
    <Link href={href} className="font-semibold text-text underline">
      הצגת הכול
    </Link>
  );
}

export const thClass = "px-4 py-2.5 text-start font-medium";
export const tdClass = "px-4 py-2.5";

// One label/value line inside a mobile card
export function CardField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1">
      <dt className="text-muted">{label}:</dt>
      <dd>{children}</dd>
    </div>
  );
}

// The tender number under its name in a list (ADR-44); nothing when the tender has none
export function TenderNumber({ value }: { value: string | null | undefined }) {
  if (!value) return null;
  return (
    <span className="mt-0.5 block text-small font-normal text-muted">
      מספר מכרז: <bdi>{value}</bdi>
    </span>
  );
}

// Search by a part of the tender name or number. A plain GET form, so the result has its own
// address and works without JavaScript; the department filter is kept.
export function ListSearch({ action, query, keep }: { action: string; query: string; keep?: Record<string, string> }) {
  return (
    <form action={action} method="get" role="search" className="mb-4 flex max-w-[480px] items-end gap-2">
      {Object.entries(keep ?? {}).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <div className="flex flex-1 flex-col gap-1.5">
        <label htmlFor="tender-search" className="text-[13px] leading-[18px] font-semibold text-text">
          חיפוש לפי שם או מספר מכרז
        </label>
        <input
          id="tender-search"
          name="q"
          type="search"
          dir="auto"
          defaultValue={query}
          maxLength={60}
          className="min-h-11 w-full rounded-control border border-input-border bg-white px-3 text-body focus-visible:outline-2 focus-visible:outline-text md:min-h-[38px]"
        />
      </div>
      <button type="submit" className={buttonClasses("secondary")}>
        <Search size={16} strokeWidth={1.75} aria-hidden />
        חיפוש
      </button>
    </form>
  );
}
