// Logica dell'app, senza rete né interfaccia: si prova con `node --test`.

export const SOURCE_PREFIX = "IPOTESI COPERTURA LAB";
export const DAYS_AHEAD = 150;
export const OUT = "Out";
export const ME = "ME";

// ---- Date (sempre in italiano, nel fuso del telefono) ----

export const startOfDay = (t) => new Date(t).setHours(0, 0, 0, 0);
export const addDays = (t, n) => { const d = new Date(t); return d.setDate(d.getDate() + n); };
const pad = (n) => String(n).padStart(2, "0");
/** «2026-11-03», nel fuso del telefono. */
export const isoDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).getTime(); };
const fmt = (o) => { const f = new Intl.DateTimeFormat("it-IT", o); return (t) => f.format(t); };
export const fmtDay = fmt({ weekday: "short", day: "numeric", month: "short" });
export const fmtDate = fmt({ day: "numeric", month: "short", year: "numeric" });
const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fmtTime = (s) => (s.allDay ? "tutto il giorno" : `${hhmm(s.begin)}–${hhmm(s.end)}`);
export const firstDay = (s) => startOfDay(s.begin);
export const lastDay = (s) => startOfDay(Math.max(s.begin, s.end - 1));
export const dayCount = (s) => Math.round((lastDay(s) - firstDay(s)) / 864e5) + 1;
export const fmtPeriod = (s) =>
  firstDay(s) === lastDay(s) ? fmtDate(firstDay(s)) : `${fmtDate(firstDay(s))} – ${fmtDate(lastDay(s))}`;
export const fmtLessons = (n) => (n === 1 ? "1 lezione" : `${n} lezioni`);
export const fmtHours = (h) => (h % 1 === 0 ? String(h) : h.toFixed(1).replace(".", ","));

/** Inizio dell'anno accademico corrente (1 settembre). */
export const yearStart = (now) => {
  const d = new Date(now);
  return new Date(d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1, 8, 1).getTime();
};

// ---- Calendari ed eventi ----

/** Da una voce di calendarList di Google. */
export function makeCal(item, prefs) {
  const name = item.summaryOverride || item.summary || "";
  const id = item.id;
  const isTarget = id === prefs.targetId;
  const isSource = name.startsWith(SOURCE_PREFIX);
  const isHoliday = /#(holiday|contacts|weather)@/.test(id) || /Festività|Festivi|Holidays/.test(name);
  const isPersonal = !isSource && !isTarget && !isHoliday;
  // I calendari di copertura si chiamano «SIGLA - …», es. «MC - Assistenza».
  const isAuto = /^[A-Z]{2,3} - .+/.test(name);
  const choice = prefs.addedMates.includes(id) ? true : prefs.removedMates.includes(id) ? false : isAuto;
  return {
    id, name, isTarget, isSource, isHoliday, isPersonal, isAuto,
    visible: !!item.selected && !item.hidden,
    isMate: isPersonal && choice,
    isWritable: !isSource && !isHoliday && ["owner", "writer"].includes(item.accessRole),
    initials: name.split(" - ")[0].trim().toUpperCase(),
    label: name.includes("CINEMA") ? "CINEMA" : name.includes("VIDEO") ? "VIDEO" : name,
  };
}

export const matchKey = (title, begin) => `${title.trim().replace(/\s+/g, " ").toLowerCase()}|${begin}`;

/** Da un evento di Google. Quelli di tutto il giorno vanno da mezzanotte a mezzanotte, ora locale. */
export function makeSlot(ev, calId) {
  const allDay = !!ev.start.date;
  const at = (x) => (allDay ? parseDay(x.date) : Date.parse(x.dateTime));
  const title = ev.summary ?? "(senza titolo)";
  const begin = at(ev.start);
  return { id: ev.id, calId, title, begin, end: at(ev.end), allDay, key: matchKey(title, begin), recurring: !!ev.recurringEventId, raw: ev };
}

export const isOut = (s) => s.title.trim().toLowerCase() === OUT.toLowerCase();
export const overlaps = (a, b) => a.begin < b.end && b.begin < a.end;

/** Copia della copertura, come «Duplica» in Google Calendar. */
export const copyBody = ({ raw }) => ({
  summary: raw.summary, location: raw.location, description: raw.description, start: raw.start, end: raw.end,
});
/** Evento «Out» di tutto il giorno, da `from` a `to` compresi (Google vuole la fine esclusa). */
export const outBody = (from, to) => ({ summary: OUT, start: { date: isoDay(from) }, end: { date: isoDay(addDays(to, 1)) } });

// ---- Dati salvati sul telefono ----

export const DEFAULT_PREFS = {
  targetId: null, myName: "", excluded: [], added: [], addedMates: [], removedMates: [], names: {}, colors: {},
};

