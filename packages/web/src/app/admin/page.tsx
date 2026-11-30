"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Pill, EmptyState, LoadMoreSentinel, ScrollToTop, cachedGet, formatCount, Switch } from "../../components/ui";
import { UserBubble } from "../../components/UserBubble";
import { useDateFmt } from "../../components/DateFormat";
import { readPref, writePref, adminCardPrefKey, removePref, PREF_ADMIN_LAST_CARD } from "../../lib/prefs";
import { CollapsibleCard, CardWatchContext } from "./CollapsibleCard";
import { useLastWatched } from "../../lib/useLastWatched";
import { afterToggle } from "../../lib/lastWatched";
import { EmailCard } from "./EmailCard";
import { SystemBannerCard } from "./SystemBannerCard";
import { McpCard } from "./McpCard";
import { AiCard } from "./AiCard";
import { SearchCard } from "./SearchCard";
import { HypeCard } from "./HypeCard";
import { ContentRiskAdminCard, ContentCheckLine } from "./ContentRiskCard";
import { QualityLine } from "./QualityLine";
import { PlatformPolicyRulesCard, PolicyFlagsAdminCard } from "./PolicyCards";
import { MaintainerContactField } from "../../components/MaintainerContactField";
import { ReviewTargetField } from "../../components/ReviewTargetField";
import { NamespacePolicyRules } from "../../components/PolicyRulesEditor";
import { DeleteNamespaceDialog } from "./DeleteNamespaceDialog";
import { DEPARTMENT_POPULAR_MIN_COLLEAGUES, DEPARTMENT_POPULAR_WINDOW_DAYS } from "@skilly/shared/department-popular";

type Role = "platform_admin" | "namespace_admin" | "namespace_member";
interface Mapping { id: string; role: Role; namespaceId: string | null; groupId: string; groupDisplayName: string; groupExternalId: string }
interface Namespace {
  id: string; slug: string; displayName: string; requireReview: boolean; maintainerContact: string | null; marketplaceEnabled: boolean;
  /** §65.3 the review target in business days (null = none) and §65.7 the live proposal counts (§75.5). */
  reviewTargetDays: number | null; openProposals: number; unassignedProposals: number; overdueProposals: number;
  mappings: Mapping[];
}
interface Group { id: string; externalId: string; displayName: string }
interface ScimStatus { groupCount: number; userCount: number; lastGroupSyncAt: string | null }
interface Config { namespaces: Namespace[]; namespacesTotal: number; platformAdminMappings: Mapping[]; groups: Group[]; scim: ScimStatus; settings: { proposalsOpen: boolean; dateFormat: "eu" | "us"; duplicateEnforcement: "block" | "warn"; maxBundleBytes: number; uploadChunkBytes: number; chatPollIntervals: number[]; installMaxTtlMonths: number; maxFeaturedSkills: number; marketplacePublicEnabled: boolean; marketplaceSyncMinutes: number; marketplaceNamePrefix: string; achievementsEnabled: boolean; featureIdeasEnabled: boolean; upstreamReleasesEnabled: boolean; departmentPopularEnabled: boolean; visitsEnabled: boolean; usageInsightsEnabled: boolean } }

// Selectable max hosted-bundle upload sizes — must match BUNDLE_SIZE_OPTIONS in lib/settings.
const BUNDLE_SIZE_CHOICES: { bytes: number; label: string }[] = [
  { bytes: 100 * 1024, label: "100 KB" },
  { bytes: 1024 * 1024, label: "1 MB" },
  { bytes: 10 * 1024 * 1024, label: "10 MB" },
  { bytes: 50 * 1024 * 1024, label: "50 MB" },
  { bytes: 100 * 1024 * 1024, label: "100 MB" },
  { bytes: 200 * 1024 * 1024, label: "200 MB" },
  { bytes: 1024 * 1024 * 1024, label: "1 GB" },
];

const NS_PAGE = 100;

// Every Administration card is collapsible (§5). The page owns each card's open/closed state,
// persists it per-card (localStorage), and drives Expand all / Collapse all. Cards start collapsed.
const ADMIN_CARD_IDS = [
  "contribution", "duplicates", "upstreamreleases", "upload", "dateformat", "chatpoll", "installttl", "featuredcap", "departmentpopular",
  "systembanner", "mcp", "ai", "email", "scim", "platformadmins", "maintenance", "useroverview", "deleteuser", "namespaces", "marketplaces",
  "achievements", "visits", "usageinsights", "hype", "featureideas", "search", "contentrisk", "policyrules", "policy",
] as const;
type CardId = (typeof ADMIN_CARD_IDS)[number];

function useAdminCards() {
  // Safe to read prefs in the initializer — the cards only render after the data gate (client-side),
  // so a stored value can't cause a hydration mismatch (see lib/prefs.ts).
  const [open, setOpen] = useState<Record<CardId, boolean>>(() => {
    const init = {} as Record<CardId, boolean>;
    for (const id of ADMIN_CARD_IDS) init[id] = readPref(adminCardPrefKey(id), "0") === "1";
    return init;
  });
  const toggle = useCallback((id: CardId) => setOpen((m) => {
    const next = !m[id];
    writePref(adminCardPrefKey(id), next ? "1" : "0");
    // Last-watched card (§5): expanding remembers the card; collapsing never counts, except that
    // collapsing the remembered card clears it (lib/lastWatched.ts).
    const remembered = afterToggle(readPref(PREF_ADMIN_LAST_CARD, "") || null, id, next);
    if (remembered) writePref(PREF_ADMIN_LAST_CARD, remembered); else removePref(PREF_ADMIN_LAST_CARD);
    return { ...m, [id]: next };
  }), []);
  // Arrival auto-expand (§5): writes the card's own open preference exactly like a manual expand,
  // so the two mechanisms never disagree; leaves the last-card key as it is (it already names this card).
  const expand = useCallback((id: string) => setOpen((m) => {
    if (!(ADMIN_CARD_IDS as readonly string[]).includes(id) || m[id as CardId]) return m;
    writePref(adminCardPrefKey(id), "1");
    return { ...m, [id]: true };
  }), []);
  const setAll = useCallback((v: boolean) => setOpen(() => {
    const next = {} as Record<CardId, boolean>;
    for (const id of ADMIN_CARD_IDS) { next[id] = v; writePref(adminCardPrefKey(id), v ? "1" : "0"); }
    removePref(PREF_ADMIN_LAST_CARD); // a bulk choice is not "watching" a card (§5)
    return next;
  }), []);
  const allOpen = ADMIN_CARD_IDS.every((id) => open[id]);
  return { open, toggle, expand, setAll, allOpen };
}

const label = { display: "block", fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: "0.14em", textTransform: "uppercase", color: "var(--faint)", marginBottom: 6 } as const;

// Identity-sync (SCIM) diagnostics: shows whether Entra has provisioned groups/users, since the
// role-mapping pickers can only list groups SCIM has synced. When no groups are present it explains
// the likely cause — distinguishing "users sync but Group provisioning is off" from "nothing synced
// at all" — so an admin can self-diagnose instead of staring at an empty picker (§5).
function ScimSyncStatus({ scim, open, onToggle }: { scim: ScimStatus; open: boolean; onToggle: () => void }) {
  const fmt = useDateFmt();
  // The ok/warn pills ride in the header (as the card accessory) so a broken sync stays visible
  // even while the card is collapsed (answer 2a, §5).
  const pills = (
    <>
      <Pill tone={scim.groupCount > 0 ? "ok" : "warn"}>{scim.groupCount} {scim.groupCount === 1 ? "group" : "groups"} synced</Pill>
      <Pill tone={scim.userCount > 0 ? "ok" : "warn"}>{scim.userCount} {scim.userCount === 1 ? "user" : "users"} synced</Pill>
    </>
  );
  return (
    <CollapsibleCard cardId="scim" title="Identity sync (SCIM)" accessory={pills} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        The role mappings below bind Entra groups to roles, so the group pickers can only list groups Entra has provisioned to skilly over SCIM.
      </p>
      {scim.lastGroupSyncAt && (
        <div className="muted" style={{ fontSize: 12.5, marginBottom: scim.groupCount === 0 ? 14 : 0 }}>last group sync {fmt.dateTime(scim.lastGroupSyncAt)}</div>
      )}
      {scim.groupCount === 0 && (
        <div style={{ fontSize: 13, color: "var(--warn)", background: "var(--warn-soft)", padding: "10px 12px", borderRadius: "var(--radius-sm)", lineHeight: 1.5 }}>
          {scim.userCount > 0 ? (
            <>Users are syncing, but <strong>no Entra groups have been provisioned</strong> — so there are none to map. In Entra → your skilly Enterprise app → <strong>Provisioning</strong>, assign the security groups to the app, make sure the scope includes <strong>groups</strong> (not “users only”) and the <strong>Groups</strong> mapping is enabled, then run “Provision on demand” and reload this page.</>
          ) : (
            <>Nothing has synced from Entra yet. Confirm <strong>Provisioning is On</strong> and that the SCIM <strong>Tenant URL</strong> points at the worker’s <span className="mono">/scim/v2</span> with a <strong>Secret Token</strong> matching the worker’s <span className="mono">SCIM_BEARER_TOKEN</span>; then assign users and groups and provision.</>
          )}
        </div>
      )}
    </CollapsibleCard>
  );
}

