import * as core from "./core.js";
import { ME } from "./core.js";
import { CLIENT_ID } from "./config.js";
import { AuthError, finishSignIn, google, knownUser, signIn, signOut, token, userEmail } from "./google.js";

const params = new URLSearchParams(location.search);
const demo = params.has("demo") ? await import("./demo.js") : null;
const api = demo ? demo.demoApi() : google;
const storage = new core.Storage(demo ? demo.memoryBackend() : localStorage);
const root = document.getElementById("app");

/** Stesso ordine dell'app Android: riflesso e bordo delle card. */
const PALETTE = [
  ["verde", "#15502E", "#46B870"], ["blu", "#173F70", "#4F8FD8"], ["arancio", "#603512", "#DB8C45"],
  ["viola", "#3E1F66", "#9D6FE0"], ["rosso", "#5E1616", "#E05555"], ["turchese", "#0F4D4D", "#3CC2C2"],
  ["rosa", "#5C1A45", "#E06AB4"], ["giallo", "#524412", "#D8B83C"], ["grigio", "#242424", "#444444"],
];
const FREE = ["nessuno", "#1E1E1E", "#3A3A3A"], OTHER = PALETTE[8], RED = PALETTE[4];
const DEFAULT_COLORS = { [ME]: 0, MC: 1, CP: 2, TN: 3 };
const colorIndex = (key) => storage.prefs.colors[key] ?? DEFAULT_COLORS[key];
const tint = (key) => PALETTE[colorIndex(key)] ?? OTHER;

const state = { view: "loading", tab: 0, filter: "Tutte", busy: false, cals: [], board: null, ledger: null, error: null, notice: null, open: new Set(), editing: new Set() };

// ---- Piccolo costruttore di elementi: i testi dei calendari entrano sempre come testo, mai come HTML ----

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "tint") { el.style.setProperty("--glow", v[1]); el.style.setProperty("--edge", v[2]); }
    else if (k === "color") el.style.color = v;
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}
const btn = (cls, label, onclick, attrs) => h("button", { type: "button", class: cls, onclick, ...attrs }, label);
const ICONS = {
  refresh: "M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7",
  out: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9 15h6",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
};
function icon(name, label, onclick) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return h("button", { type: "button", class: "icon", "aria-label": label, title: label, onclick }, svg);
}

// ---- Caricamento e modifiche ----

let loadSeq = 0;

async function load() {
  const seq = ++loadSeq;
  try {
    const now = Date.now();
    const cals = (await api.calendars()).map((c) => core.makeCal(c, storage.prefs))
      .sort((a, b) => a.name.localeCompare(b.name, "it"));
    if (seq !== loadSeq) return;
    state.cals = cals;
    state.error = state.notice = null;
    if (!storage.prefs.targetId) { state.view = "setup"; return render(); }
    const failed = [];
    const slots = (await Promise.all(core.readPlan(cals, storage.prefs, now).map(async ({ cal, from, to, required }) => {
      try { return (await api.events(cal.id, from, to)).map((e) => core.makeSlot(e, cal.id)); }
      catch (e) {
        // Senza un calendario di coperture i dati sarebbero sbagliati; senza uno secondario si va avanti, dicendolo.
        if (required || e instanceof AuthError) throw e;
        failed.push(cal.name);
        return [];
      }
    }))).flat();
    if (seq !== loadSeq) return; // nel frattempo è partita una lettura più recente
    const board = core.buildBoard(cals, slots, storage, now);
    state.ledger = core.buildLedger(cals, slots, storage, now);
    state.board = board;
    if (failed.length) state.notice = `Non riesco a leggere: ${failed.join(", ")}. Conflitti e prese potrebbero essere incompleti.`;
    state.view = "main";
    render();
    for (const o of board.orphans) {
      if (o.recurring) continue;
      await api.remove(o.calId, o.id);
      core.recordCancelled(storage, o);
      board.cancelled = storage.memory.cancelled;
      render();
    }
  } catch (e) {
    if (seq === loadSeq) fail(e);
  }
}

function fail(e) {
  if (e instanceof AuthError) return reconnect();
  console.error(e);
  state.error = e.message;
  if (state.view === "loading") state.view = "failed";
  render();
}

