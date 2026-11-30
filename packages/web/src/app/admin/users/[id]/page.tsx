"use client";
// User activity overview (SKILLY_SPEC.md §76), platform admins only: one read-only page per
// account — the identity card with its shortcuts, a stat strip, then one collapsible section per
// category. Each section loads its rows when first opened (10, then 25 per *Show more*). Nothing
// here changes anything; every action lives on the page a row links to.
//
// The page never decides what is hidden: the API replaces a value the person hid on Profile with
// `{ hidden: true }` (or `{ off: true }` for a switched-off feature) before it is sent (§76.6).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { EmptyState, Pill, ScrollToTop, downloadFile, formatCount, useApi } from "../../../../components/ui";
import { RequireAuth } from "../../../../components/RequireAuth";
import { UserBubble } from "../../../../components/UserBubble";
import { useDateFmt, type DateFormatter } from "../../../../components/DateFormat";
import { CollapsibleCard } from "../../CollapsibleCard";
import { PREF_ADMIN_LAST_CARD, writePref } from "../../../../lib/prefs";
import { ACHIEVEMENTS, levelLabel } from "@skilly/shared/achievements";
import { visitLabel, type VisitFrequency } from "@skilly/shared/visits";
import { OVERVIEW_PAGE_FIRST, OVERVIEW_PAGE_MORE, isOverviewMasked, type OverviewMasked, type OverviewSection } from "@skilly/shared/user-overview";
// Type-only (erased at build time): the server module itself never reaches the client bundle.
import type { OverviewPage, OverviewUser, UserOverview } from "../../../../lib/userOverview";

type Item = Record<string, unknown>;
type SkillRef = { namespaceSlug: string; slug: string; title: string };

const HIDDEN = "Hidden by the user";
const OFF = "Switched off for the platform";
const maskText = (m: OverviewMasked): string => ("hidden" in m ? HIDDEN : OFF);

// ── Rows ────────────────────────────────────────────────────────────────────

function SkillLink({ skill }: { skill: SkillRef }) {
  return (
    <>
      <Link href={`/skills/${skill.namespaceSlug}/${skill.slug}`}>{skill.title}</Link>{" "}
      <span className="muted mono" style={{ fontSize: 11.5 }}>@{skill.namespaceSlug}/{skill.slug}</span>
    </>
  );
}

function Row({ main, meta, below }: { main: ReactNode; meta?: ReactNode; below?: ReactNode }) {
  return (
    <div className="ov-row" data-testid="ov-row">
      <div className="ov-main">
        {main}
        {below}
      </div>
      {meta != null && <div className="ov-meta">{meta}</div>}
    </div>
  );
}

const REVIEW_LABEL: Record<string, string> = {
  "proposal.start_review": "Started review",
  "proposal.request_changes": "Requested changes",
  "proposal.accept": "Accepted",
  "proposal.reject": "Rejected",
  "proposal.owner_accepted": "Accepted a move (owner stage)",
  "proposal.scan_override": "Overrode a scan finding",
  "proposal.policy_override": "Overrode a policy rule",
  "proposal.retargeted": "Moved to another namespace",
  "proposal.assigned": "Assigned a reviewer",
  "proposal.unassigned": "Unassigned a reviewer",
};

const KEY_LABEL: Record<string, string> = { marketplace: "Marketplace tokens", agent: "Agent keys", usage: "Usage key" };

function proposalRow(i: Item, fmt: DateFormatter, extra?: ReactNode): ReactNode {
  return (
    <Row
      main={<Link href={`/proposals/${i.id}`}>{String(i.title)}</Link>}
      meta={<>
        <span className="mono">@{String(i.namespaceSlug)}</span>
        <span className="mono">v{String(i.proposedSemver)}</span>
        <Pill tone={i.state === "accepted" ? "ok" : i.state === "rejected" ? "danger" : "muted"}>{String(i.state).replace(/_/g, " ")}</Pill>
        {extra}
        <span>{fmt.date(i.at as string)}</span>
      </>}
    />
  );
}

function messageRow(where: ReactNode, i: Item, fmt: DateFormatter): ReactNode {
  return (
    <Row
      main={where}
      below={<div className="ov-excerpt" data-testid="ov-excerpt">{String(i.excerpt ?? "")}</div>}
      meta={<span>{fmt.dateTime(i.at as string)}</span>}
    />
  );
}