// Smart-polling cadence (§24): a comma-separated set of seconds. The smallest is the floor — the
// open-thread interval and the conversation-list backoff's reset target — and the list walks up the
// set while quiet. Saved through /api/admin/settings, which parses/dedupes/sorts and bounds-checks.
function ChatPollSetting({ value, busy, call, open, onToggle }: { value: number[]; busy: boolean; call: (input: RequestInfo, init: RequestInit) => Promise<boolean>; open: boolean; onToggle: () => void }) {
  const saved = value.join(", ");
  const [draft, setDraft] = useState(saved);
  // Re-sync the field to the server's normalised value after a successful save (or external change).
  useEffect(() => { setDraft(saved); }, [saved]);
  const dirty = draft.trim() !== saved;
  const onSave = async () => {
    const ok = await call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatPollIntervals: draft }) });
    if (!ok) setDraft(draft); // keep the user's text on a validation error (the banner shows why)
  };
  return (
    <CollapsibleCard cardId="chatpoll" title="Chat refresh cadence" summary={`${saved}s`} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        How often the in-app messages refresh (smart polling — no WebSockets, so it works behind any corporate proxy).
        Enter a comma-separated set of seconds. The smallest is the floor: an open conversation refreshes at that rate,
        and the message list starts there too, then eases off through the larger values while quiet — snapping back to
        the floor the moment a new message arrives or you reply. Primes are the default so the polls rarely line up with
        other requests. Saved as whole seconds (1–3600), de-duplicated and sorted; takes effect on each client’s next load.
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input
          aria-label="Chat poll intervals (comma-separated seconds)"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && dirty && !busy) void onSave(); }}
          placeholder="7, 11, 17, 19, 29, 41, 53"
          className="input input-mono" style={{ flex: 1, minWidth: 260, maxWidth: 420 }}
        />
        <button className="btn btn-sm" disabled={busy || !dirty} onClick={() => void onSave()}>Save</button>
      </div>
    </CollapsibleCard>
  );
}

// Install URL expiry horizon (§23): how far ahead (calendar months) a user may set an install
// command's expiry. A positive integer 1–120, default 12. Bounds the ExpiryPicker; the mint +
// extend endpoints re-validate. Mirrors the ChatPollSetting save UX.
// Chunked-upload chunk size (§6): bundles larger than this upload in per-request pieces of this
// size (with a progress bar), so proxy body-size ceilings can't cut a large upload. A whole
// number of MB, 1–50, default 5. Lives inside the "Maximum upload size" card; mirrors the
// InstallTtlSetting save UX (free-form number + Save, server validates + banner shows errors).
function UploadChunkSetting({ valueBytes, busy, call }: { valueBytes: number; busy: boolean; call: (input: RequestInfo, init: RequestInit) => Promise<boolean> }) {
  const saved = String(Math.round(valueBytes / (1024 * 1024)));
  const [draft, setDraft] = useState(saved);
  useEffect(() => { setDraft(saved); }, [saved]);
  const dirty = draft.trim() !== saved && draft.trim() !== "";
  const onSave = async () => {
    const ok = await call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ uploadChunkMb: Number(draft.trim()) }) });
    if (!ok) setDraft(draft); // keep the user's text on a validation error (the banner shows why)
  };
  return (
    <div style={{ marginTop: 18 }}>
      <span style={label}>Upload chunk size</span>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 10 }}>
        Bundles larger than this upload in pieces of this size (with a progress bar), so a proxy’s
        request-size limit can’t cut off a large upload. Whole megabytes, 1–50; default 5. Uploads
        already in progress keep the size they started with.
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input
          type="number"
          min={1}
          max={50}
          step={1}
          aria-label="Upload chunk size (MB)"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && dirty && !busy) void onSave(); }}
          className="input input-mono" style={{ width: 110 }}
        />
        <span className="muted" style={{ fontSize: 13.5 }}>MB</span>
        <button className="btn btn-sm" disabled={busy || !dirty} onClick={() => void onSave()}>Save</button>
      </div>
    </div>
  );
}

function InstallTtlSetting({ value, busy, call, open, onToggle }: { value: number; busy: boolean; call: (input: RequestInfo, init: RequestInit) => Promise<boolean>; open: boolean; onToggle: () => void }) {
  const saved = String(value);
  const [draft, setDraft] = useState(saved);
  useEffect(() => { setDraft(saved); }, [saved]);
  const dirty = draft.trim() !== saved && draft.trim() !== "";
  const onSave = async () => {
    const n = Number(draft.trim());
    const ok = await call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ installMaxTtlMonths: n }) });
    if (!ok) setDraft(draft); // keep the user's text on a validation error (the banner shows why)
  };
  return (
    <CollapsibleCard cardId="installttl" title="Install URL expiry" summary={`${value} ${value === 1 ? "month" : "months"}`} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        How far in the future a user may set an install command’s expiry date — a whole number of calendar months (1–120,
        default 12). This bounds the date picker when minting or extending an install; “Never” stays available and is
        unaffected. Lowering it never shortens install URLs already minted — it only applies to new ones.
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input
          type="number"
          min={1}
          max={120}
          step={1}
          aria-label="Install URL expiry (months)"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && dirty && !busy) void onSave(); }}
          className="input input-mono" style={{ width: 110 }}
        />
        <span className="muted" style={{ fontSize: 13.5 }}>months</span>
        <button className="btn btn-sm" disabled={busy || !dirty} onClick={() => void onSave()}>Save</button>
      </div>
    </CollapsibleCard>
  );
}

// Achievements (§31.7). OFF hides the profile card, the hall, the hover-card count and mutes the
// notifications/toasts — but awards keep recording, so nothing is lost by switching it back on.
function AchievementsSettings({
  enabled, busy, call, open, onToggle,
}: {
  enabled: boolean;
  busy: boolean;
  call: (input: RequestInfo, init: RequestInit) => Promise<boolean>;
  open: boolean;
  onToggle: () => void;
}) {
  const patch = (body: Record<string, unknown>) =>
    call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return (
    <CollapsibleCard cardId="achievements" title="Achievements" summary={enabled ? "on" : "off"} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        Badges people earn for trying each part of skilly for the first time (installing a skill, adding a marketplace,
        connecting over MCP, asking for or proposing a skill, joining a discussion…), shown on their profile and in a
        shareable hall. Switching this off hides every badge surface and stops the &ldquo;badge earned&rdquo;
        notifications, but badges keep being recorded quietly — switch it back on and nothing is lost.
      </p>
      <Switch
        label="Show achievements"
        checked={enabled}
        disabled={busy}
        onChange={(next) => void patch({ achievementsEnabled: next })}
      />
    </CollapsibleCard>
  );
}

// Feature ideas (§60.9). The switch decides only whether users who are not platform admins may suggest
// features. The Coming soon list, the votes and the Feature ideas page stay on either way.
function FeatureIdeasSettings({
  enabled, busy, call, open, onToggle,
}: {
  enabled: boolean;
  busy: boolean;
  call: (input: RequestInfo, init: RequestInit) => Promise<boolean>;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <CollapsibleCard cardId="featureideas" title="Feature ideas" summary={enabled ? "on" : "off"} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        The Coming soon list on the What&rsquo;s new page is skilly&rsquo;s roadmap: people suggest features, you publish and
        edit them on the <a href="/admin/ideas">Feature ideas</a> page, and everyone upvotes. Off: only platform admins can
        suggest. The Coming soon list and voting stay on for everyone.
      </p>
      <Switch
        label="Everyone can suggest features"
        checked={enabled}
        disabled={busy}
        onChange={(next) => void call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ featureIdeasEnabled: next }) })}
      />
    </CollapsibleCard>
  );
}