/** Accesso scaduto (dura un'ora): si prova a rinnovarlo da soli, al massimo una volta ogni mezzo minuto. */
function reconnect() {
  const last = Number(sessionStorage.getItem("lab.retry") ?? 0);
  if (knownUser() && Date.now() - last > 30_000) {
    sessionStorage.setItem("lab.retry", String(Date.now()));
    return signIn(true);
  }
  state.view = "login";
  render();
}

/** Esegue una modifica su Google e ricarica. */
async function change(work) {
  if (state.busy) return;
  state.busy = true;
  render();
  let error = null;
  try { await work(); } catch (e) { error = e; }
  state.busy = false;
  if (error instanceof AuthError) return reconnect();
  await load();
  if (error) { state.error = error.message; render(); }
}

/** Modifica solo ai dati sul telefono: non serve rileggere, ma lo storico va ricalcolato. */
async function local(work) { work(); await load(); }

async function toggle(row) {
  const target = state.board.target;
  await change(async () => {
    if (row.copy) await removeMine(row.copy);
    else await api.insert(target.id, core.copyBody(row.slot));
  });
}
async function removeMine(slot) {
  if (slot.recurring) throw new Error("È un evento ricorrente: eliminalo da Google Calendar.");
  await api.remove(slot.calId, slot.id);
}

// ---- Finestre ----

function dialog(title, body, actions) {
  const d = h("dialog", { "aria-label": title }, h("h2", null, title), h("div", { class: "body" }, body), h("div", { class: "actions" }, actions((f) => () => { d.close(); f?.(); })));
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}
const confirmBox = (title, text, yes, action, no = "Annulla") =>
  dialog(title, h("p", { class: "pre" }, text), (close) => [btn("text", no, close()), btn("solid", yes, close(action))]);

function check(cal, on, onchange, type = "checkbox") {
  return h("label", { class: "check" }, h("input", { type, name: type === "radio" ? "target" : null, checked: on, onchange }),
    h("span", null, cal.name, !cal.visible && h("small", null, "nascosto in Google Calendar")));
}

function dateField(label, value, onchange) {
  return h("label", { class: "field" }, label, h("input", { type: "date", value, required: true, onchange: (e) => { if (e.target.value) onchange(e.target.value); else e.target.value = value; } }));
}

function openOuts() {
  const today = core.isoDay(Date.now());
  let from = today, to = today;
  const { outs, target } = state.board;
  const fields = h("div", { class: "fields" });
  const drawFields = () => fields.replaceChildren(
    dateField("Dal", from, (v) => { from = v; if (to < from) to = from; drawFields(); }),
    dateField("Al", to, (v) => { to = v < from ? from : v; drawFields(); }));
  drawFields();
  const d = dialog("Periodi Out", [
    h("p", { class: "dim small" }, "I giorni in cui non ci sei. Finiscono nel tuo calendario di laboratorio come «Out», tutto il giorno."),
    outs.length ? outs.map((o) => h("div", { class: "line" },
      h("span", null, core.fmtPeriod(o), h("small", null, !o.allDay ? core.fmtTime(o) : core.dayCount(o) === 1 ? "1 giorno" : `${core.dayCount(o)} giorni`)),
      icon("trash", "Elimina", () => { d.close(); confirmBox("Eliminare il periodo Out?", core.fmtPeriod(o), "Elimina", () => change(() => removeMine(o))); }),
    )) : h("p", null, "Nessun periodo segnato."),
    h("h3", null, "Aggiungi periodo"), fields,
  ], (close) => [btn("text", "Chiudi", close()),
    btn("solid", "Segna Out", close(() => change(() => api.insert(target.id, core.outBody(core.parseDay(from), core.parseDay(to))))))]);
}

function colorRow(label, key, names) {
  const dots = h("div", { class: "dots" });
  const draw = () => dots.replaceChildren(...PALETTE.map((t, i) => h("button", {
    type: "button", class: "dot", tint: t, "aria-label": `${label}: ${t[0]}`, "aria-pressed": String(colorIndex(key) === i),
    onclick: () => { const p = storage.prefs; storage.prefs = { ...p, colors: { ...p.colors, [key]: i } }; draw(); render(); },
  })));
  draw();
  return h("div", { class: "person" },
    names ? h("label", { class: "name" }, label, h("input", { type: "text", placeholder: "Nome", value: names[key] ?? "", oninput: (e) => { names[key] = e.target.value.trim(); } })) : h("span", null, label), dots);
}