/** One row of one list. The key is `section.list`, exactly the server's (§76.10). */
function renderRow(key: string, i: Item, fmt: DateFormatter): ReactNode {
  const skill = i.skill as SkillRef | undefined;
  switch (key) {
    case "proposals.proposals":
      return proposalRow(i, fmt);
    case "reviews.assigned":
      return proposalRow(i, fmt, i.dueAt ? <span>due {fmt.date(i.dueAt as string)}</span> : null);
    case "reviews.actions":
      return (
        <Row
          main={<>
            <span>{REVIEW_LABEL[String(i.action)] ?? String(i.action)}{i.withEdit ? ", with an edit" : ""}</span>{" · "}
            {i.proposalId
              ? <Link href={`/proposals/${i.proposalId}`}>{String(i.title ?? "proposal")}</Link>
              : <span className="muted mono" title="This proposal no longer exists">{String(i.targetId ?? "—")}</span>}
          </>}
          meta={<>
            {i.namespaceSlug ? <span className="mono">@{String(i.namespaceSlug)}</span> : null}
            <span>{fmt.dateTime(i.at as string)}</span>
          </>}
        />
      );
    case "skills.maintains":
      return (
        <Row
          main={<SkillLink skill={skill!} />}
          meta={<>
            <span>{i.visibility === "org" ? "org-wide" : "restricted"}</span>
            {i.archived ? <Pill tone="muted">archived</Pill> : null}
            <span>since {fmt.date(i.since as string)}</span>
          </>}
        />
      );
    case "skills.versions":
      return (
        <Row
          main={<SkillLink skill={skill!} />}
          meta={<>
            <span className="mono">v{String(i.semver)}</span>
            {i.status !== "active" ? <Pill tone="muted">{String(i.status)}</Pill> : null}
            <span>{fmt.date(i.at as string)}</span>
          </>}
        />
      );
    case "requests.requests":
      return (
        <Row
          main={<Link href={`/requests/${i.id}`}>{String(i.title)}</Link>}
          meta={<>
            <span>{i.posted && i.fulfilled ? "posted and fulfilled it" : i.fulfilled ? "fulfilled it" : "posted it"}</span>
            <Pill tone={i.state === "fulfilled" ? "ok" : "muted"}>{String(i.state)}</Pill>
            <span>{fmt.date(i.at as string)}</span>
          </>}
        />
      );
    case "ideas.suggested":
      return (
        <Row
          main={<span>{String(i.title)}</span>}
          meta={<>
            <Pill tone={i.status === "published" ? "ok" : "muted"}>{String(i.status)}{i.outcome ? `: ${String(i.outcome).replace(/_/g, " ")}` : ""}</Pill>
            <span>{fmt.date(i.at as string)}</span>
          </>}
        />
      );
    case "ideas.upvoted":
      return <Row main={<span>{String(i.title)}</span>} meta={<span>{fmt.date(i.at as string)}</span>} />;
    case "messages.discussion":
      return messageRow(<><span className="muted">{i.isReply ? "Reply on" : "Comment on"}</span> <SkillLink skill={skill!} /></>, i, fmt);
    case "messages.proposals":
      return messageRow(<><span className="muted">In the review of</span> <Link href={`/proposals/${i.proposalId}`}>{String(i.title)}</Link></>, i, fmt);
    case "messages.requests":
      return messageRow(<><span className="muted">On the request</span> <Link href={`/requests/${i.requestId}`}>{String(i.title)}</Link></>, i, fmt);
    case "directChats.peers": {
      const peer = i.peer as { userId: string; displayName: string; avatar: string | null };
      return (
        <Row
          main={<span style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
            <UserBubble name={peer.displayName} avatar={peer.avatar} userId={peer.userId} size={24} />
            <span>{peer.displayName}</span>
          </span>}
          meta={<>
            <span>sent {formatCount(Number(i.sent))}</span>
            <span>received {formatCount(Number(i.received))}</span>
            <span>{fmt.date(i.firstAt as string)} to {fmt.date(i.lastAt as string)}</span>
          </>}
        />
      );
    }
    case "installs.installed":
      return (
        <Row
          main={<SkillLink skill={skill!} />}
          meta={<>
            <span className="mono">{i.pinnedSemver ? `v${i.pinnedSemver}` : "latest"}{i.lastServedSemver && i.lastServedSemver !== i.pinnedSemver ? ` (served v${i.lastServedSemver})` : ""}</span>
            <span>{String(i.tool)}</span>
            <Pill tone={i.state === "active" ? "ok" : "muted"}>{String(i.state)}</Pill>
            <span>installed {fmt.date(i.installedAt as string)}</span>
            <span>expires {i.expiresAt ? fmt.date(i.expiresAt as string) : "never"}</span>
            <span>last fetch {i.lastFetchAt ? fmt.date(i.lastFetchAt as string) : "—"}</span>
          </>}
        />
      );
    case "installs.agent":
      return (
        <Row
          main={<SkillLink skill={skill!} />}
          meta={<>
            <span>{String(i.client).toUpperCase()}</span>
            {i.lastServedSemver ? <span className="mono">v{String(i.lastServedSemver)}</span> : null}
            <span>last sync {fmt.date(i.lastSyncAt as string)}</span>
          </>}
        />
      );
    case "installs.downloads":
      return <Row main={<SkillLink skill={skill!} />} meta={<span>first downloaded {fmt.date(i.at as string)}</span>} />;
    case "picks.ratings":
      return (
        <Row
          main={<SkillLink skill={skill!} />}
          meta={<>
            <span aria-label={`${i.stars} of 5 stars`}>{"★".repeat(Number(i.stars))}{"☆".repeat(Math.max(0, 5 - Number(i.stars)))}</span>
            {i.ratedSemver ? <span className="mono">on v{String(i.ratedSemver)}</span> : null}
            <span>{fmt.date(i.at as string)}</span>
          </>}
        />
      );
    case "picks.watches":
      return <Row main={<SkillLink skill={skill!} />} meta={<span>since {fmt.date(i.since as string)}</span>} />;
    case "picks.hypes":
      return <Row main={<SkillLink skill={skill!} />} meta={<span>{fmt.date(i.at as string)}</span>} />;
    case "picks.collections":
      return (
        <Row
          main={<Link href={`/catalog?collection=${i.id}`}>{String(i.name)}</Link>}
          meta={<>
            <span>{formatCount(Number(i.skills))} {Number(i.skills) === 1 ? "skill" : "skills"}</span>
            <span>created {fmt.date(i.at as string)}</span>
          </>}
        />
      );
    case "achievements.badges": {
      const def = ACHIEVEMENTS.find((a) => a.key === i.key);
      return <Row main={<span><span aria-hidden>{def?.glyph ?? "🏆"}</span> {def?.name ?? String(i.key)}</span>} meta={<span>earned {fmt.date(i.at as string)}</span>} />;
    }
    case "integrations.mcp":
      return (
        <Row
          main={<span>{String(i.clientName)}</span>}
          meta={<>
            <span>connected {fmt.date(i.connectedAt as string)}</span>
            <span>last used {i.lastUsedAt ? fmt.date(i.lastUsedAt as string) : "—"}</span>
            {i.revokedAt ? <Pill tone="muted">revoked {fmt.date(i.revokedAt as string)}</Pill> : null}
          </>}
        />
      );
    case "integrations.keys":
      return (
        <Row
          main={<span>{KEY_LABEL[String(i.kind)] ?? String(i.kind)}</span>}
          meta={<span>{i.kind === "usage" ? (i.held ? "held" : "none") : `${formatCount(Number(i.live))} live`}</span>}
        />
      );
    case "integrations.ai":
      return (
        <Row
          main={<span className="mono">{String(i.feature)}</span>}
          meta={<>
            <span>{formatCount(Number(i.calls))} {Number(i.calls) === 1 ? "call" : "calls"}</span>
            <span>last {fmt.date(i.lastAt as string)}</span>
          </>}
        />
      );
    case "audit.actions":
      return (
        <Row
          main={<span className="mono">{String(i.action)}</span>}
          meta={<>
            <span className="mono" style={{ overflowWrap: "anywhere" }}>{String(i.targetType)}{i.targetId ? ` ${String(i.targetId)}` : ""}</span>
            {i.namespaceSlug ? <span className="mono">@{String(i.namespaceSlug)}</span> : null}
            <span>{fmt.dateTime(i.at as string)}</span>
          </>}
        />
      );
    case "audit.events":
      return (
        <Row
          main={<span className="mono">{String(i.action)}</span>}
          meta={<>
            <span>{i.actorName ? `by ${String(i.actorName)}` : `by the system (${String(i.source)})`}</span>
            <span>{fmt.dateTime(i.at as string)}</span>
          </>}
        />
      );
    default:
      return null;
  }
}