// Upstream release alerts (§63.10). Off stops the worker's daily check of pointer skills' upstreams,
// hides the skill-page notices and sends nothing; the rows are kept. Branch drift keeps its button.
function UpstreamReleasesSettings({
  enabled, busy, call, open, onToggle,
}: {
  enabled: boolean;
  busy: boolean;
  call: (input: RequestInfo, init: RequestInit) => Promise<boolean>;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <CollapsibleCard cardId="upstreamreleases" title="Upstream releases" summary={enabled ? "on" : "off"} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        Once a day, skilly checks the repository or registry each external (pointer) skill is pinned to. When a newer
        stable release changes the skill&rsquo;s files, its maintainers are notified and can propose the update from a
        pre-filled form. Off: no checks, no notices, no notifications.
      </p>
      <Switch
        label="Check pointer skills for newer upstream releases"
        checked={enabled}
        disabled={busy}
        onChange={(next) => void call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ upstreamReleasesEnabled: next }) })}
      />
    </CollapsibleCard>
  );
}

// Popular in your department (§66.6). Off hides the home-page row for everyone at once and stops its
// query; nothing is stored for it, so turning it back on simply shows the row again.
function DepartmentPopularSettings({
  enabled, busy, call, open, onToggle,
}: {
  enabled: boolean;
  busy: boolean;
  call: (input: RequestInfo, init: RequestInit) => Promise<boolean>;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <CollapsibleCard cardId="departmentpopular" title="Popular in your department" summary={enabled ? "on" : "off"} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        A home-page row of the skills people in each person&rsquo;s department are adopting. Uses each person&rsquo;s
        department from Entra ID. A skill shows only once at least {DEPARTMENT_POPULAR_MIN_COLLEAGUES} colleagues adopted
        it in the last {DEPARTMENT_POPULAR_WINDOW_DAYS} days, and nobody is named. People who hide their directory details
        aren&rsquo;t counted.
      </p>
      <Switch
        label="Show each person the skills popular in their department"
        checked={enabled}
        disabled={busy}
        onChange={(next) => void call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ departmentPopularEnabled: next }) })}
      />
    </CollapsibleCard>
  );
}

// Visits & new users (§67.6). Off hides the hover card's Visits and New user rows and the new-user hat
// for everyone. Visit days keep being recorded (and pruned at 28 days), so switching back is instant.
function VisitsSettings({
  enabled, busy, call, open, onToggle,
}: {
  enabled: boolean;
  busy: boolean;
  call: (input: RequestInfo, init: RequestInit) => Promise<boolean>;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <CollapsibleCard cardId="visits" title="Visits & new users" summary={enabled ? "on" : "off"} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        A person&rsquo;s hover card says how often they use skilly (once a day, once a week, once a month, or in a blue
        moon), and during their first month says they&rsquo;re new while their picture wears a small propeller beanie.
        People can hide this on their profile. Off: hidden for everyone. Visits keep being recorded for 28 days, so
        switching back on shows accurate values at once.
      </p>
      <Switch
        label="Show visits and new users"
        checked={enabled}
        disabled={busy}
        onChange={(next) => void call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visitsEnabled: next }) })}
      />
    </CollapsibleCard>
  );
}

// Usage insights (§68.8). On: the next marketplace sweep ships a small reporting hook in every plugin
// (every plugin's version bumps once) and /usage gains the uses metric. People report only if they
// chose Share usage. Off removes the hook on the next sweep; recorded counts are kept either way.
function UsageInsightsSettings({
  enabled, busy, call, open, onToggle,
}: {
  enabled: boolean;
  busy: boolean;
  call: (input: RequestInfo, init: RequestInit) => Promise<boolean>;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <CollapsibleCard cardId="usageinsights" title="Usage insights" summary={enabled ? "on" : "off"} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        Maintainers see how often a skill is <em>used</em>, not only installed. When on, every Claude plugin marketplace
        plugin carries a small reporting hook; turning this on or off updates every plugin&rsquo;s version once. People
        report only if they chose <em>Share usage</em> when adding a marketplace (or on My marketplaces), and counts
        are per skill, version and day &mdash; never per person. Uses appear on the Usage dashboard, for owners only.
      </p>
      <Switch
        label="Collect usage from Claude Code plugins"
        checked={enabled}
        disabled={busy}
        onChange={(next) => void call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ usageInsightsEnabled: next }) })}
      />
    </CollapsibleCard>
  );
}

// Claude plugin marketplaces (§30). Platform admins own the PUBLIC marketplace — the one
// marketplace with no namespace behind it, carrying every org-visible skill across the platform.
// Per-namespace marketplaces are toggled by their admins on the Namespace administration page, and
// by platform admins on this page's Namespaces card (§75 — no link to /namespaces from here: a
// platform admin who follows it is redirected straight back).
// Also holds the two platform-wide knobs: the rebuild interval and the name prefix.
function MarketplaceSettings({
  settings, busy, call, open, onToggle,
}: {
  settings: { marketplacePublicEnabled: boolean; marketplaceSyncMinutes: number; marketplaceNamePrefix: string };
  busy: boolean;
  call: (input: RequestInfo, init: RequestInit) => Promise<boolean>;
  open: boolean;
  onToggle: () => void;
}) {
  const savedMinutes = String(settings.marketplaceSyncMinutes);
  const savedPrefix = settings.marketplaceNamePrefix;
  const [minutes, setMinutes] = useState(savedMinutes);
  const [prefix, setPrefix] = useState(savedPrefix);
  useEffect(() => { setMinutes(savedMinutes); }, [savedMinutes]);
  useEffect(() => { setPrefix(savedPrefix); }, [savedPrefix]);

  const patch = (body: Record<string, unknown>) =>
    call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  const togglePublic = async () => {
    if (settings.marketplacePublicEnabled) {
      // Disabling revokes every public-marketplace key. Say so before it happens — and say what
      // does NOT break, so the admin isn't guessing about consumers mid-flight.
      if (!window.confirm(
        `Disable the ${prefix}-public marketplace?\n\nIts URL stops working and every key for it is revoked, so nobody can add or update from it. Plugins already installed on people's machines keep working.`,
      )) return;
    }
    await patch({ marketplacePublicEnabled: !settings.marketplacePublicEnabled });
  };

  return (
    <CollapsibleCard
      cardId="marketplaces"
      title="Claude plugin marketplaces"
      summary={settings.marketplacePublicEnabled ? `public on · every ${settings.marketplaceSyncMinutes}m` : `public off · every ${settings.marketplaceSyncMinutes}m`}
      open={open}
      onToggle={onToggle}
    >
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        skilly can serve its catalog to Claude Code as plugin marketplaces (<code>/plugin marketplace add</code>). The
        <strong> public</strong> marketplace below carries every <strong>org-visible</strong> skill across the platform and is
        yours to switch on. Each namespace has its own marketplace for its <strong>restricted</strong> skills, toggled by
        its admins on Namespace administration, or by you on the <strong>Namespaces</strong> card on this page.
      </p>

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 18 }}>
        <span style={label}>Public marketplace</span>
        <span className="mono muted" style={{ fontSize: 12 }}>{prefix}-public</span>
        <button className="btn btn-sm" disabled={busy} onClick={() => void togglePublic()}>
          {settings.marketplacePublicEnabled ? "disable" : "enable"}
        </button>
      </div>

      <div style={{ marginTop: 18 }}>
        <span style={label}>Rebuild interval</span>
        <p className="muted" style={{ fontSize: 13.5, marginBottom: 10 }}>
          How often the worker rebuilds marketplaces whose contents changed — whole minutes, 1–1440 (default 30). A newly
          published skill appears in its marketplace within this window; rebuilding rewrites a whole repo, so it is
          deliberately not part of publishing.
        </p>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <input
            type="number"
            min={1}
            max={1440}
            step={1}
            aria-label="Marketplace rebuild interval (minutes)"
            value={minutes}
            disabled={busy}
            onChange={(e) => setMinutes(e.target.value)}
            className="input input-mono" style={{ width: 110 }}
          />
          <span className="muted" style={{ fontSize: 13.5 }}>minutes</span>
          <button
            className="btn btn-sm"
            disabled={busy || minutes.trim() === savedMinutes || minutes.trim() === ""}
            onClick={() => void patch({ marketplaceSyncMinutes: Number(minutes.trim()) })}
          >
            Save
          </button>
        </div>
      </div>

      <div style={{ marginTop: 18 }}>
        <span style={label}>Marketplace name prefix</span>
        <p className="muted" style={{ fontSize: 13.5, marginBottom: 10 }}>
          Every marketplace is named <code>&lt;prefix&gt;-&lt;namespace&gt;</code> (and <code>&lt;prefix&gt;-public</code>). Claude Code lets a
          person register only one marketplace per name, so a second skilly (a dev instance, say) must use a different
          prefix or the two collide for anyone who adds both. Changing this renames every marketplace — people who
          already added one keep working, but the name they see changes on the next update.
        </p>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <input
            aria-label="Marketplace name prefix"
            value={prefix}
            disabled={busy}
            onChange={(e) => setPrefix(e.target.value)}
            className="input input-mono" style={{ width: 180 }}
          />
          <button
            className="btn btn-sm"
            disabled={busy || prefix.trim() === savedPrefix || prefix.trim() === ""}
            onClick={() => void patch({ marketplaceNamePrefix: prefix.trim() })}
          >
            Save
          </button>
        </div>
      </div>
    </CollapsibleCard>
  );
}