export class Storage {
  constructor(backend, prefix = "lab.") { this.b = backend; this.p = prefix; }
  get(name, fallback) {
    try { return JSON.parse(this.b.getItem(this.p + name)) ?? fallback; } catch { return fallback; }
  }
  set(name, value) { this.b.setItem(this.p + name, JSON.stringify(value)); }
  get prefs() { return { ...DEFAULT_PREFS, ...this.get("prefs", {}) }; }
  set prefs(p) { this.set("prefs", p); }
  /** Le mie copie di copertura (chiave → VIDEO/CINEMA) e le lezioni cancellate. */
  get memory() { return { known: {}, cancelled: [], ...this.get("memory", {}) }; }
  set memory(m) { this.set("memory", m); }
  /** Conferme: chiave → lezione con esito. */
  get confirmed() { return this.get("confirmed", {}); }
  set confirmed(c) { this.set("confirmed", c); }
  get settlements() { return this.get("settlements", []); }
  set settlements(s) { this.set("settlements", s); }
}

// ---- Coperture ----

/** Calendari da leggere e da quando: la storia serve solo per coperture e calendario mio. */
export function readPlan(cals, prefs, now) {
  const today = startOfDay(now), year = yearStart(now), to = addDays(today, DAYS_AHEAD);
  const watched = (c) => prefs.added.includes(c.id) || (c.visible && !prefs.excluded.includes(c.id));
  return cals.flatMap((c) => {
    if (c.isSource || c.isTarget) return [{ cal: c, from: year, to, required: true }];
    if (c.isMate) return [{ cal: c, from: today, to }];
    if (c.isPersonal && watched(c)) return [{ cal: c, from: today, to }];
    return [];
  });
}

const uniq = (xs, key = (x) => x) => [...new Map(xs.map((x) => [key(x), x])).values()];

/**
 * Stato della schermata Coperture. `slots`: tutti gli eventi letti.
 * Le copie rimaste senza lezione sono in `orphans`: chi chiama le toglie dal calendario e poi usa `recordCancelled`.
 */
export function buildBoard(cals, slots, storage, now) {
  const prefs = storage.prefs;
  const byId = new Map(cals.map((c) => [c.id, c]));
  const person = (c) => prefs.names[c.initials] || c.initials;
  const from = startOfDay(now);
  const current = slots.filter((s) => s.end > from).sort((a, b) => a.begin - b.begin);
  const of = (test) => current.filter((s) => test(byId.get(s.calId)));
  const src = of((c) => c.isSource), mine = of((c) => c.isTarget), mates = of((c) => c.isMate);
  const personal = of((c) => c.isPersonal && !c.isMate);

  const sourceKeys = new Set(src.map((s) => s.key));
  const copies = new Map(mine.map((s) => [s.key, s]));
  const outs = [
    ...mine.filter(isOut).map((s) => [s, { key: ME, name: "Tu" }]),
    ...mates.filter(isOut).map((s) => { const c = byId.get(s.calId); return [s, { key: c.initials, name: person(c) }]; }),
  ];
  // Nel mio calendario contano come impegni solo le coperture prese, non note come «Out».
  const busy = [...personal, ...mine.filter((s) => sourceKeys.has(s.key))];

  const rows = src.map((s) => {
    const takers = uniq(mates.filter((m) => m.key === s.key).map((m) => byId.get(m.calId)), (c) => c.id);
    const copy = copies.get(s.key) ?? null;
    return {
      slot: s, source: byId.get(s.calId), copy, taken: !!copy, free: !copy && !takers.length,
      takenBy: takers.map((c) => ({ key: c.initials, name: person(c) })),
      conflicts: busy.filter((o) => o.key !== s.key && overlaps(o, s)).map((o) => ({ slot: o, cal: byId.get(o.calId) })),
      out: uniq(outs.filter(([o]) => overlaps(o, s)).map(([, n]) => n), (n) => n.key),
    };
  });

  // Lezioni cancellate: una mia copia già riconosciuta la cui lezione è sparita dal calendario di laboratorio.
  // Si decide solo se quel calendario ha ancora eventi, così un calendario svuotato o scollegato non toglie tutto.
  const memory = storage.memory;
  const labels = new Set(src.map((s) => byId.get(s.calId).label));
  const orphans = [...copies.values()].filter((c) =>
    c.end > now && !sourceKeys.has(c.key) && labels.has(memory.known[c.key]));
  const known = {};
  for (const c of copies.values()) if (memory.known[c.key] && !sourceKeys.has(c.key)) known[c.key] = memory.known[c.key];
  for (const s of src) if (copies.has(s.key)) known[s.key] = byId.get(s.calId).label;
  const cancelled = memory.cancelled.filter((c) => c.end > now && !sourceKeys.has(c.key));
  storage.memory = { known, cancelled };

  return {
    rows, orphans, cancelled,
    sources: cals.filter((c) => c.isSource),
    target: cals.find((c) => c.isTarget) ?? null,
    mates: cals.filter((c) => c.isMate),
    personal: cals.filter((c) => c.isPersonal),
    watched: readPlan(cals, prefs, now).filter((p) => p.cal.isPersonal && !p.cal.isMate).map((p) => p.cal.id),
    outs: mine.filter((s) => isOut(s) && s.end > now),
  };
}