/** The line a list shows above its rows (§76.4): a breakdown, the level, the administered namespaces. */
function metaLine(key: string, meta: Item | undefined, total: number | null): ReactNode {
  if (key === "reviews.actions") return "From the audit log.";
  if (!meta) return null;
  if (key === "proposals.proposals") {
    const by = Object.entries((meta.byState ?? {}) as Record<string, number>);
    return by.length ? by.map(([state, n]) => `${n} ${state.replace(/_/g, " ")}`).join(" · ") : null;
  }
  if (key === "skills.maintains") {
    const ns = (meta.adminNamespaces ?? []) as string[];
    if (!ns.length) return null;
    return (
      <>
        Also a maintainer of every skill in{" "}
        {ns.map((slug, idx) => (
          <span key={slug}>
            {idx > 0 ? (idx === ns.length - 1 ? " and " : ", ") : ""}
            <span className="mono">{slug}</span>
          </span>
        ))}
        , as namespace admin.
      </>
    );
  }
  if (key === "achievements.badges" && total) return levelLabel(total, !!meta.heroAt);
  return null;
}

// ── One list: its first 10 rows, then 25 per *Show more* ────────────────────

function OverviewList({ userId, section, list, title, footer }: { userId: string; section: OverviewSection; list: string; title?: string; footer?: ReactNode }) {
  const fmt = useDateFmt();
  const key = `${section}.${list}`;
  const [items, setItems] = useState<Item[]>([]);
  const [page, setPage] = useState<Pick<OverviewPage, "total" | "hasMore" | "meta" | "hidden" | "off"> | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  // Only the latest request may write state: a slow answer for a list that has since been
  // reloaded (or for a component that has gone) is dropped.
  const seq = useRef(0);
  const load = useCallback(async (offset: number, limit: number) => {
    const mine = ++seq.current;
    setLoading(true);
    setFailed(false);
    try {
      const r = await fetch(`/api/admin/users/${userId}/overview/${section}?list=${list}&limit=${limit}&offset=${offset}`);
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as OverviewPage;
      if (mine !== seq.current) return;
      setItems((prev) => (offset === 0 ? j.items : [...prev, ...j.items]));
      setPage({ total: j.total, hasMore: j.hasMore, meta: j.meta, hidden: j.hidden, off: j.off });
    } catch {
      if (mine === seq.current) setFailed(true);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [userId, section, list]);

  useEffect(() => {
    void load(0, OVERVIEW_PAGE_FIRST);
    return () => { seq.current += 1; }; // unmounted or re-keyed: drop whatever is in flight
  }, [load]);

  const masked = page?.hidden ? HIDDEN : page?.off ? OFF : null;
  const line = page && !masked ? metaLine(key, page.meta, page.total) : null;
  return (
    <div className="ov-list" data-testid={`ov-list-${section}-${list}`}>
      {title && (
        <div className="ov-list-title">
          {title}
          {/* Keys is a fixed set of three lines, not a list worth counting. */}
          {page && !masked && page.total != null && key !== "integrations.keys" ? <span className="muted"> · {formatCount(page.total)}</span> : null}
        </div>
      )}
      {line && <p className="muted ov-list-line">{line}</p>}
      {masked ? (
        <p className="muted" data-testid="ov-masked">{masked}</p>
      ) : failed && items.length === 0 ? (
        <p className="muted">
          Couldn’t load this section.{" "}
          <button type="button" className="btn btn-sm" onClick={() => void load(0, OVERVIEW_PAGE_FIRST)}>Retry</button>
        </p>
      ) : loading && items.length === 0 ? (
        <div className="skeleton" style={{ height: 38, borderRadius: 8 }} />
      ) : items.length === 0 ? (
        <p className="muted" data-testid="ov-none">None.</p>
      ) : (
        <>
          {items.map((i, idx) => <div key={`${String(i.id ?? i.key ?? i.kind ?? i.feature ?? "row")}-${idx}`}>{renderRow(key, i, fmt)}</div>)}
          {failed && <p className="muted" style={{ marginTop: 8 }}>Couldn’t load more rows.</p>}
          {page?.hasMore && (
            <button type="button" className="btn btn-sm" style={{ marginTop: 10 }} disabled={loading} onClick={() => void load(items.length, OVERVIEW_PAGE_MORE)}>
              {loading ? "Loading…" : "Show more"}
            </button>
          )}
        </>
      )}
      {footer}
    </div>
  );
}

// ── Sections (§76.4), in page order ─────────────────────────────────────────

const SECTIONS: { key: OverviewSection; title: string; lists: { key: string; title?: string }[] }[] = [
  { key: "proposals", title: "Proposals", lists: [{ key: "proposals" }] },
  // The open assignments sit above the review actions (§76.4).
  { key: "reviews", title: "Reviews", lists: [{ key: "assigned", title: "Assigned to them now" }, { key: "actions", title: "Review actions" }] },
  { key: "skills", title: "Skills", lists: [{ key: "maintains", title: "Maintains" }, { key: "versions", title: "Versions published" }] },
  { key: "requests", title: "Requests", lists: [{ key: "requests" }] },
  { key: "ideas", title: "Feature ideas", lists: [{ key: "suggested", title: "Suggested" }, { key: "upvoted", title: "Upvoted" }] },
  { key: "messages", title: "Comments and messages", lists: [{ key: "discussion", title: "Skill discussion" }, { key: "proposals", title: "Proposal threads" }, { key: "requests", title: "Request threads" }] },
  { key: "directChats", title: "Direct chats", lists: [{ key: "peers" }] },
  { key: "installs", title: "Installs", lists: [{ key: "installed", title: "Installed" }, { key: "agent", title: "Agent installs" }, { key: "downloads", title: "Downloads" }] },
  { key: "picks", title: "Picks", lists: [{ key: "ratings", title: "Ratings" }, { key: "watches", title: "Watches" }, { key: "hypes", title: "Hypes" }, { key: "collections", title: "Collections" }] },
  { key: "achievements", title: "Achievements", lists: [{ key: "badges" }] },
  { key: "integrations", title: "Integrations", lists: [{ key: "mcp", title: "MCP clients" }, { key: "keys", title: "Keys" }, { key: "ai", title: "AI use" }] },
  { key: "audit", title: "Audit trail", lists: [{ key: "actions", title: "Actions they took" }, { key: "events", title: "Events about their account" }] },
];

/** The six numbers of the stat strip (§76.3). Each opens its section and scrolls to it. */
const STATS: { section: OverviewSection; label: string }[] = [
  { section: "proposals", label: "Proposals" },
  { section: "reviews", label: "Reviews" },
  { section: "skills", label: "Skills maintained" },
  { section: "installs", label: "Installs" },
  { section: "messages", label: "Comments and messages" },
  { section: "directChats", label: "Direct chats" },
];

const ROLE_LABEL: Record<string, string> = { platform_admin: "Platform admin", namespace_admin: "Admin", namespace_member: "Member" };

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="ov-key">{label}</dt>
      <dd className="ov-val">{children}</dd>
    </>
  );
}