// Featured-skills cap (§7): how many skills may be spotlighted in the home page's "Featured skills"
// section at once. A whole number 1–50, default 10. Enforced when an admin spotlights a skill;
// lowering it never un-features skills already pinned. Mirrors the InstallTtlSetting save UX.
function FeaturedCapSetting({ value, busy, call, open, onToggle }: { value: number; busy: boolean; call: (input: RequestInfo, init: RequestInit) => Promise<boolean>; open: boolean; onToggle: () => void }) {
  const saved = String(value);
  const [draft, setDraft] = useState(saved);
  useEffect(() => { setDraft(saved); }, [saved]);
  const dirty = draft.trim() !== saved && draft.trim() !== "";
  const onSave = async () => {
    const n = Number(draft.trim());
    const ok = await call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ maxFeaturedSkills: n }) });
    if (!ok) setDraft(draft); // keep the user's text on a validation error (the banner shows why)
  };
  return (
    <CollapsibleCard cardId="featuredcap" title="Featured skills cap" summary={`${value} ${value === 1 ? "skill" : "skills"}`} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        How many skills can be spotlighted in the home page’s <strong>Featured skills</strong> section at once — a whole
        number (1–50, default 10). When the cap is reached, spotlighting another skill is blocked until one is removed.
        Lowering it never un-features skills already pinned; it only blocks new ones until the count drops back under.
      </p>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input
          type="number"
          min={1}
          max={50}
          step={1}
          aria-label="Featured skills cap"
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && dirty && !busy) void onSave(); }}
          className="input input-mono" style={{ width: 110 }}
        />
        <span className="muted" style={{ fontSize: 13.5 }}>skills</span>
        <button className="btn btn-sm" disabled={busy || !dirty} onClick={() => void onSave()}>Save</button>
      </div>
    </CollapsibleCard>
  );
}

