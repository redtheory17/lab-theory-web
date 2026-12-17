// Calendari finti in memoria, per le prove: si apre con «?demo». Non tocca Google né i dati veri.
import { addDays, startOfDay } from "./core.js";

export function demoApi() {
  const cal = (id, summary, accessRole = "reader", selected = true) => ({ id, summary, accessRole, selected });
  const cals = [
    cal("v", "IPOTESI COPERTURA LAB VIDEO"), cal("c", "IPOTESI COPERTURA LAB CINEMA"),
    cal("t", "AB - Lab Video", "owner"), cal("m", "MC - Assistenza"), cal("p", "Personale", "owner"),
    cal("n", "Famiglia", "writer", false),
  ];
  const store = {}, today = startOfDay(Date.now());
  let next = 0;
  const add = (calId, ev) => { (store[calId] ??= []).push({ id: `e${++next}`, ...ev }); return ev; };
  const at = (d, h) => ({ dateTime: new Date(addDays(today, d) + h * 36e5).toISOString() });
  const day = (d) => { const x = new Date(addDays(today, d)); return { date: new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 10) }; };
  const both = (calId, copyId, summary, d, a, b) => [calId, copyId].forEach((c) => c && add(c, { summary, start: at(d, a), end: at(d, b) }));
  both("v", null, "Ripresa video 2A", 1, 9, 13);
  both("c", null, "Set cinema 3B", 1, 14, 18);
  both("p", null, "Dentista", 1, 15, 16);
  both("v", "t", "Montaggio 1C", 2, 9, 13);
  both("c", "m", "Fotografia di scena", 3, 10, 12.5);
  add("m", { summary: "Out", start: day(1), end: day(3) });
  both("v", "t", "Laboratorio luci", -4, 9, 13);
  both("c", "t", "Regia 2B", -3, 9, 11.5);
  both("v", "t", "Audio in presa diretta", -2, 9, 12);
  const time = (x) => Date.parse(x.dateTime ?? x.date);
  return {
    store,
    calendars: async () => cals,
    events: async (id, from, to) => (store[id] ?? []).filter((e) => time(e.start) < to && time(e.end) > from),
    insert: async (id, body) => add(id, structuredClone(body)),
    remove: async (id, ev) => { store[id] = store[id].filter((e) => e.id !== ev); },
  };
}

export function memoryBackend() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}
