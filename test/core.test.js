import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import * as core from "../core.js";
import { memoryBackend } from "../demo.js";

const now = new Date(2026, 10, 10, 12).getTime();
const at = (d, h) => new Date(2026, 10, 10 + d, Math.floor(h), (h % 1) * 60).getTime();
let storage, evs, n;

const items = [
  ["v", "IPOTESI COPERTURA LAB VIDEO", "reader"], ["c", "IPOTESI COPERTURA LAB CINEMA", "reader"], ["t", "AB - Lab Video", "owner"],
  ["m", "MC - Assistenza", "owner"], ["p", "Personale", "owner"], ["it#holiday@group", "Festività in Italia", "reader"], ["x", "Nascosto", "owner", false],
].map(([id, summary, accessRole, selected = true]) => ({ id, summary, accessRole, selected }));

beforeEach(() => {
  storage = new core.Storage(memoryBackend());
  storage.prefs = { ...storage.prefs, targetId: "t", myName: "Anna B/C", names: { MC: "Marco" } };
  evs = []; n = 0;
});
const add = (cal, summary, b, e, more) => { const ev = { cal, id: `e${++n}`, summary, start: { dateTime: new Date(b).toISOString() }, end: { dateTime: new Date(e).toISOString() }, ...more }; evs.push(ev); return ev; };
const read = (t = now) => {
  const cals = items.map((i) => core.makeCal(i, storage.prefs));
  const slots = core.readPlan(cals, storage.prefs, t).flatMap((p) => evs.filter((e) => e.cal === p.cal.id).map((e) => core.makeSlot(e, e.cal)).filter((s) => s.begin < p.to && s.end > p.from));
  return { cals, slots, board: core.buildBoard(cals, slots, storage, t), ledger: core.buildLedger(cals, slots, storage, t) };
};

test("ruoli dei calendari", () => {
  const { board } = read();
  assert.equal(board.target.id, "t");
  assert.deepEqual(board.sources.map((c) => c.label), ["VIDEO", "CINEMA"]);
  assert.deepEqual(board.mates.map((c) => c.id), ["m"]);
  assert.deepEqual(board.watched, ["p"]);
});

test("prendere e rilasciare", () => {
  const src = add("v", "Regia  2A ", at(1, 9), at(1, 13), { location: "Aula 3" });
  let r = read().board.rows[0];
  assert.ok(r.free);
  const body = core.copyBody(r.slot);
  assert.deepEqual(JSON.parse(JSON.stringify(body)), { summary: src.summary, location: "Aula 3", start: src.start, end: src.end });
  evs.push({ cal: "t", id: "copia", ...body });
  r = read().board.rows[0];
  assert.ok(r.taken);
  assert.equal(r.copy.id, "copia");
  assert.equal(r.conflicts.length, 0);
  evs.pop();
  assert.ok(read().board.rows[0].free);
  assert.equal(read().board.cancelled.length, 0);
});

test("presa da un collega, ignorando maiuscole e spazi", () => {
  add("v", "Regia 2A", at(1, 9), at(1, 13));
  add("m", " regia   2a", at(1, 9), at(1, 13));
  const r = read().board.rows[0];
  assert.deepEqual(r.takenBy, [{ key: "MC", name: "Marco" }]);
  assert.ok(!r.free);
});

test("conflitti", () => {
  add("v", "Regia", at(1, 9), at(1, 13));
  add("p", "Dentista", at(1, 12), at(1, 14));
  add("p", "Dopo", at(1, 13), at(1, 14));
  add("t", "Nota mia", at(1, 9), at(1, 10));
  add("x", "Nel calendario nascosto", at(1, 9), at(1, 10));
  add("c", "Set", at(1, 10), at(1, 12));
  add("t", "Set", at(1, 10), at(1, 12));
  const titles = () => read().board.rows.find((r) => r.slot.title === "Regia").conflicts.map((c) => c.slot.title).sort();
  assert.deepEqual(titles(), ["Dentista", "Set"]);
  core.saveChoices(storage, read().board.personal, new Set(["m"]), new Set(["x"]));
  assert.deepEqual(titles(), ["Nel calendario nascosto", "Set"]);
});