export default function AdminPage() {
  const [data, setData] = useState<Config | null>(null);
  const [loading, setLoading] = useState(true);
  const [nsLoading, setNsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Namespace search/filter — server-side (the list is paginated, so client-side
  // filtering of the loaded page would silently miss matches beyond it).
  const [nsQ, setNsQ] = useState("");
  const [nsQDeb, setNsQDeb] = useState("");
  const [nsReview, setNsReview] = useState<"" | "required" | "optional">("");
  const [nsTick, setNsTick] = useState(0); // bumped after mutations to re-apply the active filter
  // §72.5: the namespace whose Delete dialog is open, and the card's "Deleted @slug." line.
  const [deletingNs, setDeletingNs] = useState<Namespace | null>(null);
  const [nsNotice, setNsNotice] = useState<string | null>(null);
  // Every card is collapsible (§5): collapsed by default, remembered per browser, driven by the
  // Expand all / Collapse all control below.
  const cards = useAdminCards();
  // §76.10 `/admin?deleteUser=<userId>`: a user's activity overview hands a person to the Delete
  // User Info card. Read in a mount EFFECT, never during render: on a client-side navigation the
  // router updates the URL when it commits the new page, so `window.location` still names the
  // previous page while this component first renders. The effect also sets the last-watched card,
  // which the arrival below reads only once the data gate resolves — after this has run — so it
  // opens, scrolls to and flashes that card.
  const [deleteUserId, setDeleteUserId] = useState<string | null>(null);
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("deleteUser");
    if (id === null) return;
    if (!USER_ID_RE.test(id)) {
      // Not a user id: ignored, and stripped so it doesn't linger in the address bar.
      url.searchParams.delete("deleteUser");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      return;
    }
    writePref(PREF_ADMIN_LAST_CARD, "deleteuser");
    setDeleteUserId(id);
  }, []);
  // Last-watched card (§5): once the data gate resolves, auto-expand + scroll to + flash the card
  // the admin was last working in. Body interactions mark a card as watched via CardWatchContext.
  const lastWatched = useLastWatched({
    key: PREF_ADMIN_LAST_CARD,
    ready: !loading && data !== null && error === null,
    rendered: ADMIN_CARD_IDS,
    onArrive: cards.expand,
  });
  useEffect(() => {
    const t = setTimeout(() => setNsQDeb(nsQ.trim()), 300);
    return () => clearTimeout(t);
  }, [nsQ]);
  const filterActive = nsQDeb !== "" || nsReview !== "";

  // Initial load / post-mutation reload. `nsLimit` re-fetches every namespace the user has
  // already scrolled into view in one request, so mutations don't collapse the list.
  const reload = useCallback(async (nsLimit = NS_PAGE) => {
    try {
      const r = await fetch(`/api/admin/namespaces?nsLimit=${nsLimit}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Request failed (${r.status})`);
      setData((await r.json()) as Config);
      setError(null);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const nsFilterQs = useCallback((offset: number) => {
    const qs = new URLSearchParams({ offset: String(offset), list: "1" });
    if (nsQDeb) qs.set("q", nsQDeb);
    if (nsReview) qs.set("review", nsReview);
    return qs;
  }, [nsQDeb, nsReview]);

  // Re-fetch page 0 of the namespace list whenever the search/filter changes (or after a
  // mutation while a filter is active). Skips the very first render — the initial config
  // load already brings the unfiltered first page.
  const firstNsFetch = useRef(true);
  useEffect(() => {
    if (firstNsFetch.current) {
      firstNsFetch.current = false;
      return;
    }
    let live = true;
    setNsLoading(true);
    fetch(`/api/admin/namespaces?${nsFilterQs(0)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { namespaces: Namespace[]; namespacesTotal: number } | null) => {
        if (live && j) setData((prev) => (prev ? { ...prev, namespaces: j.namespaces, namespacesTotal: j.namespacesTotal } : prev));
      })
      .catch(() => {})
      .finally(() => live && setNsLoading(false));
    return () => {
      live = false;
    };
  }, [nsFilterQs, nsTick]);

  // Infinite scroll: append the next slug-ordered page (respecting the active search/filter).
  const loadMoreNs = useCallback(async () => {
    if (!data) return;
    setNsLoading(true);
    try {
      const r = await fetch(`/api/admin/namespaces?${nsFilterQs(data.namespaces.length)}`);
      if (!r.ok) return;
      const j = (await r.json()) as { namespaces: Namespace[] };
      setData((prev) => (prev ? { ...prev, namespaces: [...prev.namespaces, ...j.namespaces] } : prev));
    } finally {
      setNsLoading(false);
    }
  }, [data, nsFilterQs]);

  const call = async (input: RequestInfo, init: RequestInit): Promise<boolean> => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(input, init);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Failed (${r.status})`);
      await reload(Math.max(NS_PAGE, data?.namespaces.length ?? 0));
      // reload() returns the unfiltered list — re-apply the active filter on top of it.
      if (filterActive) setNsTick((t) => t + 1);
      return true;
    } catch (e) {
      setMsg(String((e as Error).message));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    const denied = /platform admin/i.test(error);
    return <EmptyState icon={denied ? "🔒" : "⚠"} title={denied ? "Platform admins only" : "Couldn’t load admin config"} hint={error} />;
  }
  if (loading || !data) return <div className="skeleton" style={{ height: 260, borderRadius: "var(--radius)" }} />;

  const groups = data.groups;

  return (
    <CardWatchContext.Provider value={{ watch: lastWatched.watch, flashId: lastWatched.flashId }}>
    <div style={{ maxWidth: 940 }}>
      {/* Back to top also forgets the last-watched card — "I'm done here" (§5, answer 15). */}
      <ScrollToTop onPress={lastWatched.clear} />
      <div className="page-head reveal">
        <div className="eyebrow">Platform administration</div>
        <h1 className="page-title">Run the platform.</h1>
        <p className="page-sub">
          Every platform-wide control lives on this page. Expand a card to work with it.
        </p>
      </div>

      {/* Expand all / Collapse all — sets & persists every card's open state at once (§5). */}
      <div className="admin-bulk reveal">
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => cards.setAll(!cards.allOpen)}>
          {cards.allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>

      {msg && <div className="card card-pad reveal" style={{ marginBottom: 20, color: "var(--danger)" }}>{msg}</div>}

      {/* Contribution policy */}
      <CollapsibleCard
        cardId="contribution"
        title="Contribution policy"
        summary={data.settings.proposalsOpen ? "open to all" : "members only"}
        open={cards.open.contribution}
        onToggle={() => cards.toggle("contribution")}
      >
        <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>Controls who may submit skill proposals across the registry.</p>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ proposalsOpen: !data.settings.proposalsOpen }) })}
          >
            Proposals: {data.settings.proposalsOpen ? "open to all" : "members only"}
          </button>
          {data.settings.proposalsOpen
            ? <Pill tone="ok">any signed-in user can propose</Pill>
            : <Pill tone="warn">only namespace members &amp; admins</Pill>}
        </div>
      </CollapsibleCard>

      {/* Duplicate proposals */}
      <CollapsibleCard
        cardId="duplicates"
        title="Duplicate proposals"
        summary={data.settings.duplicateEnforcement === "block" ? "block" : "warn"}
        open={cards.open.duplicates}
        onToggle={() => cards.toggle("duplicates")}
      >
        <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
          When someone proposes a skill that already exists in the catalog — a pointer to the same repo/folder, or a byte-identical upload — what should happen? They’re always pointed at proposing a new version instead.
        </p>
        <div className="sort-toggle" role="group" aria-label="Duplicate enforcement">
          {([
            ["block", "Block", "refuse the duplicate"],
            ["warn", "Warn", "allow, but flag it"],
          ] as const).map(([v, lbl, hint]) => (
            <button
              key={v}
              type="button"
              className={`sort-opt${data.settings.duplicateEnforcement === v ? " sort-on" : ""}`}
              disabled={busy}
              aria-pressed={data.settings.duplicateEnforcement === v}
              title={hint}
              onClick={() => data.settings.duplicateEnforcement !== v && call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ duplicateEnforcement: v }) })}
            >
              {lbl} <span className="muted mono" style={{ fontSize: 11 }}>{hint}</span>
            </button>
          ))}
        </div>
        <p className="muted" style={{ fontSize: 12.5, marginTop: 12 }}>
          {data.settings.duplicateEnforcement === "block"
            ? "Hard-block: the proposer can’t submit a duplicate; they’re redirected to propose a new version."
            : "Soft-warn: the duplicate is allowed through with a notice, and reviewers are alerted on the review page."}{" "}
          A skill with the same name in the same namespace is always refused, regardless of this setting.
        </p>
      </CollapsibleCard>

      {/* Upstream release alerts (§63.10) — the dormant-not-destructive on/off */}
      <UpstreamReleasesSettings enabled={data.settings.upstreamReleasesEnabled} busy={busy} call={call} open={cards.open.upstreamreleases} onToggle={() => cards.toggle("upstreamreleases")} />

      {/* Max upload size + chunk size (§6) */}
      <CollapsibleCard
        cardId="upload"
        title="Maximum upload size"
        summary={`${BUNDLE_SIZE_CHOICES.find((c) => c.bytes === data.settings.maxBundleBytes)?.label ?? ""} · ${Math.round(data.settings.uploadChunkBytes / (1024 * 1024))} MB chunks`}
        open={cards.open.upload}
        onToggle={() => cards.toggle("upload")}
      >
        <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
          The largest hosted-skill bundle a contributor may upload. Larger uploads are rejected, and the limit is shown on the propose form.
        </p>
        <div className="select-wrap" style={{ maxWidth: 220 }}>
          <select
            style={{ width: "100%", padding: "10px 38px 10px 12px", borderRadius: "var(--radius-sm)", border: "1px solid var(--line)", background: "var(--surface)", color: "var(--ink)", fontFamily: "var(--font-mono)", fontSize: 14 }}
            value={data.settings.maxBundleBytes}
            disabled={busy}
            onChange={(e) => call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ maxBundleBytes: Number(e.target.value) }) })}
          >
            {BUNDLE_SIZE_CHOICES.map((c) => (
              <option key={c.bytes} value={c.bytes}>{c.label}</option>
            ))}
          </select>
          <svg className="select-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m6 9 6 6 6-6" />
          </svg>
        </div>
        <UploadChunkSetting valueBytes={data.settings.uploadChunkBytes} busy={busy} call={call} />
      </CollapsibleCard>

      {/* Date & time format */}
      <CollapsibleCard
        cardId="dateformat"
        title="Date & time format"
        summary={data.settings.dateFormat.toUpperCase()}
        open={cards.open.dateformat}
        onToggle={() => cards.toggle("dateformat")}
      >
        <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
          How timestamps display across the registry. Times always render in each viewer’s own timezone — this only picks the style.
        </p>
        <div className="sort-toggle" role="group" aria-label="Date and time format">
          {([
            ["eu", "EU", "dd/mm/yyyy · 24h"],
            ["us", "US", "mm/dd/yyyy · AM/PM"],
          ] as const).map(([v, lbl, hint]) => (
            <button
              key={v}
              type="button"
              className={`sort-opt${data.settings.dateFormat === v ? " sort-on" : ""}`}
              disabled={busy}
              aria-pressed={data.settings.dateFormat === v}
              title={hint}
              onClick={() => data.settings.dateFormat !== v && call(`/api/admin/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ dateFormat: v }) })}
            >
              {lbl} <span className="muted mono" style={{ fontSize: 11 }}>{hint}</span>
            </button>
          ))}
        </div>
      </CollapsibleCard>

      {/* Chat polling cadence */}
      <ChatPollSetting value={data.settings.chatPollIntervals} busy={busy} call={call} open={cards.open.chatpoll} onToggle={() => cards.toggle("chatpoll")} />

      <InstallTtlSetting value={data.settings.installMaxTtlMonths} busy={busy} call={call} open={cards.open.installttl} onToggle={() => cards.toggle("installttl")} />
      <MarketplaceSettings settings={data.settings} busy={busy} call={call} open={cards.open.marketplaces} onToggle={() => cards.toggle("marketplaces")} />

      <FeaturedCapSetting value={data.settings.maxFeaturedSkills} busy={busy} call={call} open={cards.open.featuredcap} onToggle={() => cards.toggle("featuredcap")} />

      {/* Popular in your department (§66.6) — the home-page row's on/off */}
      <DepartmentPopularSettings enabled={data.settings.departmentPopularEnabled} busy={busy} call={call} open={cards.open.departmentpopular} onToggle={() => cards.toggle("departmentpopular")} />

      {/* System message (§27) — header announcement banner */}
      <SystemBannerCard open={cards.open.systembanner} onToggle={() => cards.toggle("systembanner")} />

      {/* Email notifications (§12) — collapsible like every card */}
      <McpCard open={cards.open.mcp} onToggle={() => cards.toggle("mcp")} />

      {/* AI integration (§40) — the one external LLM provider connection */}
      <AiCard open={cards.open.ai} onToggle={() => cards.toggle("ai")} />

      {/* Search (§34) — the search language and the synonym groups */}
      <SearchCard open={cards.open.search} onToggle={() => cards.toggle("search")} />

      {/* Achievements (§31) — the dormant-not-destructive on/off */}
      <AchievementsSettings enabled={data.settings.achievementsEnabled} busy={busy} call={call} open={cards.open.achievements} onToggle={() => cards.toggle("achievements")} />

      {/* Visits & new users (§67.6) — the dormant-not-destructive on/off */}
      <VisitsSettings enabled={data.settings.visitsEnabled} busy={busy} call={call} open={cards.open.visits} onToggle={() => cards.toggle("visits")} />

      {/* Usage insights (§68.8) — off by default; ships the usage hook in every marketplace plugin */}
      <UsageInsightsSettings enabled={data.settings.usageInsightsEnabled} busy={busy} call={call} open={cards.open.usageinsights} onToggle={() => cards.toggle("usageinsights")} />

      {/* Hype (§50.8) — the switch, the budget, the two eligibility thresholds and the top N */}
      <HypeCard open={cards.open.hype} onToggle={() => cards.toggle("hype")} />

      {/* Feature ideas (§60.9) — the dormant-not-destructive on/off */}
      <FeatureIdeasSettings enabled={data.settings.featureIdeasEnabled} busy={busy} call={call} open={cards.open.featureideas} onToggle={() => cards.toggle("featureideas")} />

      <EmailCard open={cards.open.email} onToggle={() => cards.toggle("email")} />

      {/* Identity sync (SCIM) diagnostics — explains an empty group picker before the mappings below. */}
      <ScimSyncStatus scim={data.scim} open={cards.open.scim} onToggle={() => cards.toggle("scim")} />

      {/* Platform admins */}
      <CollapsibleCard
        cardId="platformadmins"
        title="Platform admins"
        summary={`${data.platformAdminMappings.length} ${data.platformAdminMappings.length === 1 ? "group" : "groups"}`}
        open={cards.open.platformadmins}
        onToggle={() => cards.toggle("platformadmins")}
      >
        <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>Groups granted org-wide administration (govern global, approve anywhere, manage this screen).</p>
        <MappingList mappings={data.platformAdminMappings} onRemove={(id) => call(`/api/admin/role-mappings/${id}`, { method: "DELETE" })} busy={busy} />
        <AddMapping
          groups={groups}
          fixedRole="platform_admin"
          onAdd={(groupId) => call(`/api/admin/role-mappings`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId, namespaceId: null, role: "platform_admin" }) })}
          busy={busy}
        />
      </CollapsibleCard>

      {/* Content risk (§37.8) — published versions the content check flagged. */}
      <ContentRiskAdminCard open={cards.open.contentrisk} onToggle={() => cards.toggle("contentrisk")} />
      <PlatformPolicyRulesCard open={cards.open.policyrules} onToggle={() => cards.toggle("policyrules")} />
      <PolicyFlagsAdminCard open={cards.open.policy} onToggle={() => cards.toggle("policy")} />

      {/* Maintenance / background jobs */}
      <MaintenanceCard open={cards.open.maintenance} onToggle={() => cards.toggle("maintenance")} />

      {/* User overview (§76.7) — find a person and open their activity overview. */}
      <UserOverviewCard open={cards.open.useroverview} onToggle={() => cards.toggle("useroverview")} />

      {/* Delete User Info */}
      <DeleteUserInfo open={cards.open.deleteuser} onToggle={() => cards.toggle("deleteuser")} preselectId={deleteUserId} />

      {/* Namespaces — collapsible like every card (§5). The body stays mounted while collapsed, so
          loaded pages and the active search/filter survive a collapse (answer 3c). */}
      <CollapsibleCard
        cardId="namespaces"
        title="Namespaces"
        summary={formatCount(data.namespacesTotal)}
        open={cards.open.namespaces}
        onToggle={() => cards.toggle("namespaces")}
      >
        {/* Server-side search + review-policy filter (the list is paginated). */}
        <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
              <input
                className="input" style={{ flex: 1, minWidth: 200 }}
                value={nsQ}
                onChange={(e) => setNsQ(e.target.value)}
                placeholder="Search namespaces by slug or name…"
                aria-label="Search namespaces"
              />
              {([
                ["", "All"],
                ["required", "Moderated"],
                ["optional", "Direct publish"],
              ] as const).map(([v, lbl]) => (
                <button key={v || "all"} type="button" className={`facet${nsReview === v ? " facet-on" : ""}`} onClick={() => setNsReview(v)}>
                  {lbl}
                </button>
              ))}
              {filterActive && (
                <button className="btn-ghost mono" style={{ fontSize: 12 }} onClick={() => { setNsQ(""); setNsReview(""); }}>
                  ✕ clear
                </button>
              )}
              <span className="muted mono" style={{ fontSize: 12, marginLeft: "auto" }}>{data.namespaces.length} of {data.namespacesTotal} shown</span>
            </div>

            {nsNotice && (
              <div role="status" data-testid="ns-delete-notice" style={{ color: "var(--ok)", fontSize: 13.5, marginBottom: 12 }}>{nsNotice}</div>
            )}

            <CreateNamespace
              onCreate={(b) => call(`/api/admin/namespaces`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })}
              busy={busy}
            />

            <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 18 }}>
              {data.namespaces.length === 0 && filterActive && (
                <div className="card card-pad muted">No namespaces match your search.</div>
              )}
              {data.namespaces.map((ns) => (
                <section key={ns.id} className="card card-pad reveal" data-ns-card={ns.slug}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <span className="ns" style={{ fontSize: 17 }}>@{ns.slug}</span>
                    <span className="muted">{ns.displayName}</span>
                    <span style={{ flex: 1 }} />
                    {/* The same Switch + confirm-on-off as /namespaces (§30.6) — a deliberate dual
                        surface: both write through the same endpoint and audit. */}
                    <Switch
                      label="Require review"
                      checked={ns.requireReview}
                      disabled={busy || ns.slug === "global"}
                      title={ns.slug === "global" ? "global always requires review" : undefined}
                      onChange={(next) => {
                        if (!next && !window.confirm(`Turn off review for @${ns.slug}?\n\nNamespace members will publish new skills and versions directly, without a reviewer.`)) return;
                        void call(`/api/admin/namespaces/${ns.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ requireReview: next }) });
                      }}
                    />
                    {ns.requireReview ? <Pill tone="warn">moderated</Pill> : <Pill tone="ok">direct publish</Pill>}
                    <Switch
                      label="Marketplace"
                      checked={ns.marketplaceEnabled}
                      disabled={busy}
                      title="Publish this namespace's restricted skills as a Claude Code plugin marketplace"
                      onChange={(next) => {
                        if (!next && !window.confirm(
                          `Disable the marketplace for @${ns.slug}?\n\nIts URL stops working and every key for it is revoked. Plugins already installed on people's machines keep working.`,
                        )) return;
                        void call(`/api/admin/namespaces/${ns.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ marketplaceEnabled: next }) });
                      }}
                    />
                    {/* §72.5: permanent delete of an empty namespace — never `global`. */}
                    {ns.slug !== "global" && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={busy}
                        onClick={() => { setNsNotice(null); setDeletingNs(ns); }}
                        data-testid={`ns-delete-${ns.slug}`}
                      >
                        Delete
                      </button>
                    )}
                  </div>

                  {/* §30.6: the same component /namespaces uses, in its `stacked` layout — this is a
                      form-style card, so the micro-label sits above the field. */}
                  <MaintainerContactField
                    value={ns.maintainerContact}
                    busy={busy}
                    layout="stacked"
                    labelStyle={label}
                    onSave={(v) => call(`/api/admin/namespaces/${ns.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ maintainerContact: v }) })}
                  />

                  {/* §75.4: the review target and its live counts — the same component /namespaces
                      uses, in its `stacked` layout. Platform admins no longer open that page, so
                      this is where they set a namespace's target (`global` included). */}
                  <ReviewTargetField
                    slug={ns.slug}
                    value={ns.reviewTargetDays}
                    counts={{ open: ns.openProposals, unassigned: ns.unassignedProposals, overdue: ns.overdueProposals }}
                    busy={busy}
                    layout="stacked"
                    labelStyle={label}
                    confirmSaved
                    onSave={(days) => call(`/api/admin/namespaces/${ns.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ reviewTargetDays: days }) })}
                  />

                  <hr className="divider" style={{ margin: "16px 0" }} />
                  <div className="nav-label" style={{ padding: "0 0 10px" }}>Role mappings</div>
                  <MappingList mappings={ns.mappings} onRemove={(id) => call(`/api/admin/role-mappings/${id}`, { method: "DELETE" })} busy={busy} />
                  <AddMapping
                    groups={groups}
                    namespaceRoles
                    onAdd={(groupId, role) => call(`/api/admin/role-mappings`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ groupId, namespaceId: ns.id, role }) })}
                    busy={busy}
                  />

                  {/* §75.4: this namespace's own policy rules and flagged versions — the disclosure
                      /namespaces shows, loaded on first open (up to 100 namespaces per page here). */}
                  <NamespacePolicyRules nsId={ns.id} nsSlug={ns.slug} lazy style={{ marginTop: 16 }} />
                </section>
              ))}
            </div>
        <LoadMoreSentinel hasMore={data.namespaces.length < data.namespacesTotal} loading={nsLoading} onLoadMore={() => void loadMoreNs()} />
        {deletingNs && (
          <DeleteNamespaceDialog
            ns={{ id: deletingNs.id, slug: deletingNs.slug, displayName: deletingNs.displayName }}
            onClose={() => setDeletingNs(null)}
            onDeleted={(slug) => {
              setDeletingNs(null);
              setNsNotice(`Deleted @${slug}.`);
              void reload(Math.max(NS_PAGE, data.namespaces.length));
              // reload() returns the unfiltered list — re-apply the active filter on top of it.
              if (filterActive) setNsTick((t) => t + 1);
            }}
          />
        )}
      </CollapsibleCard>
    </div>
    </CardWatchContext.Provider>
  );
}

function MappingList({ mappings, onRemove, busy }: { mappings: Mapping[]; onRemove: (id: string) => void; busy: boolean }) {
  if (mappings.length === 0) return <div className="muted" style={{ fontSize: 13.5, marginBottom: 10 }}>No groups mapped yet.</div>;
  return (
    <div className="rows" style={{ marginBottom: 12 }}>
      {mappings.map((m) => (
        <div className="row mapping-row" key={m.id}>
          <div className="grow">
            <div className="ttl" title={m.groupDisplayName}>{m.groupDisplayName}</div>
            <div className="sub mono" style={{ fontSize: 11 }} title={m.groupExternalId}>{m.groupExternalId}</div>
          </div>
          <span className="chip">{m.role.replace("_", " ")}</span>
          <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => onRemove(m.id)} title="remove mapping">✕</button>
        </div>
      ))}
    </div>
  );
}

function AddMapping({ groups, onAdd, busy, fixedRole, namespaceRoles }: { groups: Group[]; onAdd: (groupId: string, role: Role) => void; busy: boolean; fixedRole?: Role; namespaceRoles?: boolean }) {
  const [groupId, setGroupId] = useState("");
  const [role, setRole] = useState<Role>(namespaceRoles ? "namespace_member" : (fixedRole ?? "namespace_member"));
  return (
    <div className="add-mapping" style={{ display: "flex", gap: 9, flexWrap: "wrap", alignItems: "center" }}>
      <select className="input" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
        <option value="">Select Entra group…</option>
        {groups.map((g) => <option key={g.id} value={g.id}>{g.displayName}</option>)}
      </select>
      {namespaceRoles && (
        <select className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="namespace_member">member</option>
          <option value="namespace_admin">admin</option>
        </select>
      )}
      <button className="btn btn-sm" disabled={busy || !groupId} onClick={() => onAdd(groupId, fixedRole ?? role)}>+ Add mapping</button>
      {groups.length === 0 && <span className="muted" style={{ fontSize: 12 }}>No synced groups yet — see “Identity sync (SCIM)” above.</span>}
    </div>
  );
}

function CreateNamespace({ onCreate, busy }: { onCreate: (b: { slug: string; displayName: string; requireReview: boolean }) => void; busy: boolean }) {
  const [slug, setSlug] = useState("");
  const [displayName, setName] = useState("");
  const [requireReview, setReq] = useState(true);
  return (
    <div className="card card-pad" style={{ background: "var(--surface-2)", borderStyle: "dashed" }}>
      <div className="nav-label" style={{ padding: "0 0 10px" }}>Create a namespace</div>
      <div className="create-ns-form">
        <input className="input input-mono" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="team-a" />
        <input className="input" style={{ flex: 1, minWidth: 180 }} value={displayName} onChange={(e) => setName(e.target.value)} placeholder="Team A" />
        <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 13 }}>
          <input type="checkbox" checked={requireReview} onChange={(e) => setReq(e.target.checked)} /> require review
        </label>
        <button className="btn btn-primary btn-sm" disabled={busy || !slug || !displayName} onClick={() => onCreate({ slug, displayName, requireReview })}>Create</button>
      </div>
    </div>
  );
}

interface PickedUser { userId: string; displayName: string; email: string; status: "active" | "inactive"; avatar: string | null }

const USER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Enabled/Disabled status chip for the user pickers (active = Enabled).
function StatusChip({ status }: { status: "active" | "inactive" }) {
  const enabled = status === "active";
  return (
    <span className="chip" style={{ color: enabled ? "var(--accent-2)" : "var(--muted)", borderColor: enabled ? "var(--accent-2)" : "var(--line)" }}>
      {enabled ? "Enabled" : "Disabled"}
    </span>
  );
}

// Header-search-style closed user picker: typeahead (≥3 chars) over non-erased users; clicking a
// result fills the box with that user (✕ to clear). `excludeId` hides the other box's selection.
function UserPicker({ value, onChange, placeholder, excludeId }: {
  value: PickedUser | null;
  onChange: (u: PickedUser | null) => void;
  placeholder: string;
  excludeId?: string | null;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PickedUser[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (q.trim().length < 3) { setResults([]); return; }
    let live = true;
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/admin/users/search?q=${encodeURIComponent(q.trim())}`);
        if (!r.ok || !live) return;
        const j = (await r.json()) as { users: PickedUser[] };
        setResults((j.users ?? []).filter((u) => u.userId !== excludeId));
      } catch { /* ignore transient search errors */ }
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q, excludeId]);

  if (value) {
    return (
      <div className="user-picked input">
        <span className="up-av"><UserBubble name={value.displayName} avatar={value.avatar} userId={value.userId} size={24} /></span>
        <span className="up-name" style={{ flex: 1, minWidth: 0 }}>
          <span style={{ fontSize: 13.5 }}>{value.displayName}</span> <span className="muted mono" style={{ fontSize: 11 }}>{value.email}</span>
        </span>
        <span className="up-status"><StatusChip status={value.status} /></span>
        <button type="button" className="btn btn-sm btn-ghost up-x" onClick={() => { onChange(null); setQ(""); setResults([]); }} title="Clear">✕</button>
      </div>
    );
  }
  return (
    <div style={{ position: "relative" }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <input
        className="input" style={{ width: "100%" }}
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => results.length > 0 && setOpen(true)}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
      />
      {open && results.length > 0 && (
        <div className="taginput-menu" style={{ maxHeight: 260, overflowY: "auto" }}>
          {results.map((u) => (
            <button key={u.userId} type="button" className="taginput-opt" style={{ display: "flex", alignItems: "center", gap: 8 }} onClick={() => { onChange(u); setOpen(false); setQ(""); }}>
              <UserBubble name={u.displayName} avatar={u.avatar} userId={u.userId} size={24} />
              <span style={{ flex: 1, minWidth: 0 }}>{u.displayName} <span className="muted">· {u.email}</span></span>
              <StatusChip status={u.status} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Maintenance / background jobs (§10). Platform admins can trigger the "Skills you might like"
// recompute on demand (it otherwise runs nightly). The button signals the worker (writes a request
// flag); we poll the status until the worker clears it, then show the new last-run stamp.
function MaintenanceCard({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const fmt = useDateFmt();
  const [status, setStatus] = useState<{ lastRunAt: string | null; lastRunCount: number | null; running: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/jobs/related-rebuild");
      if (r.ok) setStatus(await r.json());
    } catch { /* transient — the poll retries */ }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // While a rebuild is queued/running, poll until the worker clears the request flag.
  useEffect(() => {
    if (!status?.running) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [status?.running, load]);

  const trigger = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/admin/jobs/related-rebuild", { method: "POST" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Failed to start rebuild");
      await load();
    } catch (e) { setErr(String((e as Error).message)); } finally { setBusy(false); }
  };

  const running = !!status?.running;
  return (
    <CollapsibleCard cardId="maintenance" title="Maintenance" summary={running ? "rebuilding…" : undefined} open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        Trigger background jobs on demand. They otherwise run on their own schedule; a manual run is handy right after a burst of installs.
      </p>
      <SearchIndexLine />
      <ContentCheckLine />
      <QualityLine />
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>“Skills you might like” index</div>
          <div className="muted mono" style={{ fontSize: 11.5 }}>
            {running
              ? "rebuilding…"
              : status?.lastRunAt
                ? `last rebuilt ${fmt.dateTime(status.lastRunAt)} · ${formatCount(status.lastRunCount ?? 0)} links`
                : "not yet run"}
          </div>
        </div>
        <button type="button" className="btn btn-sm" disabled={busy || running} onClick={trigger} title="Recompute co-install recommendations now">
          {running ? "Rebuilding…" : "Rebuild now"}
        </button>
      </div>
      {err && <div style={{ marginTop: 10, fontSize: 13, color: "var(--danger)" }}>{err}</div>}
    </CollapsibleCard>
  );
}

// Search index status (§34.10): SKILL.md extraction over active versions, plus the progress of a
// search-language rebuild. The worker's sweeps do the work; "Retry failed" re-arms failed rows for
// the next pass (audited). Polls while anything is outstanding.
interface SearchIndexStatus {
  versions: { total: number; done: number; pending: number; failed: number };
  rebuild: { label: string; total: number; current: number; running: boolean };
}

function SearchIndexLine() {
  const [status, setStatus] = useState<SearchIndexStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/jobs/search-index");
      if (r.ok) setStatus(await r.json());
    } catch { /* transient — the poll retries */ }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const outstanding = !!status && (status.rebuild.running || status.versions.pending > 0);
  useEffect(() => {
    if (!outstanding) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [outstanding, load]);

  const retry = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/admin/jobs/search-index/retry", { method: "POST" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Retry failed");
      setStatus(((await r.json()) as { status: SearchIndexStatus }).status);
    } catch (e) { setErr(String((e as Error).message)); } finally { setBusy(false); }
  };

  const v = status?.versions;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
      <div style={{ flex: 1, minWidth: 220 }}>
        <div style={{ fontWeight: 600, fontSize: 14 }}>Search index</div>
        <div className="muted mono" style={{ fontSize: 11.5 }}>
          {!status || !v
            ? "…"
            : status.rebuild.running
              ? `Rebuilding search index for ${status.rebuild.label}: ${formatCount(status.rebuild.current)} / ${formatCount(status.rebuild.total)} skills`
              : `${formatCount(v.done)} / ${formatCount(v.total)} versions indexed${v.failed > 0 ? ` · ${formatCount(v.failed)} failed` : ""}`}
        </div>
        {err && <div style={{ marginTop: 6, fontSize: 13, color: "var(--danger)" }}>{err}</div>}
      </div>
      <button type="button" className="btn btn-sm" disabled={busy || !v || v.failed === 0} onClick={() => void retry()} title="Re-attempt the SKILL.md text extraction that failed">
        Retry failed
      </button>
    </div>
  );
}

// User overview (SKILLY_SPEC.md §76.7): one picker, the same as "Find a user to delete" — it finds
// active and inactive accounts, never an erased one. Choosing a person opens their activity
// overview; the card itself shows and changes nothing.
function UserOverviewCard({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const router = useRouter();
  return (
    <CollapsibleCard cardId="useroverview" title="User overview" open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        Open one person’s activity overview: what they proposed, reviewed, posted, installed and maintain. Read-only. Opening it is recorded in the audit log.
      </p>
      <div style={{ maxWidth: 520 }} data-testid="user-overview-picker">
        <label style={label}>Find a user</label>
        <UserPicker value={null} onChange={(u) => { if (u) router.push(`/admin/users/${u.userId}`); }} placeholder="Search by name or email…" />
      </div>
    </CollapsibleCard>
  );
}

// Platform-admin GDPR erasure (SKILLY_SPEC.md §4): pick a user to delete (+ optional replacement
// maintainer), confirm by typing their name, then POST the erase. `preselectId` is the person a
// user's activity overview handed over (`/admin?deleteUser=<id>`, §76.10): it only fills the
// picker — the typed confirmation below is still required.
function DeleteUserInfo({ open, onToggle, preselectId }: { open: boolean; onToggle: () => void; preselectId?: string | null }) {
  const [target, setTarget] = useState<PickedUser | null>(null);
  const [replacement, setReplacement] = useState<PickedUser | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const erase = async () => {
    if (!target) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/admin/users/${target.userId}/erase`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ transferTo: replacement?.userId ?? null }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Failed (${r.status})`);
      const skip = (j.skipped ?? []).length as number;
      const parts = [`Deleted ${target.displayName}.`];
      if (j.transferred) parts.push(`Transferred ${j.transferred} skill${j.transferred === 1 ? "" : "s"}${replacement ? ` to ${replacement.displayName}` : ""}.`);
      if (skip) parts.push(`${skip} restricted skill${skip === 1 ? "" : "s"} couldn't be transferred (target lacks access).`);
      if (j.creditsTransferred) parts.push(`Moved ${j.creditsTransferred} leaderboard install credit${j.creditsTransferred === 1 ? "" : "s"}.`);
      setMsg({ kind: "ok", text: parts.join(" ") });
      setTarget(null); setReplacement(null); setConfirming(false); setConfirmText("");
    } catch (e) { setMsg({ kind: "err", text: String((e as Error).message) }); } finally { setBusy(false); }
  };

  const confirmReady = !!target && confirmText.trim() === target.displayName.trim();

  // §76.10: put the handed-over person in "Find a user to delete", then strip the parameter so a
  // refresh doesn't do it again. An unknown, erased or own id is ignored (an admin can't erase
  // themselves, §4).
  useEffect(() => {
    if (!preselectId) return;
    let live = true;
    void (async () => {
      try {
        const [found, me] = await Promise.all([
          fetch(`/api/admin/users/search?id=${encodeURIComponent(preselectId)}`).then((r) => (r.ok ? (r.json() as Promise<{ users: PickedUser[] }>) : { users: [] })),
          cachedGet<{ userId?: string | null }>("/api/me").catch(() => ({ userId: null })),
        ]);
        const u = found.users?.[0];
        if (live && u && u.userId !== me.userId) setTarget(u);
      } catch { /* the picker simply stays empty */ }
      const url = new URL(window.location.href);
      url.searchParams.delete("deleteUser");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    })();
    return () => { live = false; };
  }, [preselectId]);

  return (
    <CollapsibleCard cardId="deleteuser" title="Delete User Info" open={open} onToggle={onToggle}>
      <p className="muted" style={{ fontSize: 13.5, marginBottom: 16 }}>
        Permanently erase a user’s personal info (GDPR). Their <strong>skills are kept</strong>; they’re removed as a maintainer, and their messages &amp; review comments become “Deleted User”. Optionally transfer the skills they maintain — and their leaderboard install credits — to another user. This can’t be undone — but the person can return later as a new account.
      </p>
      <div className="delete-user-form">
        <div style={{ flex: 1, minWidth: 240 }}>
          <label style={label}>Find a user to delete</label>
          <UserPicker value={target} onChange={(u) => { setTarget(u); setConfirming(false); setConfirmText(""); setMsg(null); }} placeholder="Search by name or email…" excludeId={replacement?.userId} />
        </div>
        <div style={{ flex: 1, minWidth: 240 }}>
          <label style={label}>Replace maintainer to <span style={{ textTransform: "none", letterSpacing: 0, color: "var(--faint)" }}>· optional</span></label>
          <UserPicker value={replacement} onChange={setReplacement} placeholder="Transfer their skills to…" excludeId={target?.userId} />
        </div>
        <button type="button" className="btn btn-sm btn-danger" disabled={!target || busy} onClick={() => setConfirming(true)}>Delete</button>
      </div>

      {confirming && target && (
        <div className="card card-pad" style={{ marginTop: 14, background: "var(--surface-2)", border: "1px solid var(--danger)" }}>
          <p style={{ fontSize: 13.5, marginBottom: 10 }}>
            This permanently erases <strong>{target.displayName}</strong>’s info — PII deleted, removed as a maintainer, and their messages &amp; review comments will show “{target.email ? `${target.email} - Deleted` : "Deleted User"}”. Their skills stay.{" "}
            {replacement ? <>Skills they maintain transfer to <strong>{replacement.displayName}</strong> (where it has access), and their leaderboard install credits move to them (their board standing is retained).</> : "Skills they maintain become unassigned, and their leaderboard stats are removed."}{" "}
            <strong>This can’t be undone.</strong>
          </p>
          <label style={label}>Type <span className="mono" style={{ textTransform: "none", letterSpacing: 0 }}>{target.displayName}</span> to confirm</label>
          <div style={{ display: "flex", gap: 9, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
            <input className="input" style={{ flex: 1, maxWidth: 320 }} value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder={target.displayName} spellCheck={false} />
            <button type="button" className="btn btn-sm btn-danger" disabled={!confirmReady || busy} onClick={erase}>{busy ? "Working…" : "Erase user"}</button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => { setConfirming(false); setConfirmText(""); }}>Cancel</button>
          </div>
        </div>
      )}
      {msg && <div style={{ marginTop: 12, fontSize: 13.5, color: msg.kind === "err" ? "var(--danger)" : "var(--ok)" }}>{msg.text}</div>}
    </CollapsibleCard>
  );
}