function openSettings() {
  const b = state.board;
  const mates = new Set(b.mates.map((c) => c.id)), watched = new Set(b.watched), names = { ...storage.prefs.names };
  const flip = (set, id) => (set.has(id) ? set.delete(id) : set.add(id));
  const conflicts = h("div"), people = h("div");
  // Un calendario è o di un collega o un mio impegno.
  const draw = () => {
    conflicts.replaceChildren(...b.personal.filter((c) => !mates.has(c.id)).map((c) => check(c, watched.has(c.id), () => flip(watched, c.id))));
    const keys = [...new Set(b.personal.filter((c) => mates.has(c.id)).map((c) => c.initials))];
    people.replaceChildren(colorRow("Tu", ME), ...keys.map((k) => colorRow(k, k, names)));
  };
  draw();
  const d = dialog("Impostazioni", [
    accountBox(),
    h("h3", null, "Nomi e colori"), people,
    h("h3", null, "Calendari dei colleghi"),
    h("p", { class: "dim small" }, "Le coperture copiate qui risultano «Presa da …». La sigla è quella prima di « - »."),
    b.personal.map((c) => check(c, mates.has(c.id), () => { flip(mates, c.id); draw(); })),
    h("h3", null, "Controlla conflitti con"),
    h("p", { class: "dim small" }, "Scegli i calendari in cui segni i tuoi impegni."), conflicts,
    h("h3", null, "Altro"),
    btn("text left", "Cambia il mio calendario", () => { d.close(); state.view = "setup"; render(); }),
    !demo && btn("text left", "Esci da Google", () => { d.close(); signOut(); state.view = "login"; render(); }),
  ], (close) => [btn("text", "Annulla", close()), btn("solid", "Salva", close(() => local(() => {
    core.saveChoices(storage, b.personal, mates, watched);
    storage.prefs = { ...storage.prefs, names };
  })))]);
}

function openSettle(lab) {
  const lessons = state.ledger.unsettled.filter((p) => p.label === lab).sort((a, b) => a.begin - b.begin);
  // Dalla lezione più vecchia non ancora conteggiata.
  let start = core.isoDay(lessons[0].begin), end = core.isoDay(Date.now());
  const chosen = () => lessons.filter((p) => { const d = core.isoDay(p.begin); return d >= start && d <= end; });
  const total = h("p", { class: "strong" });
  const save = btn("solid", "Registra", () => { d.close(); local(() => core.settle(storage, lab, start, end, chosen().map((p) => p.key))); });
  const draw = () => {
    total.textContent = `${core.fmtHours(core.totalHours(chosen()))} ore · ${core.fmtLessons(chosen().length)}`;
    save.disabled = !chosen().length;
  };
  draw();
  const d = dialog(`Registra conteggio ${core.labName(lab)}`, [h("div", { class: "fields" },
    dateField("Dal", start, (v) => { start = v; draw(); }), dateField("Al", end, (v) => { end = v; draw(); })), total],
    (close) => [btn("text", "Annulla", close()), save]);
}

