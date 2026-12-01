"use client";
// Administration → MCP server → the client lists (SKILLY_SPEC.md §77.10).
//
// Nothing registers itself any more: a client exists because a platform admin approved it here.
// Three parts:
//   1. Approved clients — block / unblock, edit, refresh (one approved by its identity URL), delete;
//   2. Add a client — a documented tool, by identity URL, or by hand;
//   3. Registered before approval was required — shown only while such clients exist. Their names
//      are SELF-DECLARED (in quotation marks, and labelled so): nobody chose them. Each keeps the
//      connections it has and accepts no new sign-in until it is approved.
//
// The rules live elsewhere, so this file only renders and calls the API: return-address and
// identity-document rules in @skilly/shared/mcp-clients, the tick defaults in lib/mcpClientForm.
import { useState, type CSSProperties } from "react";
import {
  BUILT_IN_MCP_CLIENTS,
  MCP_CLIENT_APPS,
  MCP_CLIENT_APP_LABELS,
  type IdentityRedirect,
  type McpClientApp,
  type McpClientSource,
  type RedirectView,
} from "@skilly/shared/mcp-clients";
import { CopyCommand, Pill } from "../../components/ui";
import { useDateFmt } from "../../components/DateFormat";
import { addressLines, defaultTicks, describeClientError, refreshDiff, toggleTick } from "../../lib/mcpClientForm";

export interface AdminClient {
  id: string;
  clientId: string;
  clientName: string;
  source: McpClientSource;
  app: McpClientApp | null;
  redirectUris: RedirectView[];
  blocked: boolean;
  liveGrants: number;
  createdAt: string;
  lastUsedAt: string | null;
  approvedAt: string | null;
  approvedBy: { id: string; name: string } | null;
  builtIn: boolean;
  metadataFetchedAt: string | null;
}

interface Preview {
  clientId: string;
  clientName: string;
  clientUri: string | null;
  redirectUris: IdentityRedirect[];
  current?: string[];
}

type Flash = { tone: "ok" | "danger"; text: string } | null;

const SOURCE_LABEL: Record<McpClientSource, string> = {
  metadata: "identity URL",
  manual: "client ID",
  self_registered: "client ID",
};

const rowBox: CSSProperties = {
  display: "grid",
  gap: 8,
  padding: "10px 12px",
  border: "1px solid var(--line)",
  borderRadius: "var(--radius-sm)",
};
const faint: CSSProperties = { fontSize: 11.5, color: "var(--faint)", lineHeight: 1.6 };
const label: CSSProperties = { fontSize: 13, display: "grid", gap: 4 };
const mono: CSSProperties = { fontFamily: "var(--font-mono)", overflowWrap: "anywhere" };
const heading: CSSProperties = { fontSize: 13, fontWeight: 500, margin: "0 0 8px" };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const r = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const json = r.status === 204 ? {} : ((await r.json().catch(() => ({}))) as Record<string, unknown>);
  return { ok: r.ok, status: r.status, json };
}
const errorOf = (r: { status: number; json: Record<string, unknown> }) =>
  describeClientError(r.json.error as string | undefined, r.json.detail as string | undefined, r.status);

/** The tag a client carries, or none. Says so when choosing it would take it from another client. */
function TagSelect({
  value,
  onChange,
  holders,
  selfId,
}: {
  value: McpClientApp | "";
  onChange: (v: McpClientApp | "") => void;
  holders: AdminClient[];
  selfId?: string;
}) {
  const holder = value ? holders.find((c) => c.app === value && c.id !== selfId) : undefined;
  return (
    <label style={label}>
      Shown on the MCP page as
      <select className="input input-sm" style={{ maxWidth: 260 }} value={value} onChange={(e) => onChange(e.target.value as McpClientApp | "")}>
        <option value="">Not one of the four tools</option>
        {MCP_CLIENT_APPS.map((a) => (
          <option key={a} value={a}>
            {MCP_CLIENT_APP_LABELS[a]}
          </option>
        ))}
      </select>
      {holder && (
        <span style={{ ...faint, color: "var(--muted)" }}>
          {holder.clientName} is shown as {MCP_CLIENT_APP_LABELS[value as McpClientApp]} now. Saving moves that to this client.
        </span>
      )}
    </label>
  );
}