/** A value that may arrive masked (§76.6): the marker's text, else the value, else a dash. */
function masked<T>(v: T | OverviewMasked, show: (value: T) => ReactNode = (value) => (value == null || value === "" ? "—" : String(value))): ReactNode {
  return isOverviewMasked(v) ? <span className="muted" data-testid="ov-masked">{maskText(v)}</span> : show(v as T);
}

function AccountBody({ user }: { user: OverviewUser }) {
  const fmt = useDateFmt();
  return (
    <dl className="ov-kv" data-testid="ov-account">
      <Field label="Status">{user.status === "active" ? "Enabled" : "Disabled"}</Field>
      <Field label="Account created">{fmt.dateTime(user.createdAt)}</Field>
      <Field label="First seen">{fmt.dateTime(user.firstSeen)}</Field>
      <Field label="Last seen">{fmt.dateTime(user.lastSeen)}</Field>
      <Field label="Last page">{user.lastSeenPage ?? "—"}</Field>
      <Field label="Visits">{masked<VisitFrequency | null>(user.visitFrequency, (v) => visitLabel(v) ?? "—")}</Field>
      <Field label="Job title">{masked(user.jobTitle)}</Field>
      <Field label="Department">{masked(user.department)}</Field>
      <Field label="Office">{masked(user.officeLocation)}</Field>
      <Field label="Platform admin">{user.isPlatformAdmin ? "Yes" : "No"}</Field>
      <Field label="Roles">
        {user.roles.length === 0 ? "None." : (
          <ul className="ov-plain">
            {user.roles.map((r, idx) => (
              <li key={`${r.role}-${r.namespaceSlug ?? "platform"}-${r.groupName}-${idx}`}>
                {ROLE_LABEL[r.role] ?? r.role}
                {r.namespaceSlug ? <> of <span className="mono">{r.namespaceSlug}</span></> : null}
                <span className="muted"> · via {r.groupName}</span>
              </li>
            ))}
          </ul>
        )}
        {user.status !== "active" && user.roles.length > 0 ? <div className="muted" style={{ fontSize: 12 }}>Roles apply only while the account is enabled.</div> : null}
      </Field>
      <Field label="Groups">{user.groups.length ? user.groups.join(", ") : "None."}</Field>
      <Field label="Follows">
        <span data-testid="ov-follows">
          Follows {formatCount(user.follows.following)} {user.follows.following === 1 ? "person" : "people"} · followed by {formatCount(user.follows.followers)}
        </span>
      </Field>
    </dl>
  );
}