test("Out di più giorni, anche sul cambio d'ora", () => {
  add("v", "Regia", at(2, 9), at(2, 13));
  evs.push({ cal: "t", id: "o", ...core.outBody(at(1, 0), at(3, 0)) });
  evs.push({ cal: "m", id: "o2", ...core.outBody(at(2, 0), at(2, 0)) });
  evs.push({ cal: "p", id: "o3", summary: "Ferie", start: { date: "2026-11-12" }, end: { date: "2026-11-13" } });
  const { board } = read();
  assert.deepEqual(board.rows[0].out, [{ key: "ME", name: "Tu" }, { key: "MC", name: "Marco" }]);
  assert.deepEqual(board.rows[0].conflicts.map((c) => c.slot.title), ["Ferie"]);
  assert.equal(core.dayCount(board.outs[0]), 3);
  assert.equal(core.fmtPeriod(board.outs[0]), "11 nov 2026 – 13 nov 2026");
  const dst = core.outBody(new Date(2026, 9, 24).getTime(), new Date(2026, 9, 25).getTime());
  assert.deepEqual([dst.start.date, dst.end.date], ["2026-10-24", "2026-10-26"]);
  assert.equal(core.dayCount(core.makeSlot({ id: "d", ...dst }, "t")), 2);
});

test("lezione cancellata", () => {
  const lesson = add("v", "Regia", at(1, 9), at(1, 13));
  add("v", "Altra", at(2, 9), at(2, 13));
  add("t", "Regia", at(1, 9), at(1, 13));
  add("t", "Nota", at(1, 15), at(1, 16));
  assert.equal(read().board.orphans.length, 0);
  evs = evs.filter((e) => e !== lesson);
  const { orphans } = read().board;
  assert.deepEqual(orphans.map((o) => o.title), ["Regia"]);
  core.recordCancelled(storage, orphans[0]);
  evs = evs.filter((e) => e.id !== orphans[0].id);
  const { board } = read();
  assert.deepEqual([board.orphans.length, board.cancelled.length, board.cancelled[0].label], [0, 1, "VIDEO"]);
  core.dismissCancelled(storage, board.cancelled[0].key);
  assert.equal(read().board.cancelled.length, 0);
});

test("un calendario di coperture vuoto non toglie le mie copie", () => {
  add("v", "Regia", at(1, 9), at(1, 13));
  add("t", "Regia", at(1, 9), at(1, 13));
  read();
  const all = evs;
  evs = evs.filter((e) => e.cal !== "v");
  assert.equal(read().board.orphans.length, 0);
  evs = all;
  assert.ok(read().board.rows[0].taken);
});

test("scelte delle impostazioni", () => {
  core.saveChoices(storage, read().board.personal, new Set(["p"]), new Set(["m"]));
  const { board } = read();
  assert.deepEqual([board.mates.map((c) => c.id), board.watched], [["p"], ["m"]]);
});

test("storico, conteggi e CSV", () => {
  for (const [cal, title, d, h] of [["v", 'Regia "A"', -3, 4], ["c", "Set", -2, 2.5]]) {
    add(cal, title, at(d, 9), at(d, 9 + h));
    add("t", title, at(d, 9), at(d, 9 + h));
  }
  add("t", "Nota", at(-1, 9), at(-1, 10));
  let l = read().ledger;
  assert.deepEqual(l.pending.map((p) => p.title), ["Set", 'Regia "A"']);
  l.pending.forEach((p) => core.setOutcome(storage, p, "DONE"));
  evs = []; // le confermate restano anche se spariscono dal calendario
  l = read().ledger;
  assert.equal(core.totalHours(l.unsettled), 6.5);
  const [video] = core.byLab(l.unsettled);
  assert.equal(core.csv(video.lessons), '\uFEFFData;Orario;Lab;Lezione;Ore\n07/11/2026;09:00–13:00;VIDEO;"Regia ""A""";4\n;;;Totale (1 lezione);4\n');
  assert.equal(core.csvName(storage.prefs.myName, "VIDEO", "x"), "Ore Lab Video - Anna BC - x.csv");
  core.settle(storage, "VIDEO", "2026-11-01", "2026-11-10", video.lessons.map((p) => p.key), 1);
  l = read().ledger;
  assert.deepEqual([l.unsettled.map((p) => p.label), l.settled[0].lessons.length], [["CINEMA"], 1]);
  core.unsettle(storage, 1);
  assert.equal(read().ledger.unsettled.length, 2);
});

test("formati", () => {
  assert.equal(core.fmtDay(now), "mar 10 nov");
  assert.equal(core.fmtHours(2.5), "2,5");
  assert.equal(core.yearStart(new Date(2027, 1, 1).getTime()), new Date(2026, 8, 1).getTime());
});