/** The return addresses of an identity document, one checkbox each (§77.5 step 2). */
function AddressTicks({
  redirects,
  ticks,
  onToggle,
  current,
}: {
  redirects: IdentityRedirect[];
  ticks: string[];
  onToggle: (uri: string) => void;
  current?: string[];
}) {
  const diff = current ? refreshDiff(redirects, current) : null;
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 6 }}>
      <legend style={{ fontSize: 13, padding: 0, marginBottom: 4 }}>Return addresses to approve</legend>
      {redirects.map((r) => (
        <label key={r.uri} style={{ fontSize: 12.5, display: "flex", gap: 8, alignItems: "baseline", opacity: r.allowed ? 1 : 0.6 }}>
          <input type="checkbox" checked={ticks.includes(r.uri)} disabled={!r.allowed} onChange={() => onToggle(r.uri)} />
          <span style={{ minWidth: 0 }}>
            <span style={mono}>{r.uri}</span>
            <span style={{ color: "var(--muted)" }}> — leads to {r.leadsTo}</span>
            {diff?.added.includes(r.uri) && <span style={{ color: "var(--muted)" }}> · added by the document</span>}
            {!r.allowed && <span style={{ color: "var(--danger, crimson)" }}> · {r.reason}</span>}
          </span>
        </label>
      ))}
      {diff && diff.removed.length > 0 && (
        <p style={{ ...faint, margin: 0, color: "var(--muted)" }}>
          No longer in the document, so removed on save: <span style={mono}>{diff.removed.join(", ")}</span>
        </p>
      )}
    </fieldset>
  );
}