function Overview({ id }: { id: string }) {
  const { data: me, loading: meLoading, error: meError } = useApi<{ isPlatformAdmin?: boolean }>("/api/me");
  const isAdmin = me?.isPlatformAdmin === true;
  // Asked for only once the viewer is known to be a platform admin: this is the audited call (§76.8).
  const { data, error } = useApi<UserOverview>(isAdmin && id ? `/api/admin/users/${id}/overview` : null);

  // *Account* starts open; every other section starts collapsed. Nothing is remembered: each
  // visit is about a different person (§76.3). `seen` = opened at least once, so a section's
  // rows load on first open and then stay.
  const [open, setOpen] = useState<Record<string, boolean>>({ account: true });
  const [seen, setSeen] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => {
    setOpen((m) => ({ ...m, [key]: !m[key] }));
    setSeen((m) => (m[key] ? m : { ...m, [key]: true }));
  };
  const jumpTo = (key: string) => {
    setOpen((m) => ({ ...m, [key]: true }));
    setSeen((m) => (m[key] ? m : { ...m, [key]: true }));
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-last-card="ov-${key}"]`);
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    });
  };

  const [reaching, setReaching] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);

  if (!meLoading && me && !isAdmin) {
    return <EmptyState icon="🔒" title="Platform admins only" hint="A user's activity overview is restricted to platform administrators." />;
  }
  // The API's own words decide the message: 404 "not found" (unknown or erased), 403 "platform
  // admin required", anything else a real failure — never a skeleton that waits forever.
  const failure = meError ?? error;
  if (failure) {
    if (/not found/i.test(failure)) return <EmptyState icon="⚠" title="No such account" hint="This account doesn't exist here, or its info was deleted." />;
    if (/platform admin/i.test(failure)) return <EmptyState icon="🔒" title="Platform admins only" hint="A user's activity overview is restricted to platform administrators." />;
    return <EmptyState icon="⚠" title="Couldn’t load this overview" hint={failure} />;
  }
  if (!data) return <div className="skeleton" style={{ height: 260, borderRadius: "var(--radius)" }} />;

  const { user, counts, isSelf } = data;

  // "Reach out": open (or reuse) the 1:1 conversation in the messages menu (§24).
  const reachOut = async () => {
    setReaching(true);
    try {
      const r = await fetch("/api/messages/direct", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: user.userId }) });
      if (r.ok) {
        const { conversationId } = await r.json();
        window.dispatchEvent(new CustomEvent("skilly:open-conversation", { detail: { id: conversationId } }));
      }
    } finally {
      setReaching(false);
    }
  };

  const exportJson = async () => {
    setExporting(true);
    setExportErr(null);
    try {
      await downloadFile(`/api/admin/users/${user.userId}/overview/export`);
    } catch (e) {
      setExportErr(String((e as Error).message));
    } finally {
      setExporting(false);
    }
  };

  const countText = (section: OverviewSection): string | undefined => {
    const c = counts[section];
    if (c == null) return undefined;
    return isOverviewMasked(c) ? ("hidden" in c ? "hidden" : "off") : formatCount(c);
  };

  return (
    <div className="reveal" style={{ maxWidth: 900 }}>
      <ScrollToTop />
      <div className="page-head">
        <div className="eyebrow">Administration</div>
        <h1 className="page-title">User overview.</h1>
      </div>

      <section className="card card-pad reveal ov-identity" data-testid="ov-identity">
        <UserBubble name={user.displayName} avatar={user.avatar} userId={user.userId} size={52} />
        <div className="profile-id" style={{ minWidth: 0, flex: "1 1 220px" }}>
          <div style={{ fontSize: 18, fontWeight: 600, overflowWrap: "anywhere" }}>{user.displayName}</div>
          {user.email ? <a className="muted mono" style={{ fontSize: 13, overflowWrap: "anywhere" }} href={`mailto:${user.email}`}>{user.email}</a> : null}
          <div style={{ marginTop: 6 }}>
            <span className="chip" data-testid="ov-status" style={{ color: user.status === "active" ? "var(--accent-2)" : "var(--muted)", borderColor: user.status === "active" ? "var(--accent-2)" : "var(--line)" }}>
              {user.status === "active" ? "Enabled" : "Disabled"}
            </span>
          </div>
        </div>
        <div className="ov-shortcuts">
          {!isSelf && user.status === "active" && (
            <button type="button" className="btn btn-sm" disabled={reaching} onClick={() => void reachOut()}>{reaching ? "…" : "Reach out"}</button>
          )}
          <Link className="btn btn-sm" href={`/audit?actor=${user.userId}`} data-testid="ov-audit-link">Audit log</Link>
          {!isSelf && (
            // §76.7: the Administration page opens its Delete User Info card with this person in
            // the picker. Nothing is deleted until the admin completes the typed confirmation.
            <Link className="btn btn-sm" href={`/admin?deleteUser=${user.userId}`} data-testid="ov-delete-link" onClick={() => writePref(PREF_ADMIN_LAST_CARD, "deleteuser")}>
              Delete user info
            </Link>
          )}
          <button
            type="button" className="btn btn-sm btn-primary" disabled={exporting} onClick={() => void exportJson()} data-testid="ov-export"
            title="Downloads everything on this page as a JSON file. Treat it as personal data."
          >
            {exporting ? "Exporting…" : "Export"}
          </button>
        </div>
        {exportErr && <div style={{ flexBasis: "100%", fontSize: 13, color: "var(--danger)" }}>{exportErr}</div>}
      </section>

      <div className="stat-row ov-stats reveal" data-testid="ov-stats">
        {STATS.map((s) => (
          <button key={s.section} type="button" className="stat ov-stat" onClick={() => jumpTo(s.section)} data-testid={`ov-stat-${s.section}`}>
            <div className="stat-num">{countText(s.section) ?? "—"}</div>
            <div className="stat-label">{s.label}</div>
          </button>
        ))}
      </div>

      <CollapsibleCard cardId="ov-account" title="Account" open={!!open.account} onToggle={() => toggle("account")}>
        <AccountBody user={user} />
      </CollapsibleCard>

      {SECTIONS.map((s) => (
        <CollapsibleCard key={s.key} cardId={`ov-${s.key}`} title={s.title} summary={countText(s.key)} open={!!open[s.key]} onToggle={() => toggle(s.key)}>
          {seen[s.key] || open[s.key]
            ? s.lists.map((l) => (
                <OverviewList
                  key={l.key} userId={user.userId} section={s.key} list={l.key} title={l.title}
                  footer={s.key === "audit" && l.key === "actions"
                    ? <p style={{ marginTop: 10, fontSize: 13 }}><Link href={`/audit?actor=${user.userId}`}>Open in the Audit log →</Link></p>
                    : undefined}
                />
              ))
            : null}
        </CollapsibleCard>
      ))}
    </div>
  );
}

/** Keyed by the account: moving between two overviews (Back, Forward) starts from a clean page —
 *  no open sections, rows or in-flight answers carried over from the previous person. */
function OverviewRoute() {
  const { id } = useParams<{ id: string }>();
  return <Overview key={id} id={id} />;
}

export default function UserOverviewPage() {
  return (
    <RequireAuth>
      <OverviewRoute />
    </RequireAuth>
  );
}