/** Segna come cancellata una copia appena tolta dal mio calendario. */
export function recordCancelled(storage, s) {
  const { known, cancelled } = storage.memory;
  const label = known[s.key];
  delete known[s.key];
  storage.memory = { known, cancelled: [...cancelled.filter((c) => c.key !== s.key), { key: s.key, title: s.title, begin: s.begin, end: s.end, label }] };
}

export function dismissCancelled(storage, key) {
  const m = storage.memory;
  storage.memory = { ...m, cancelled: m.cancelled.filter((c) => c.key !== key) };
}

/** `mates` e `watched`: gli id spuntati nelle impostazioni. */
export function saveChoices(storage, personal, mates, watched) {
  const rest = personal.filter((c) => !mates.has(c.id));
  storage.prefs = {
    ...storage.prefs,
    addedMates: personal.filter((c) => mates.has(c.id) && !c.isAuto).map((c) => c.id),
    removedMates: personal.filter((c) => !mates.has(c.id) && c.isAuto).map((c) => c.id),
    excluded: rest.filter((c) => c.visible && !watched.has(c.id)).map((c) => c.id),
    added: rest.filter((c) => !c.visible && watched.has(c.id)).map((c) => c.id),
  };
}

// ---- Storico ----

export const hours = (p) => (p.end - p.begin) / 36e5;
export const totalHours = (ls) => ls.reduce((n, p) => n + hours(p), 0);

/** Coperture prese e già finite, più quelle confermate in passato, con i conteggi registrati. */
export function buildLedger(cals, slots, storage, now) {
  const byId = new Map(cals.map((c) => [c.id, c]));
  const labels = new Map(slots.filter((s) => byId.get(s.calId).isSource).map((s) => [s.key, byId.get(s.calId).label]));
  const stored = storage.confirmed;
  // Contano solo le copie di coperture (non note come «Out») già terminate.
  const fromCalendar = uniq(slots.filter((s) => byId.get(s.calId).isTarget && !s.allDay && s.end <= now && labels.has(s.key)), (s) => s.key)
    .map((s) => ({ key: s.key, title: s.title, begin: s.begin, end: s.end, label: labels.get(s.key), outcome: stored[s.key]?.outcome ?? null }));
  const keys = new Set(fromCalendar.map((p) => p.key));
  const items = [...fromCalendar, ...Object.values(stored).filter((p) => !keys.has(p.key))].sort((a, b) => b.begin - a.begin);

  const all = [...storage.settlements].sort((a, b) => b.id - a.id);
  const byKey = new Map(items.map((p) => [p.key, p]));
  const settled = new Set(all.flatMap((s) => s.keys));
  // Le «non fatte» si mostrano solo dopo l'ultimo conteggio, per non accumularle all'infinito.
  const last = all.length ? addDays(Math.max(...all.map((s) => parseDay(s.cutoff))), 1) : 0;
  const unsettled = items.filter((p) => p.outcome === "DONE" && !settled.has(p.key));
  const skipped = items.filter((p) => p.outcome === "SKIPPED" && p.begin >= last);
  return {
    pending: items.filter((p) => !p.outcome),
    unsettled,
    confirmed: [...unsettled, ...skipped].sort((a, b) => b.begin - a.begin),
    settled: all.map((s) => ({
      ...s, lessons: s.keys.map((k) => byKey.get(k)).filter((p) => p?.outcome === "DONE").sort((a, b) => a.begin - b.begin),
    })),
  };
}

export function setOutcome(storage, p, outcome) {
  storage.confirmed = { ...storage.confirmed, [p.key]: { ...p, outcome } };
}
export function settle(storage, lab, start, cutoff, keys, id = Date.now()) {
  storage.settlements = [...storage.settlements, { id, lab, start, cutoff, keys }];
}
export function unsettle(storage, id) {
  storage.settlements = storage.settlements.filter((s) => s.id !== id);
}

/** Video e Cinema sempre presenti (anche a zero), altri nomi solo se compaiono. */
export function byLab(lessons) {
  const extra = [...new Set(lessons.map((p) => p.label))].filter((l) => l !== "VIDEO" && l !== "CINEMA").sort();
  return ["VIDEO", "CINEMA", ...extra].map((lab) => ({ lab, lessons: lessons.filter((p) => p.label === lab) }));
}
export const labName = (l) => l.charAt(0).toUpperCase() + l.slice(1).toLowerCase();

/** CSV con «;» e virgola decimale: si apre bene in Excel italiano. */
export function csv(lessons) {
  const done = [...lessons].sort((a, b) => a.begin - b.begin);
  const day = (t) => isoDay(t).split("-").reverse().join("/");
  const lines = done.map((p) => [day(p.begin), fmtTime(p), p.label, `"${p.title.replaceAll('"', '""')}"`, fmtHours(hours(p))].join(";"));
  // BOM: Excel riconosce le lettere accentate.
  return "\uFEFF" + ["Data;Orario;Lab;Lezione;Ore", ...lines, `;;;Totale (${fmtLessons(done.length)});${fmtHours(totalHours(done))}`, ""].join("\n");
}
export const csvName = (myName, lab, tag) =>
  `Ore Lab ${labName(lab)} - ${myName.replace(/[/\\:*?"<>|]/g, "") || "coperture"} - ${tag}.csv`;