export function McpClients({
  approved,
  unreviewed,
  unreviewedTotal,
  reload,
}: {
  approved: AdminClient[];
  unreviewed: AdminClient[];
  unreviewedTotal: number;
  reload: () => void;
}) {
  const fmt = useDateFmt();
  const [busy, setBusy] = useState(false);
  // Its own message line, beside the lists: the card's line sits above the settings, a screen away.
  const [flash, setFlash] = useState<Flash>(null);

  // One editor open at a time: "edit" for a hand-entered client, "refresh" for an identity-URL one.
  const [editing, setEditing] = useState<{ id: string; kind: "edit" | "refresh" } | null>(null);
  const [name, setName] = useState("");
  const [app, setApp] = useState<McpClientApp | "">("");
  const [uris, setUris] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [ticks, setTicks] = useState<string[]>([]);

  // Add a client.
  const [adding, setAdding] = useState<"tool" | "url" | "manual" | null>(null);
  const [tool, setTool] = useState<McpClientApp | "">("");
  const [newUrl, setNewUrl] = useState("");
  const [newName, setNewName] = useState("");
  const [newUris, setNewUris] = useState("");
  const [newApp, setNewApp] = useState<McpClientApp | "">("");
  const [newPreview, setNewPreview] = useState<Preview | null>(null);
  const [newTicks, setNewTicks] = useState<string[]>([]);
  const [issued, setIssued] = useState<{ name: string; clientId: string } | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setFlash(null);
    try {
      await fn();
    } catch (e) {
      setFlash({ tone: "danger", text: String((e as Error).message) });
    } finally {
      setBusy(false);
    }
  };

  const closeEditor = () => {
    setEditing(null);
    setPreview(null);
    setTicks([]);
  };
  const resetAdd = () => {
    setAdding(null);
    setTool("");
    setNewUrl("");
    setNewName("");
    setNewUris("");
    setNewApp("");
    setNewPreview(null);
    setNewTicks([]);
  };

  // ── Actions on an existing client ──
  const block = (c: AdminClient) => {
    const verb = c.blocked ? "Unblock" : "Block";
    const consequence = c.blocked
      ? "It will be able to connect again."
      : `Its ${plural(c.liveGrants, "live connection", "live connections")} will be refused, but not revoked.`;
    if (!window.confirm(`${verb} ${c.clientName}? ${consequence}`)) return;
    void run(async () => {
      const r = await call(`/api/admin/mcp/clients/${c.id}`, "POST", { blocked: !c.blocked });
      if (!r.ok) throw new Error(errorOf(r));
      reload();
      setFlash({ tone: "ok", text: `${verb}ed ${c.clientName}.` });
    });
  };

  const remove = (c: AdminClient) => {
    const text = `Delete ${c.clientName}? Its ${c.liveGrants} live connection(s) end now, and those people will have to connect again. This can't be undone.`;
    if (!window.confirm(text)) return;
    void run(async () => {
      const r = await call(`/api/admin/mcp/clients/${c.id}`, "DELETE");
      if (!r.ok) throw new Error(errorOf(r));
      if (editing?.id === c.id) closeEditor();
      reload();
      setFlash({ tone: "ok", text: `Deleted ${c.clientName}.` });
    });
  };

  const approve = (c: AdminClient) => {
    const text = `Approve "${c.clientName}"? People will be able to sign in with it again, and this name will be shown on the sign-in screen. You can rename it afterwards.`;
    if (!window.confirm(text)) return;
    void run(async () => {
      const r = await call(`/api/admin/mcp/clients/${c.id}`, "PATCH", { approved: true });
      if (!r.ok) throw new Error(errorOf(r));
      reload();
      setFlash({ tone: "ok", text: `Approved ${c.clientName}. Nobody has to reconnect.` });
    });
  };

  const openEdit = (c: AdminClient) => {
    setEditing({ id: c.id, kind: "edit" });
    setName(c.clientName);
    setApp(c.app ?? "");
    setUris(c.redirectUris.map((r) => r.uri).join("\n"));
    setPreview(null);
  };

  const openRefresh = (c: AdminClient) =>
    run(async () => {
      const r = await call("/api/admin/mcp/clients/preview", "POST", { id: c.id });
      // The snapshot stays as it is, and the admin is told why.
      if (!r.ok) throw new Error(`${c.clientName} was not refreshed: ${errorOf(r)}. What is approved today is unchanged.`);
      const p = r.json as unknown as Preview;
      setEditing({ id: c.id, kind: "refresh" });
      setName(c.clientName);
      setApp(c.app ?? "");
      setPreview(p);
      setTicks(defaultTicks(p.redirectUris, p.current ?? []));
    });

  const saveEditor = (c: AdminClient) =>
    run(async () => {
      const body: Record<string, unknown> = { clientName: name, app: app || null };
      if (editing?.kind === "refresh") body.redirectUris = ticks;
      else if (c.source === "manual") body.redirectUris = addressLines(uris);
      const r = await call(`/api/admin/mcp/clients/${c.id}`, "PATCH", body);
      if (!r.ok) throw new Error(errorOf(r));
      closeEditor();
      reload();
      setFlash({ tone: "ok", text: editing?.kind === "refresh" ? `Refreshed ${name}.` : `Saved ${name}.` });
    });

  // ── Add a client ──
  const pickTool = (t: McpClientApp | "") => {
    setTool(t);
    setNewPreview(null);
    setNewTicks([]);
    const def = BUILT_IN_MCP_CLIENTS.find((b) => b.app === t);
    setNewApp(def ? def.app : "");
    setNewName(def ? def.name : "");
    setNewUrl(def?.identityUrl ?? "");
    setNewUris(def && !def.identityUrl ? def.redirectUris.join("\n") : "");
  };
  const toolDef = BUILT_IN_MCP_CLIENTS.find((b) => b.app === tool);
  // A documented tool is added either way: by its identity URL when it publishes one, else by hand.
  const form: "url" | "manual" | null = adding === "tool" ? (toolDef ? (toolDef.identityUrl ? "url" : "manual") : null) : adding;

  const previewNew = () =>
    run(async () => {
      const r = await call("/api/admin/mcp/clients/preview", "POST", { url: newUrl });
      if (!r.ok) throw new Error(errorOf(r));
      const p = r.json as unknown as Preview;
      setNewPreview(p);
      setNewTicks(defaultTicks(p.redirectUris));
      // A documented tool keeps the name skilly shows for it; otherwise the document's own.
      if (adding !== "tool") setNewName(p.clientName);
    });

  const create = () =>
    run(async () => {
      const body =
        form === "url"
          ? { source: "metadata", url: newUrl, redirectUris: newTicks, clientName: newName, app: newApp || null }
          : { source: "manual", clientName: newName, redirectUris: addressLines(newUris), app: newApp || null };
      const r = await call("/api/admin/mcp/clients", "POST", body);
      if (!r.ok) throw new Error(errorOf(r));
      const created = r.json as unknown as AdminClient;
      resetAdd();
      reload();
      if (created.source === "manual") setIssued({ name: created.clientName, clientId: created.clientId });
      setFlash({ tone: "ok", text: `Approved ${created.clientName}.` });
    });

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {flash && (
        <p role="status" data-testid="mcp-clients-flash" style={{ fontSize: 13, margin: 0, color: flash.tone === "ok" ? "var(--ok, var(--muted))" : "var(--danger, crimson)" }}>
          {flash.text}
        </p>
      )}
      {/* ── 1. Approved clients ── */}
      <div>
        <div style={heading}>Approved clients</div>
        <p style={{ ...faint, fontSize: 12.5, margin: "0 0 10px" }}>
          Only these can be used to sign in. Nothing registers itself: a client is here because an administrator approved it, or
          because the release that added approval shipped it.
        </p>
        {approved.length === 0 && <p style={{ fontSize: 13, color: "var(--faint)", margin: 0 }}>No approved clients. Nobody can connect until you add one.</p>}
        <div style={{ display: "grid", gap: 8 }}>
          {approved.map((c) => {
            const open = editing?.id === c.id;
            return (
              <div key={c.id} style={rowBox} data-testid="mcp-approved-client" data-client-id={c.clientId}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0, display: "grid", gap: 4 }}>
                    <div style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong style={{ fontWeight: 600 }}>{c.clientName}</strong>
                      <Pill tone="muted">{SOURCE_LABEL[c.source]}</Pill>
                      {c.builtIn && <Pill tone="muted">built-in</Pill>}
                      {c.blocked && <Pill tone="danger">blocked</Pill>}
                      {c.app && <Pill tone="accent">{MCP_CLIENT_APP_LABELS[c.app]}</Pill>}
                    </div>
                    <div style={{ ...faint, ...mono, userSelect: "all" }}>{c.clientId}</div>
                    <ul style={{ ...faint, margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 2 }}>
                      {c.redirectUris.map((r) => (
                        <li key={r.uri}>
                          <span style={mono}>{r.uri}</span> — leads to {r.leadsTo}
                        </li>
                      ))}
                    </ul>
                    <div style={faint}>
                      {plural(c.liveGrants, "live connection", "live connections")}
                      {c.lastUsedAt ? ` · last used ${fmt.dateTime(c.lastUsedAt)}` : " · never used"}
                      {" · "}
                      {c.builtIn
                        ? "Added at upgrade"
                        : c.approvedBy
                          ? `Approved by ${c.approvedBy.name}${c.approvedAt ? ` on ${fmt.date(c.approvedAt)}` : ""}`
                          : c.approvedAt
                            ? `Approved on ${fmt.date(c.approvedAt)}`
                            : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => block(c)}>
                      {c.blocked ? "Unblock" : "Block"}
                    </button>
                    {c.source === "metadata" ? (
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void openRefresh(c)}>
                        Refresh
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => openEdit(c)}>
                        Edit
                      </button>
                    )}
                    <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(c)}>
                      Delete
                    </button>
                  </div>
                </div>

                {open && (
                  <div style={{ display: "grid", gap: 10, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
                    <label style={label}>
                      Name
                      <input className="input input-sm" style={{ maxWidth: 360 }} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
                      {preview && preview.clientName !== name && (
                        <span style={faint}>
                          The document calls it <em>{preview.clientName}</em>.
                        </span>
                      )}
                    </label>
                    <TagSelect value={app} onChange={setApp} holders={approved} selfId={c.id} />
                    {editing?.kind === "refresh" && preview && (
                      <AddressTicks redirects={preview.redirectUris} ticks={ticks} onToggle={(u) => setTicks(toggleTick(ticks, u))} current={preview.current ?? []} />
                    )}
                    {editing?.kind === "edit" && c.source === "manual" && (
                      <label style={label}>
                        Return addresses, one per line
                        <textarea className="input input-sm input-mono" rows={4} value={uris} onChange={(e) => setUris(e.target.value)} />
                      </label>
                    )}
                    {editing?.kind === "edit" && c.source === "self_registered" && (
                      <p style={{ ...faint, margin: 0 }}>This client registered itself, so its return addresses can&rsquo;t be edited. Delete it and add a new one to change them.</p>
                    )}
                    <div style={{ display: "flex", gap: 8 }}>
                      <button type="button" className="btn btn-sm btn-primary" disabled={busy || (editing?.kind === "refresh" && ticks.length === 0)} onClick={() => void saveEditor(c)}>
                        Save
                      </button>
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={closeEditor}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── 2. Add a client ── */}
      <div>
        {issued && (
          <div style={{ ...rowBox, marginBottom: 10 }} data-testid="mcp-issued-client-id">
            <div style={{ fontSize: 13 }}>
              <strong style={{ fontWeight: 600 }}>{issued.name}</strong> was added. Its users paste this client ID into the tool. It identifies the
              client and is not a secret.
            </div>
            <CopyCommand command={issued.clientId} prompt={false} pin ariaLabel={`Copy the client ID for ${issued.name}`} />
            <div>
              <button type="button" className="btn btn-sm" onClick={() => setIssued(null)}>
                Done
              </button>
            </div>
          </div>
        )}
        {adding === null ? (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setIssued(null); setAdding("tool"); }}>
            Add a client
          </button>
        ) : (
          <div style={rowBox} data-testid="mcp-add-client">
            <div style={heading}>Add a client</div>
            <div className="sort-toggle" role="group" aria-label="How to add the client" style={{ justifySelf: "start" }}>
              {(
                [
                  ["tool", "A documented tool"],
                  ["url", "By identity URL"],
                  ["manual", "By hand"],
                ] as const
              ).map(([k, text]) => (
                <button
                  key={k}
                  type="button"
                  className={`sort-opt${adding === k ? " sort-on" : ""}`}
                  aria-pressed={adding === k}
                  onClick={() => {
                    resetAdd();
                    setAdding(k);
                  }}
                >
                  {text}
                </button>
              ))}
            </div>

            {adding === "tool" && (
              <label style={label}>
                Tool
                <select className="input input-sm" style={{ maxWidth: 260 }} value={tool} onChange={(e) => pickTool(e.target.value as McpClientApp | "")}>
                  <option value="">Choose a tool…</option>
                  {BUILT_IN_MCP_CLIENTS.map((b) => (
                    <option key={b.app} value={b.app}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <span style={faint}>Fills in that tool&rsquo;s own values, as its vendor publishes them. Check them before you save.</span>
              </label>
            )}

            {form === "url" && (
              <>
                <label style={label}>
                  Identity URL
                  <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <input
                      className="input input-sm input-mono"
                      style={{ flex: "1 1 320px", minWidth: 0 }}
                      placeholder="https://tool.example/oauth/client-metadata.json"
                      value={newUrl}
                      onChange={(e) => {
                        setNewUrl(e.target.value);
                        setNewPreview(null);
                      }}
                    />
                    <button type="button" className="btn btn-sm" disabled={busy || newUrl.trim() === ""} onClick={() => void previewNew()}>
                      Preview
                    </button>
                  </span>
                  <span style={faint}>
                    skilly fetches this document now, and again when you approve. It is never fetched while someone signs in. If this registry
                    can&rsquo;t reach the vendor, add the tool by hand with the same return addresses.
                  </span>
                </label>
                {newPreview && (
                  <>
                    <label style={label}>
                      Name
                      <input className="input input-sm" style={{ maxWidth: 360 }} value={newName} maxLength={120} onChange={(e) => setNewName(e.target.value)} />
                      {newPreview.clientName !== newName && (
                        <span style={faint}>
                          The document calls it <em>{newPreview.clientName}</em>.
                        </span>
                      )}
                    </label>
                    <AddressTicks redirects={newPreview.redirectUris} ticks={newTicks} onToggle={(u) => setNewTicks(toggleTick(newTicks, u))} />
                    <p style={{ ...faint, margin: 0 }}>
                      Addresses on the user&rsquo;s own computer arrive ticked. Tick another host only if you know the tool needs it.
                    </p>
                  </>
                )}
              </>
            )}

            {form === "manual" && (
              <>
                <label style={label}>
                  Name
                  <input className="input input-sm" style={{ maxWidth: 360 }} value={newName} maxLength={120} onChange={(e) => setNewName(e.target.value)} />
                  <span style={faint}>Shown as the heading of the sign-in screen: &ldquo;Connect &lt;name&gt; to skilly?&rdquo;</span>
                </label>
                <label style={label}>
                  Return addresses, one per line
                  <textarea
                    className="input input-sm input-mono"
                    rows={4}
                    placeholder={"http://localhost:8787/callback\nhttp://127.0.0.1:8787/callback"}
                    value={newUris}
                    onChange={(e) => setNewUris(e.target.value)}
                  />
                  <span style={faint}>
                    Where the tool receives the sign-in answer. <code>http</code> only on this computer (127.0.0.1, [::1] or localhost, any port);{" "}
                    <code>https</code> anywhere; or the tool&rsquo;s own app scheme.
                  </span>
                </label>
              </>
            )}

            {form !== null && (form === "manual" || newPreview) && <TagSelect value={newApp} onChange={setNewApp} holders={approved} />}

            <div style={{ display: "flex", gap: 8 }}>
              {form !== null && (form === "manual" || newPreview) && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={busy || newName.trim() === "" || (form === "url" ? newTicks.length === 0 : addressLines(newUris).length === 0)}
                  onClick={() => void create()}
                >
                  {form === "url" ? "Approve" : "Add"}
                </button>
              )}
              <button type="button" className="btn btn-sm" disabled={busy} onClick={resetAdd}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── 3. Registered before approval was required ── */}
      {unreviewed.length > 0 && (
        <div data-testid="mcp-unreviewed-clients">
          <div style={heading}>Registered before approval was required</div>
          <p style={{ ...faint, fontSize: 12.5, margin: "0 0 10px", color: "var(--muted)" }}>
            These clients registered themselves before this registry required approval. The connections they have keep working. None can be
            used for a new sign-in until you approve it.
          </p>
          <div style={{ display: "grid", gap: 8 }}>
            {unreviewed.map((c) => {
              const leads = [...new Set(c.redirectUris.map((r) => r.leadsTo))];
              return (
                <div key={c.id} style={rowBox} data-testid="mcp-unreviewed-client">
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <div style={{ minWidth: 0, display: "grid", gap: 4 }}>
                      <div style={{ fontSize: 13, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span>&ldquo;{c.clientName}&rdquo;</span>
                        <Pill tone="warn">self-declared</Pill>
                        {c.blocked && <Pill tone="danger">blocked</Pill>}
                      </div>
                      <div style={faint}>Returns to {leads.length ? leads.join(", ") : "no address"}</div>
                      <div style={faint}>
                        {plural(c.liveGrants, "live connection", "live connections")} · registered {fmt.date(c.createdAt)}
                        {c.lastUsedAt ? ` · last used ${fmt.dateTime(c.lastUsedAt)}` : " · never used"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => approve(c)}>
                        Approve
                      </button>
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => block(c)}>
                        {c.blocked ? "Unblock" : "Block"}
                      </button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => remove(c)}>
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {unreviewedTotal > unreviewed.length && (
            <p style={{ ...faint, margin: "8px 0 0" }}>
              Showing the {unreviewed.length} most recently used of {unreviewedTotal}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
