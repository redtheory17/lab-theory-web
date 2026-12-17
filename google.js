// Accesso a Google e chiamate alle API di Calendar. Nessun server: il telefono parla direttamente con Google.
import { CLIENT_ID } from "./config.js";

const SCOPES = ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"];
const API = "https://www.googleapis.com/calendar/v3";
const K = { token: "lab.token", state: "lab.state", email: "lab.email", quiet: "lab.quiet" };

export class AuthError extends Error {}

const redirectUri = () => location.origin + location.pathname;

/**
 * Accesso con reindirizzamento di pagina e non con un popup: dall'icona in schermata Home di iPhone
 * i popup non riescono a riportare la risposta all'app. `quiet`: senza chiedere nulla, se la sessione Google c'è ancora.
 */
export function signIn(quiet = false) {
  const state = crypto.randomUUID();
  localStorage.setItem(K.state, state);
  if (quiet) localStorage.setItem(K.quiet, "1"); else localStorage.removeItem(K.quiet);
  const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: redirectUri(), response_type: "token", scope: SCOPES.join(" "), state });
  const email = localStorage.getItem(K.email);
  if (email) q.set("login_hint", email);
  if (quiet) q.set("prompt", "none");
  else if (!email) q.set("prompt", "select_account"); // altrimenti Google può riusare in silenzio l'account già aperto
  location.assign("https://accounts.google.com/o/oauth2/v2/auth?" + q);
}

/** Legge la risposta di Google dall'indirizzo e la toglie subito. Restituisce un errore da mostrare, o null. */
export function finishSignIn() {
  if (!location.hash.includes("state=") && !location.hash.includes("error=")) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname + location.search);
  const expected = localStorage.getItem(K.state), quiet = localStorage.getItem(K.quiet);
  localStorage.removeItem(K.state);
  localStorage.removeItem(K.quiet);
  if (!expected || h.get("state") !== expected) return "Accesso non riuscito: riprova.";
  if (h.get("error")) return quiet ? null : h.get("error") === "access_denied" ? "Accesso annullato." : `Google ha risposto: ${h.get("error")}`;
  const granted = (h.get("scope") ?? "").split(" ");
  if (!SCOPES.every((s) => granted.includes(s))) return "Servono tutti e due i permessi sul calendario: riprova e spuntali entrambi.";
  // Un minuto di margine sulla scadenza.
  localStorage.setItem(K.token, JSON.stringify({ value: h.get("access_token"), until: Date.now() + (Number(h.get("expires_in")) - 60) * 1000 }));
  return null;
}

export function token() {
  try {
    const t = JSON.parse(localStorage.getItem(K.token));
    return t && t.until > Date.now() ? t.value : null;
  } catch { return null; }
}
export const userEmail = () => localStorage.getItem(K.email);
export const knownUser = () => !!userEmail();
export function signOut() { localStorage.removeItem(K.token); localStorage.removeItem(K.email); }

async function call(method, path, { query = {}, body } = {}) {
  const t = token();
  if (!t) throw new AuthError("Accesso scaduto");
  let res;
  try {
    res = await fetch(`${API}${path}?${new URLSearchParams(query)}`, {
      method, cache: "no-store",
      headers: { Authorization: `Bearer ${t}`, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch { throw new Error("Nessuna connessione a Google Calendar."); }
  if (res.status === 401) { localStorage.removeItem(K.token); throw new AuthError("Accesso scaduto"); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? `Errore ${res.status} di Google Calendar`), { status: res.status });
  return data;
}

async function pages(path, query) {
  const out = [];
  let pageToken;
  do {
    const r = await call("GET", path, { query: { ...query, ...(pageToken && { pageToken }) } });
    out.push(...(r.items ?? []));
    pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}

const events = (calId) => `/calendars/${encodeURIComponent(calId)}/events`;

export const google = {
  async calendars() {
    const items = await pages("/users/me/calendarList", { maxResults: 250, showHidden: true });
    const primary = items.find((c) => c.primary);
    if (primary) localStorage.setItem(K.email, primary.id);
    return items;
  },
  async events(calId, from, to) {
    const items = await pages(events(calId), {
      singleEvents: true, orderBy: "startTime", maxResults: 2500,
      timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
      fields: "nextPageToken,items(id,summary,location,description,start,end,recurringEventId,eventType,status)",
    });
    // «Luogo di lavoro» non è un impegno.
    return items.filter((e) => e.status !== "cancelled" && e.eventType !== "workingLocation" && e.start);
  },
  insert: (calId, body) => call("POST", events(calId), { body }),
  async remove(calId, id) {
    try { await call("DELETE", `${events(calId)}/${encodeURIComponent(id)}`); }
    catch (e) { if (e.status !== 404 && e.status !== 410) throw e; } // già eliminato
  },
};