async function share(lessons, lab, tag) {
  const file = new File([core.csv(lessons)], core.csvName(storage.prefs.myName, lab, tag), { type: "text/csv" });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  const a = h("a", { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// ---- Schermate ----

const brand = () => h("h1", null, "Lab Theory");
const standalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

function loginView() {
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  return h("main", { class: "page" }, brand(),
    h("p", null, "Le coperture dei laboratori, prese dal tuo Google Calendar."),
    // Su iPhone l'icona in Home ha una memoria separata da Safari: conviene accedere solo da lì.
    ios && !standalone() ? h("div", { class: "note" }, h("strong", null, "Prima aggiungila alla schermata Home"),
      h("ol", null, h("li", null, "In Safari tocca il pulsante Condividi."), h("li", null, "Scegli «Aggiungi alla schermata Home»."), h("li", null, "Apri Lab Theory dalla nuova icona e accedi da lì.")),
      h("p", { class: "dim small" }, "Conferme e conteggi dello storico restano nell'icona: se la elimini, li perdi.")) : null,
    CLIENT_ID ? btn(ios && !standalone() ? "outline" : "solid", "Accedi con Google", () => signIn())
      : h("p", { class: "warn" }, "Manca l'id del client Google in config.js."),
    h("p", { class: "dim small" }, "L'app legge e modifica gli eventi direttamente su Google Calendar. I dati non passano da nessun altro server. ", h("a", { href: "privacy.html" }, "Privacy")));
}

/** Con quale account si sta usando l'app, e come cambiarlo. Il calendario scelto va richiesto: dipende dall'account. */
const accountBox = () => !demo && h("div", { class: "note" }, h("div", { class: "small dim" }, "Account Google in uso"), h("div", null, h("strong", null, userEmail() ?? "sconosciuto")),
  btn("text left", "Usa un altro account", () => { signOut(); storage.prefs = { ...storage.prefs, targetId: null }; signIn(); }));

function setupView() {
  const prefs = storage.prefs, cals = state.cals.filter((c) => c.isWritable), auto = cals.filter((c) => c.isAuto);
  const locked = state.cals.filter((c) => c.isPersonal && !c.isWritable);
  let chosen = cals.find((c) => c.id === prefs.targetId)?.id ?? (auto.length === 1 ? auto[0].id : null), name = prefs.myName;
  const start = btn("solid", "Inizia", () => {
    storage.prefs = { ...storage.prefs, targetId: chosen, myName: name.trim() };
    navigator.storage?.persist?.();
    state.view = "loading";
    render();
    load();
  });
  const update = () => { start.disabled = !chosen || !name.trim(); };
  update();
  return h("main", { class: "page" }, brand(),
    accountBox(),
    h("label", { class: "field" }, "Il tuo nome", h("input", { type: "text", autocomplete: "name", placeholder: "Nome e cognome (per la tabella ore)", value: name, oninput: (e) => { name = e.target.value; update(); } })),
    h("h3", null, "In quale calendario copi le coperture che prendi?"),
    cals.length ? cals.map((c) => check(c, c.id === chosen, () => { chosen = c.id; update(); }, "radio")) : h("p", { class: "dim" }, "Nessun calendario in cui puoi scrivere."),
    locked.length ? h("p", { class: "dim small" }, `Qui non puoi scrivere, quindi non li puoi scegliere: ${locked.map((c) => c.name).join(", ")}.`) : null,
    h("p", { class: "dim small" }, "Non lo vedi? Controlla che l'account qui sopra sia quello del calendario. Se non esiste ancora, crealo in Google Calendar con un nome come «AB - Lab Video», poi ricarica."), start,
    btn("text left", "Ricarica i calendari", load));
}

function mainView() {
  const { board: b, ledger: l } = state, n = l.pending.length;
  const tab = (i, label) => h("button", { type: "button", role: "tab", "aria-selected": String(state.tab === i), onclick: () => { state.tab = i; render(); scrollTo(0, 0); } }, label);
  return [h("header", null,
    h("div", { class: "bar" }, brand(), h("span", { class: "grow" }), state.busy && h("span", { class: "spin", role: "status", "aria-label": "Salvataggio" }),
      icon("refresh", "Aggiorna", load), b.target && icon("out", "Out", openOuts), icon("settings", "Impostazioni", openSettings)),
    h("div", { class: "tabs", role: "tablist" }, tab(0, "Coperture"), tab(1, n ? `Storico (${n})` : "Storico"))),
  h("main", null,
    state.error && h("p", { class: "banner", role: "alert" }, state.error),
    state.notice && h("p", { class: "banner" }, state.notice),
    state.tab ? historyView(l) : boardView(b))];
}

const FILTERS = {
  Tutte: [() => true, () => true],
  Libere: [(r) => r.free, () => false],
  Prese: [(r) => r.taken, () => true],
  Video: [(r) => r.source.label === "VIDEO", (c) => c.label === "VIDEO"],
  Cinema: [(r) => r.source.label === "CINEMA", (c) => c.label === "CINEMA"],
};

function boardView(b) {
  if (!b.sources.length || !b.target) return h("div", { class: "page" }, h("strong", null, "Calendari non trovati"),
    !b.sources.length && h("p", null, `Nessun calendario «${core.SOURCE_PREFIX} …» nel tuo account Google. Fatteli condividere e apri il link nell'email di invito.`),
    !b.target && [h("p", null, "Non trovo il tuo calendario di copertura."), btn("outline", "Scegli il mio calendario", () => { state.view = "setup"; render(); })], accountBox());
  const [rowTest, goneTest] = FILTERS[state.filter];
  const cards = [...b.rows.filter(rowTest).map((r) => [r.slot.begin, () => rowCard(r)]), ...b.cancelled.filter(goneTest).map((c) => [c.begin, () => goneCard(c)])]
    .sort((x, y) => x[0] - y[0]);
  const days = Map.groupBy ? Map.groupBy(cards, ([t]) => core.startOfDay(t)) : cards.reduce((m, c) => { const d = core.startOfDay(c[0]); return m.set(d, [...(m.get(d) ?? []), c]); }, new Map());
  return [
    h("div", { class: "chips" }, Object.keys(FILTERS).map((f) => btn("chip", f, () => { state.filter = f; render(); }, { "aria-pressed": String(state.filter === f) }))),
    h("p", { class: "dim small count" }, `${b.rows.length} coperture · ${b.rows.filter((r) => r.taken).length} prese`),
    !cards.length && h("p", { class: "dim empty" }, "Nessuna copertura qui."),
    [...days].map(([d, cs]) => [h("h2", { class: "day" }, core.fmtDay(d)), cs.map(([, draw]) => draw())]),
  ];
}

function rowCard(r) {
  const t = r.taken ? tint(ME) : r.takenBy.length ? tint(r.takenBy[0].key) : FREE;
  const who = r.takenBy.map((p) => p.name).join(" e ");
  const tap = () => {
    if (r.taken || (!r.conflicts.length && !r.takenBy.length)) return toggle(r);
    const text = [r.takenBy.length && `Già presa da ${who}`, r.conflicts.length && "Si sovrappone a:\n" + r.conflicts.map(({ slot, cal }) => `• ${core.fmtTime(slot)} ${slot.title} (${cal.name})`).join("\n")].filter(Boolean).join("\n\n");
    confirmBox(r.takenBy.length ? "Già presa" : "Sovrapposizione", text, "Prendo comunque", () => toggle(r));
  };
  return h("article", { class: "card" + (r.free || r.taken ? "" : " other"), tint: t },
    h("div", { class: "top" }, h("strong", null, core.fmtTime(r.slot)), h("span", { class: "lab" }, r.source.label), h("span", { class: "grow" }),
      r.taken ? h("strong", null, "✓ Presa") : who && h("span", { class: "dim" }, `Presa da ${who}`)),
    h("p", null, r.slot.title),
    r.out.length > 0 && h("p", { class: "small" }, r.out.map((o, i) => [i > 0 && " · ", h("span", { color: tint(o.key)[2] }, o.key === ME ? "Sei out" : `${o.name} out`)])),
    r.conflicts.length > 0 && h("p", { class: "small warn" }, "Si sovrappone a: " + r.conflicts.map(({ slot }) => `${slot.title} (${core.fmtTime(slot)})`).join(", ")),
    h("div", { class: "end" }, btn(r.taken ? "outline" : r.takenBy.length ? "text" : "solid", r.taken ? "Rilascia" : r.takenBy.length ? "Prendo anch'io" : "Prendo", tap, { disabled: state.busy })));
}

function goneCard(c) {
  return h("article", { class: "card", tint: RED },
    h("div", { class: "top" }, h("strong", null, core.fmtTime(c)), h("span", { class: "lab" }, c.label), h("span", { class: "grow" }), h("strong", { color: RED[2] }, "✕ Cancellata")),
    h("p", null, h("s", null, c.title)),
    h("p", { class: "small dim" }, "Tolta dal calendario di laboratorio: l'ho rimossa anche dal tuo."),
    h("div", { class: "end" }, btn("text", "Ok", () => local(() => core.dismissCancelled(storage, c.key)))));
}

function historyView(l) {
  const today = core.isoDay(Date.now());
  return [
    h("section", { class: "summary" },
      h("p", { class: "dim" }, "Da conteggiare" + (l.pending.length ? ` · ${l.pending.length} da confermare` : "")),
      h("div", { class: "labs" }, core.byLab(l.unsettled).map(({ lab, lessons }) => h("div", null,
        h("span", { class: "dim" }, core.labName(lab)), h("strong", { class: "hours" }, `${core.fmtHours(core.totalHours(lessons))} ore`), h("small", { class: "dim" }, core.fmtLessons(lessons.length)),
        btn("outline", "Condividi tabella", () => share(lessons, lab, `da conteggiare ${today}`), { disabled: !lessons.length }),
        btn("text", "Registra conteggio", () => openSettle(lab), { disabled: !lessons.length })))),
      h("div", { class: "total" }, h("span", null, "Totale"), h("span", null, `${core.fmtHours(core.totalHours(l.unsettled))} ore · ${core.fmtLessons(l.unsettled.length)}`))),
    !l.pending.length && !l.confirmed.length && !l.settled.length && h("p", { class: "dim empty" }, "Qui compaiono le coperture prese, quando sono passate."),
    l.pending.length > 0 && [h("h2", { class: "day" }, "Da confermare"), l.pending.map(pastCard)],
    l.confirmed.length > 0 && [h("h2", { class: "day" }, "Confermate, non ancora conteggiate"), l.confirmed.map(pastCard)],
    l.settled.length > 0 && [h("h2", { class: "day" }, "Conteggi registrati"), l.settled.map(settledCard)],
  ];
}

function pastCard(p) {
  const set = (o) => local(() => { state.editing.delete(p.key); core.setOutcome(storage, p, o); });
  const asking = !p.outcome || state.editing.has(p.key);
  return h("article", { class: "card" + (p.outcome === "SKIPPED" ? " skipped" : ""), tint: p.outcome === "DONE" ? tint(ME) : p.outcome ? OTHER : FREE },
    h("div", { class: "top" }, h("strong", null, `${core.fmtDay(p.begin)} · ${core.fmtTime(p)}`), h("span", { class: "lab" }, p.label), h("span", { class: "grow" }), h("strong", null, `${core.fmtHours(core.hours(p))} h`)),
    h("p", null, p.title),
    h("div", { class: "end" }, asking
      ? [btn("text", "Non fatta", () => set("SKIPPED")), btn("solid", "Fatta", () => set("DONE"))]
      : [h("strong", null, p.outcome === "DONE" ? "✓ Fatta" : "Non fatta"), h("span", { class: "grow" }), btn("text", "Modifica", () => { state.editing.add(p.key); render(); })]));
}

function settledCard(s) {
  const open = state.open.has(s.id), range = `${core.fmtDate(core.parseDay(s.start))} – ${core.fmtDate(core.parseDay(s.cutoff))}`;
  return h("article", { class: "card", tint: OTHER },
    h("strong", null, `${core.labName(s.lab)} · ${range}`),
    h("p", { class: "strong" }, `${core.fmtHours(core.totalHours(s.lessons))} ore · ${core.fmtLessons(s.lessons.length)}`),
    open && s.lessons.map((p) => h("p", { class: "small dim" }, `${core.fmtDay(p.begin)} · ${core.fmtHours(core.hours(p))} h · ${p.title}`)),
    h("div", { class: "end" }, btn("text left dim", open ? "Nascondi lezioni" : "Mostra lezioni", () => { open ? state.open.delete(s.id) : state.open.add(s.id); render(); }, { "aria-expanded": String(open) }), h("span", { class: "grow" }),
      btn("text", "Annulla", () => confirmBox("Annullare il conteggio?", `Le lezioni del periodo ${range} tornano tra quelle da conteggiare.`, "Annulla conteggio", () => local(() => core.unsettle(storage, s.id)), "Indietro")),
      btn("text", "Condividi", () => share(s.lessons, s.lab, `conteggio ${s.start}_${s.cutoff}`), { disabled: !s.lessons.length })));
}

function render() {
  const y = scrollY, chips = document.querySelector(".chips")?.scrollLeft ?? 0;
  const views = {
    loading: () => h("main", { class: "page center" }, h("span", { class: "spin", role: "status", "aria-label": "Caricamento" })),
    failed: () => h("main", { class: "page" }, brand(), h("p", { class: "warn", role: "alert" }, state.error), btn("solid", "Riprova", load), accountBox()),
    login: () => [state.error && h("p", { class: "banner", role: "alert" }, state.error), loginView()],
    setup: setupView,
    main: mainView,
  };
  root.replaceChildren(...[views[state.view]()].flat(9).filter(Boolean));
  const c = document.querySelector(".chips");
  if (c) c.scrollLeft = chips;
  scrollTo(0, y);
}

// ---- Avvio ----

const loginError = demo ? null : finishSignIn();
render();
if (loginError) { state.error = loginError; state.view = "login"; render(); }
else if (demo || token()) load();
else reconnect();

// Tornando all'app si rilegge tutto, ma non mentre si compila qualcosa.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || state.view !== "main" || state.busy || document.querySelector("dialog[open]")) return;
  load();
});
