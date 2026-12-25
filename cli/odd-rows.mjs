#!/usr/bin/env node
// Made from cli/main.ts with `npm run build`.
// cli/main.ts
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";

// .claude-plugin/plugin.json
var version = "0.6.2";

// hooks/look.ts
var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
var WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
var DAY = 864e5;
var ID = /(^|[ _-])(id|no|nr|number|key|code|zip|phone)$|(Id|ID|Key)$/;
var TOTAL = /^\s*(grand |sub)?-?totals?\b|^\s*(sum|gesamt|summe)\s*$/i;
var NO_DATE = /^(0001-01-01|1753-01-01|1899-12-3[01]|1900-01-01|1970-01-01)/;
var OFTEN_BELOW = /temp|celsius|fahrenheit|(^|_)(lat|lon|lng|net)(_|$)|latitude|longitude|change|diff|delta|growth|profit|margin|balance|return|gain|loss|variance|deviation|altitude|elevation|offset/i;
var TEST = /(^|[^\p{L}])(test|tests|testing|training|dummy|fake|demo|qa|sample|example)([^\p{L}]|$)/iu;
var WHO = /name|customer|client|account|user|mail|company|contact|owner|vendor|supplier|patient|member|guest|buyer/i;
var SAME_PLACE = [
  ["usa", "us", "unitedstates", "unitedstatesofamerica", "america"],
  ["uk", "unitedkingdom", "greatbritain", "gb", "england"],
  ["uae", "unitedarabemirates"],
  ["netherlands", "thenetherlands", "holland"],
  ["czechia", "czechrepublic"],
  ["southkorea", "korea", "republicofkorea"],
  ["russia", "russianfederation"],
  ["germany", "deutschland", "de"]
];
var show = (value) => value.toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) < 100 ? 3 : 0 });
var percent = (part) => part > 0 && part < 0.01 ? "less than 1%" : `${show(Math.round(part * 100))}%`;
var exactly = (count) => `${show(count)} row${count === 1 ? "" : "s"}`;
var share = 1;
var roughly = (count) => share === 1 ? show(count) : show(Number((count * share).toPrecision(2)));
var rowsOf = (count) => share === 1 ? exactly(count) : `about ${roughly(count)} rows`;
var some = (names, most = 3) => names.slice(0, most).join(", ") + (names.length > most ? ` and ${names.length - most} more` : "");
var median = (values2) => values2.sort((a, b) => a - b)[values2.length >> 1] ?? NaN;
var add = (map, key, count = 1) => map.set(key, (map.get(key) ?? 0) + count);
var bare = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function called(period) {
  const [year = "", month, day] = period.split("-");
  return [day === void 0 ? "" : `${Number(day)} `, month === void 0 ? "" : `${MONTHS[Number(month) - 1]} `, year].join("");
}
function calledAll(periods, all) {
  const at = new Map(all.map((one, n) => [one, n]));
  const groups = [];
  for (const one of periods) {
    const last = groups[groups.length - 1];
    if (last !== void 0 && at.get(one) === (at.get(last[last.length - 1] ?? "") ?? -9) + 1) last.push(one);
    else groups.push([one]);
  }
  return some(groups.map((group) => group.length === 1 ? called(group[0] ?? "") : `${called(group[0] ?? "")} to ${called(group[group.length - 1] ?? "")}`), 4);
}
function toNumber(cell) {
  if (typeof cell === "number") return cell;
  if (cell === "") return NaN;
  const plain = Number(cell);
  if (!Number.isNaN(plain)) return plain;
  const digits = cell.replace(/[$€£\s,]/g, "").replace(/%$/, "");
  return digits === "" ? NaN : Number(digits);
}
function study(name, cells, isUsed, isFirst, isJoined = false) {
  const filled = [];
  for (let n = 0; n < cells.length && filled.length < 400; n += Math.max(1, Math.floor(cells.length / 1e3))) {
    const cell = cells[n];
    if (cell !== void 0 && cell !== "") filled.push(cell);
  }
  const most = (test) => filled.length > 0 && filled.filter(test).length >= filled.length * 0.8;
  const isDay = (cell) => (/^\d+$/.test(String(cell)) ? /date|day|(^|_)dt/i.test(name) && String(cell).length === 8 : true) && toDay(cell, true) !== "";
  const kind = most(isDay) ? "date" : /year|season/i.test(name) && most((cell) => /^(19|20)\d\d$/.test(String(cell))) ? "year" : most((cell) => !Number.isNaN(toNumber(cell))) ? "number" : "text";
  const counts = /* @__PURE__ */ new Map();
  let isMany = false;
  let last = "";
  let run = 0;
  for (let n = 0; n < cells.length; n++) {
    const cell = String(cells[n]);
    if (cell === last) {
      run += 1;
      continue;
    }
    if (last !== "") add(counts, last, run);
    last = cell;
    run = 1;
    if (n > 2e4 && n < 20100 && counts.size > n * 0.94) {
      isMany = true;
      break;
    }
  }
  if (last !== "" && !isMany) add(counts, last, run);
  isMany ||= cells.length > 20 && counts.size > cells.length * 0.8;
  const isKey = isFirst || ID.test(name);
  const own = isMany && isKey ? counts.size > 0 && cells.length <= 2e4 ? counts.size : new Set(cells).size : 0;
  const isUnique = own === cells.length || isMany && !isKey && counts.size === cells.length && kind !== "number";
  isMany ||= counts.size > cells.length * 0.5;
  if (isUnique) counts.clear();
  const canBeKey = isFirst && kind !== "date" && !(kind === "number" && filled.some((cell) => toNumber(cell) % 1 !== 0));
  return {
    name,
    kind,
    cells,
    counts,
    isUnique,
    isMany,
    isUsed,
    isJoined,
    extra: canBeKey && own > cells.length * (ID.test(name) ? 0.8 : 0.97) ? cells.length - own : 0,
    isId: isUnique || ID.test(name) && kind !== "date",
    numbers: kind === "number" ? Float64Array.from(cells, toNumber) : new Float64Array(0)
  };
}
var NUMBERS = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d\d(?=$| ))/;
function toDay(cell, isDayFirst) {
  const text = String(cell);
  if (/^\d{4}-\d\d-\d\d/.test(text)) return text.slice(0, 10);
  const day = (year = "", month2 = "", date = "1") => {
    const [m, d] = [Number(month2), Number(date)];
    const full = year.length === 2 ? `${Number(year) < 70 ? 20 : 19}${year}` : year;
    return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${full}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : "";
  };
  const plain = /^((?:19|20)\d\d)([-/])(\d{1,2})(?:\2(\d{1,2}))?(?!\d)/.exec(text) ?? /^((?:19|20)\d\d)()(\d\d)(\d\d)$/.exec(text);
  if (plain !== null) return day(plain[1], plain[3], plain[4]);
  const numbers = NUMBERS.exec(text);
  if (numbers !== null) return isDayFirst ? day(numbers[4], numbers[3], numbers[1]) || day(numbers[4], numbers[1], numbers[3]) : day(numbers[4], numbers[1], numbers[3]) || day(numbers[4], numbers[3], numbers[1]);
  const words = /^(?:(\d{1,2})[ -])?([a-z]{3,9})\.?[ -](?:(\d{1,2}),? )?(\d{4}|\d\d$)/i.exec(text);
  const month = words === null ? -1 : MONTHS.findIndex((name) => name.toLowerCase().startsWith((words[2] ?? "").toLowerCase()));
  return month === -1 ? "" : day(words?.[4], String(month + 1), words?.[1] ?? words?.[3]);
}
function timeOf(columns, points, today2) {
  const fit = [...columns.filter((one) => one.kind === "date" && one.counts.size !== 1), ...columns.filter((one) => one.kind === "year" && one.counts.size > 2)];
  const column = fit.find((one) => one.isUsed) ?? fit[0];
  if (column === void 0) return null;
  const [days, perDay] = [[], /* @__PURE__ */ new Map()];
  let of = column.cells.map(String);
  let unit = "year";
  if (column.kind === "date") {
    const sample = String(column.cells.find((cell) => cell !== "") ?? "");
    const parts = NUMBERS.test(sample) ? column.cells.map((cell) => NUMBERS.exec(String(cell))) : [];
    const [dayFirst, monthFirst] = [1, 3].map((n) => parts.filter((part) => Number(part?.[n]) > 12).length);
    if (dayFirst > 0 && monthFirst > 0) {
      points.push({ of: [column.name], weight: 3, rows: Math.min(dayFirst, monthFirst), text: `${column.name} mixes two ways to write a date: in ${rowsOf(dayFirst)} the day comes first, in ${rowsOf(monthFirst)} the month.` });
    }
    const isDayFirst = dayFirst + monthFirst > 0 ? dayFirst >= monthFirst : /\d[.-]\d/.test(sample);
    let [late, before, day] = [0, "", ""];
    for (const cell of column.cells) {
      if (cell !== before) day = toDay(cell, isDayFirst);
      before = cell;
      if (day > today2) late += 1;
      days.push(day);
      if (day !== "") add(perDay, day);
    }
    const none = [...perDay].filter(([date]) => NO_DATE.test(date)).filter(([date, rows]) => {
      const others = [...perDay].filter(([other]) => other !== date);
      return !others.some(([other]) => Math.abs(Date.parse(other) - Date.parse(date)) < 366 * DAY) || rows >= Math.max(5, median(others.map(([, count]) => count)) * 5);
    });
    for (const [date] of none) {
      perDay.delete(date);
      days.forEach((one, r) => one === date && (days[r] = ""));
    }
    for (const [date, rows] of none) points.push({ of: [column.name], weight: 3, rows, text: `${column.name} is ${called(date)} in ${rowsOf(rows)}, a date that programs fill in when they have none.` });
    if (late > 0) points.push({ of: [column.name], weight: 2, rows: late, text: `${column.name} is later than today in ${rowsOf(late)}.` });
    const known = [...perDay.keys()].sort();
    const length = (Date.parse(known[known.length - 1] ?? "") - Date.parse(known[0] ?? "")) / DAY + 1;
    unit = length > 92 || length > 45 && column.cells.length < length * 10 ? "month" : "day";
    of = unit === "month" ? days.map((one) => one.slice(0, 7)) : days;
  }
  const counts = /* @__PURE__ */ new Map();
  if (column.kind === "date") for (const [day, count] of perDay) add(counts, unit === "month" ? day.slice(0, 7) : day, count);
  else for (const one of of) if (one !== "") add(counts, one);
  const names = [...counts.keys()].sort();
  const series = [];
  for (let at = names[0] ?? ""; at !== "" && at <= (names[names.length - 1] ?? "") && series.length < 1e3; ) {
    series.push({ name: at, rows: counts.get(at) ?? 0 });
    const [year = 0, month = 1, day = 1] = at.split("-").map(Number);
    at = new Date(Date.UTC(year + (unit === "year" ? 1 : 0), month - 1 + (unit === "month" ? 1 : 0), day + (unit === "day" ? 1 : 0))).toISOString().slice(0, { year: 4, month: 7, day: 10 }[unit]);
  }
  return { column: column.name, unit, of, series, days, perDay };
}
function isRegular(counts) {
  const some2 = counts.filter((count) => count > 0);
  const usual = median([...some2]);
  return some2.length > 5 && some2.filter((count) => count === usual).length >= some2.length * 0.9;
}
function overTime({ column, unit, series, perDay }, size) {
  const points = [];
  const all = series.map((one) => one.name);
  const isSteady = isRegular(series.map((one) => one.rows));
  const gaps = series.filter((one, n) => one.rows === 0 && (isSteady || median(series.slice(Math.max(0, n - 3), n + 4).map((other) => other.rows)) >= Math.max(5, size / series.length / 10)));
  if (gaps.length > 0 && gaps.length <= series.length / 4) points.push({ weight: 3, rows: 0, text: `There are no rows at all for ${calledAll(gaps.map((one) => one.name), all)}.` });
  if (unit !== "day") {
    for (const [n, one] of series.entries()) {
      const around = series.slice(Math.max(0, n - 2), n + 3).filter((other) => other !== one).map((other) => other.rows);
      const [usual, before, after] = [median([...around]), series[n - 1]?.rows, series[n + 1]?.rows];
      if (before === void 0 || after === void 0 || Math.abs(one.rows - usual) < Math.max(20, size * 0.01)) continue;
      const isHigh = one.rows >= usual * 1.7 && one.rows >= Math.max(before, after) * 1.4;
      const isLow = one.rows > 0 && one.rows <= usual * 0.5 && one.rows <= Math.min(before, after) * 0.65;
      if (isHigh || isLow) points.push({ weight: 2, rows: Math.abs(one.rows - usual), text: `${called(one.name)} has ${rowsOf(one.rows)}. The ${unit}s around it have about ${roughly(usual)}.` });
    }
  }
  const sorted = [...perDay.keys()].sort();
  const [first = "", last = ""] = [sorted[0], sorted[sorted.length - 1]];
  if (unit === "month") {
    const daysIn = /* @__PURE__ */ new Map();
    for (const day of sorted) add(daysIn, day.slice(0, 7));
    const usual = median([...daysIn.values()]);
    const rowsIn = new Map(series.map((one) => [one.name, one.rows]));
    const thin = [...daysIn].filter(([month, count]) => count <= usual * 0.6 && (rowsIn.get(month) ?? 0) >= 100 && month !== last.slice(0, 7) && month !== first.slice(0, 7)).map(([month]) => month);
    if (usual >= 25 && thin.length > 0 && thin.length < daysIn.size / 2) {
      points.push({ weight: 3, rows: 0, text: `In ${calledAll(thin, all)} there are rows on only ${show(daysIn.get(thin[0] ?? "") ?? 0)} days of the month, in other months on about ${show(usual)}.` });
    }
    if (usual >= 25 && Number(last.slice(8)) < 25) points.push({ of: [column], weight: 1, rows: 0, text: `The last month isn't complete: the rows end on ${called(last)}.` });
  }
  const length = (Date.parse(last) - Date.parse(first)) / DAY + 1;
  const isSame = isRegular([...perDay.values()]);
  const isAlways = sorted.length >= length * 0.9;
  if (sorted.length < 14 || !(isAlways || isSame && sorted.length >= length * 0.6)) return points;
  const missing = [];
  let expected = 0;
  const allDays = Array.from({ length }, (_, n) => new Date(Date.parse(first) + n * DAY).toISOString().slice(0, 10));
  const isOpen = WEEKDAYS.map((_, weekday) => {
    const dates = allDays.filter((_2, n) => (new Date(first).getUTCDay() + n) % 7 === weekday);
    return isAlways || dates.filter((day) => perDay.has(day)).length >= dates.length * 0.5;
  });
  for (const [n, day] of allDays.entries()) {
    if (isOpen[(new Date(first).getUTCDay() + n) % 7] !== true) continue;
    const rows = perDay.get(day) ?? 0;
    const around = [-28, -21, -14, -7, 7, 14, 21, 28].map((step) => perDay.get(allDays[n + step] ?? "")).filter((one) => one !== void 0);
    const usual = median(around);
    if (usual > 0) expected += Math.exp(-usual);
    if (rows === 0 && (usual >= 5 || isSame) && !gaps.some((one) => one.name === day || one.name === day.slice(0, 7))) missing.push(day);
    else if (around.length > 2 && usual >= 3 && (rows > usual || n > 0 && n < length - 1) && (rows >= usual * 5 || rows <= usual * 0.2) && Math.abs(rows - usual) >= Math.max(20, size * 5e-4)) {
      points.push({ weight: 2, rows: Math.abs(rows - usual), text: `${called(day)} has ${rowsOf(rows)}. Other ${WEEKDAYS[new Date(day).getUTCDay()]} around it have about ${roughly(usual)}.` });
    }
  }
  const isLong = missing.some((day, n) => n > 1 && Date.parse(day) - Date.parse(missing[n - 2] ?? "") <= 4 * DAY);
  const isChance = !isSame && expected > 0.05 && missing.length <= 1 + 3 * expected;
  if (missing.length > 0 && !isChance && (isAlways || isLong || missing.length <= 3)) {
    points.push({ weight: isAlways || isLong ? 3 : 1, rows: 0, text: `There are no rows for ${calledAll(missing, allDays)}, but for ${isAlways ? "every other day" : "nearly every other day of the kind"}.` });
  }
  return points;
}
function copies(columns, time, size) {
  const points = [];
  const share2 = (chosen) => {
    const seen = /* @__PURE__ */ new Map();
    const keys = new Array(size);
    for (let r = 0; r < size; r++) {
      let key2 = "";
      for (const column of chosen) key2 += `${column.cells[r]}`;
      keys[r] = key2;
      add(seen, key2);
    }
    const found = /* @__PURE__ */ new Map();
    let total = 0;
    for (let r = 0; r < size; r++) {
      if (seen.get(keys[r] ?? "") === 1) continue;
      total += 1;
      if (time !== null) add(found, time.of[r] ?? "");
    }
    return { total, found };
  };
  let isCopied = false;
  if (!columns.some((column) => column.isUnique)) {
    const { total, found } = share2(columns);
    const where = found.size === 1 ? `, all in ${called([...found.keys()][0] ?? "")}` : "";
    const isTelling = columns.some((column) => !column.isJoined && (column.isMany || ID.test(column.name)));
    isCopied = total > 4 && total > size * 0.01 && (isTelling || time !== null && found.size <= time.series.length / 4);
    if (isCopied) points.push({ weight: 3, rows: Math.round(total / 2), text: `${rowsOf(total)} have an exact copy in the table${where}.` });
  }
  const key = columns.find((column) => column.extra > 0);
  if (key !== void 0 && !isCopied) {
    points.push({ weight: 3, rows: key.extra, text: `${key.name} is different in nearly every row, but ${rowsOf(key.extra)} ${key.extra === 1 ? "repeats" : "repeat"} a value that is there already.` });
  }
  const isKey = (column) => column.isUnique || column.isId && column.counts.size > size * 0.2;
  const [ids, rest] = [columns.filter(isKey), columns.filter((column) => !isKey(column) && !column.isJoined)];
  const others = rest.filter((column) => column.name !== time?.column);
  for (const [n, chosen] of [rest, others].entries()) {
    if (isCopied || ids.length === 0 || chosen.length < 2 || time === null || n === 1 && !(others.length > 2 && others.some((column) => column.kind === "text" && column.isMany))) continue;
    const { found } = share2(chosen);
    const shares = time.series.filter((one) => one.rows >= 20).map((one) => ({ ...one, part: (found.get(one.name) ?? 0) / one.rows }));
    const usual = median(shares.map((one) => one.part));
    const high = shares.filter((one) => n === 0 ? one.part >= 0.2 && one.part >= Math.max(usual, 0.01) * 10 : one.part >= Math.max(0.3, usual * 3));
    if (shares.length > 2 && high.length > 0 && high.length < shares.length / 2) {
      points.push({
        weight: 3,
        rows: Math.round(high.reduce((sum, one) => sum + one.part * one.rows, 0) / (2 - n)),
        text: `Leaving out ${some([...ids.map((id) => id.name), ...n === 1 ? [time.column] : []])}: ${percent(Math.max(...high.map((one) => one.part)))} of the rows in ${calledAll(high.map((one) => one.name), time.series.map((one) => one.name))} have a twin. In other ${time.unit}s it is ${percent(usual)}.`
      });
      break;
    }
  }
  const isCode = (one) => one.kind === "text" && (ID.test(one.name) || one.isUnique) && !/^[0-9a-f]{8}-|^[0-9a-f]{16,}$|\s/i.test(String(one.cells[0]));
  for (const column of size < 20 ? [] : columns.filter(isCode)) {
    const kinds = /* @__PURE__ */ new Map();
    const step = Math.max(1, Math.floor(size / 2e4));
    for (let r = 0; r < size && kinds.size < 6; r += step) {
      const cell = String(column.cells[r]);
      const start3 = /^[A-Za-z]{1,6}(?=[-_ ]?\d)/.exec(cell)?.[0]?.toUpperCase() ?? (/^\d/.test(cell) ? "a digit" : "");
      if (start3 === "") continue;
      const kind = kinds.get(start3);
      if (kind === void 0) kinds.set(start3, { rows: 1, such: cell });
      else kind.rows += 1;
    }
    const [main2, ...few] = [...kinds].sort((a, b) => b[1].rows - a[1].rows);
    const rows = few.reduce((sum, [, one]) => sum + one.rows, 0);
    if (step > 1 || main2 === void 0 || few.length === 0 || few.length > 2 || rows > size * 0.2) continue;
    const start2 = (name) => name === "a digit" ? name : `"${name}"`;
    points.push({ weight: 2, rows, text: `${column.name} starts with ${few.map(([name, one]) => `${start2(name)} in ${rowsOf(one.rows)}, such as "${one.such}"`).join(", and with ")}. All others start with ${start2(main2[0])}.` });
  }
  if (time === null || time.days.length === 0) return points;
  const { perDay } = time;
  const sorted = [...perDay.keys()].sort();
  const alike = new Set(sorted.flatMap((day, n) => n > 0 && perDay.get(day) === perDay.get(sorted[n - 1] ?? "") ? [day, sorted[n - 1] ?? ""] : []));
  const amounts = columns.filter((column) => column.kind === "number" && !column.isId && column.counts.size > 9).slice(0, 6);
  if (alike.size < 2 || amounts.length === 0) return points;
  const perColumn = amounts.map(({ numbers }) => {
    const held = /* @__PURE__ */ new Map();
    for (let r = 0; r < size; r++) {
      const day = time.days[r] ?? "";
      if (!alike.has(day)) continue;
      const list = held.get(day);
      if (list === void 0) held.set(day, [numbers[r] ?? NaN]);
      else list.push(numbers[r] ?? NaN);
    }
    return new Map([...held].map(([day, list]) => [day, list.length > 1 && list.every((one) => one === list[0]) ? "" : list.sort((a, b) => a - b).join()]));
  });
  const repeats = (day, n) => perColumn.map((held, c) => ({ name: amounts[c]?.name ?? "", now: held.get(day) })).filter((one, c) => n > 0 && one.now !== void 0 && one.now === perColumn[c]?.get(sorted[n - 1] ?? "") && Number(one.now) !== 0).map((one) => one.name);
  const same = sorted.map((day, n) => ({ day, names: repeats(day, n) })).filter((one) => one.names.length > 1 || one.names.length === 1 && amounts.length === 1 && (perDay.get(one.day) ?? 0) > 4).filter((one) => (perDay.get(one.day) ?? 0) > 2 || size === sorted.length && one.names.length === amounts.length);
  const names = amounts.map((one) => one.name).filter((name) => same.every((one) => one.names.includes(name)));
  if (same.length > 0 && same.length < sorted.length / 2 && names.length > 0) {
    const days = same.map((one) => one.day);
    const start2 = sorted[sorted.indexOf(days[0] ?? "") - 1] ?? "";
    const isOneBlock = sorted.indexOf(days[days.length - 1] ?? "") - sorted.indexOf(start2) === days.length;
    points.push({
      of: names,
      weight: 3,
      rows: days.reduce((sum, day) => sum + (perDay.get(day) ?? 0), 0),
      text: `${calledAll(days, sorted)}: ${some(names)} ${names.length === 1 ? "has" : "have"} exactly the same values as ${isOneBlock ? called(start2) : "the date before"}.`
    });
  }
  return points;
}
function unusual(typical, isByDay) {
  const usual = median(typical.map((one) => one.middle));
  const spread = median(typical.map((one) => Math.abs(one.middle - usual)));
  if (!(usual > 0)) return { usual, off: [] };
  const quarter = (one, part) => one.list[Math.floor((one.list.length - 1) * part)] ?? NaN;
  const [low, high] = [median(typical.map((one) => quarter(one, 0.25))), median(typical.map((one) => quarter(one, 0.75)))];
  const far = typical.map((one) => {
    const { middle } = one;
    if (middle >= usual * 5) return quarter(one, 0.25) > high;
    if (middle <= usual * 0.2) return quarter(one, 0.75) < low;
    return !isByDay && typical.length >= 6 && (usual >= 10 || usual % 1 !== 0) && spread <= usual * 0.08 && Math.abs(middle - usual) >= Math.max(usual * 0.25, spread * 5);
  });
  const change = (a, b) => Math.abs(Math.log(Math.max(a, 1e-9) / Math.max(b, 1e-9)));
  const isJump = (from, step) => {
    let at = from;
    while (far[at] === true) at += step;
    const [inside, outside] = [typical[at - step], typical[at]];
    return inside === void 0 || outside === void 0 ? null : change(inside.middle, outside.middle) >= change(inside.middle, usual) / 2;
  };
  const off = typical.filter((_, n) => far[n] === true && isJump(n, 1) !== false && isJump(n, -1) !== false);
  return { usual, off: off.length < typical.length / 2 ? off : [] };
}
function odd(name, numbers, time) {
  const at = new Map(time.of.map((period, r) => [period, numbers[r] ?? NaN]));
  const list = time.series.map((one) => ({ ...one, value: at.get(one.name) ?? NaN }));
  const steps = time.unit === "day" ? [-21, -14, -7, 7, 14, 21] : [-3, -2, -1, 1, 2, 3];
  const all = list.map((one, n) => {
    const around = median(steps.map((step) => list[n + step]?.value ?? NaN).filter((value) => !Number.isNaN(value)));
    return { ...one, around, change: Math.abs(Math.log(one.value / around)) };
  }).filter((one) => one.value > 0 && one.around > 0);
  const usual = median(all.map((one) => one.change));
  const off = all.filter((one) => one.change >= Math.max(Math.log(2.5), usual * 8));
  if (all.length < 6 || off.length > Math.max(3, all.length * 0.05)) return [];
  return off.map((one) => ({ of: [name], weight: 3, rows: 1, text: `${name} is ${show(one.value)} in ${called(one.name)}. ${time.unit === "day" ? `Other ${WEEKDAYS[new Date(one.name).getUTCDay()]} around it have` : `The ${time.unit}s around it have`} about ${show(one.around)}.` }));
}
function values(columns, time, size) {
  const points = [];
  const zero = [];
  const blank = [];
  const all = time?.series.map((one) => one.name) ?? [];
  for (const { name, kind, cells, numbers, counts, isUnique, isId, isUsed } of columns) {
    const of = [name];
    const [top, second] = [...counts].sort((a, b) => b[1] - a[1]);
    let often = null;
    if (top !== void 0 && !NO_DATE.test(top[0]) && counts.size >= 20 && !(kind === "number" && Number(top[0]) === 0) && top[1] >= Math.max(30, size * 3e-3) && top[1] >= (second?.[1] ?? 0) * 3) {
      often = {
        ...kind === "number" && !isId ? { of } : {},
        weight: 3,
        rows: top[1],
        text: `${name} is ${kind === "text" ? `"${top[0]}"` : top[0]} in ${rowsOf(top[1])}. The next most common value comes ${share === 1 ? "" : "about "}${roughly(second?.[1] ?? 0)} times.`
      };
      points.push(often);
    }
    const empty = cells.filter((cell) => cell === "").length;
    if (empty >= size * 0.01 && (empty > 2 || empty > size * 0.05) && empty < size * 0.6) {
      const found = /* @__PURE__ */ new Map();
      if (time !== null) cells.forEach((cell, r) => cell === "" && add(found, time.of[r] ?? ""));
      const mostly = (time?.series ?? []).filter((one2) => one2.rows > 0 && (found.get(one2.name) ?? 0) >= one2.rows * 0.6);
      const isLate = mostly.length > 0 && mostly.reduce((sum, one2) => sum + (found.get(one2.name) ?? 0), 0) >= empty * 0.8 && mostly.length < all.length / 2;
      if (isLate) points.push({ of, weight: 3, rows: empty, text: `${name} is empty in ${rowsOf(empty)}, nearly all of them in ${calledAll(mostly.map((one2) => one2.name), all)}.` });
      else if (isUsed) blank.push({ name, rows: empty });
    }
    if (kind === "text" && counts.size > 1 && counts.size <= 2e3) {
      const ways = /* @__PURE__ */ new Map();
      for (const value of counts.keys()) {
        const key = bare(value);
        const place = counts.size <= 300 ? SAME_PLACE.findIndex((names2) => names2.includes(key)) : -1;
        const way = place === -1 ? key : `place ${place}`;
        ways.set(way, [...ways.get(way) ?? [], value]);
      }
      const several = [...ways].filter(([way, names2]) => way !== "" && names2.length > 1).map(([, names2]) => names2);
      const names = several[0];
      if (names !== void 0) points.push({ of, weight: 3, rows: Math.min(...names.map((one2) => counts.get(one2) ?? 0)), text: `${name} is written in more than one way: ${names.map((one2) => `"${one2}" (${rowsOf(counts.get(one2) ?? 0)})`).join(", ")}${several.length > 1 ? ` and ${several.length - 1} more like this` : ""}.` });
      const flags = [...counts.keys()].map((value) => value.toLowerCase());
      if (flags.length <= 6 && [/^[tf]$/, /^[yn]$/, /^(true|false)$/, /^(yes|no)$/, /^[01]$/].filter((kinds) => flags.some((flag) => kinds.test(flag))).length > 1) {
        points.push({ of, weight: 3, rows: 0, text: `${name} mixes different ways to say yes and no: ${[...counts].map(([value, n]) => `"${value}" (${rowsOf(n)})`).join(", ")}.` });
      }
      if (counts.size <= 10 && /currency|(^|_)(curr|unit|uom)(_|$)/i.test(name)) points.push({ weight: 3, rows: second?.[1] ?? 0, text: `${name} holds more than one: ${[...counts].map(([value, n]) => `${value} (${rowsOf(n)})`).join(", ")}.` });
    }
    if (kind === "text" && !ID.test(name) && WHO.test(name) && !/product|item|job|role|title|depart|categor|course/i.test(name)) {
      const tests = [...isUnique ? new Set(cells.map(String)) : counts.keys()].filter((value) => value.length < 60 && TEST.test(value));
      const rows2 = isUnique ? tests.length : tests.reduce((sum, value) => sum + (counts.get(value) ?? 0), 0);
      if (rows2 >= Math.max(2, size * 5e-3) && rows2 <= size * 0.1 && tests.length <= 20) points.push({ weight: 2, rows: rows2, text: `${name} looks like a test in ${rowsOf(rows2)}, such as "${tests[0]}".` });
    }
    if (kind !== "number" || isUnique) continue;
    const strange = cells.filter((cell) => typeof cell === "string" && cell !== "" && Number.isNaN(toNumber(cell)) && !TOTAL.test(cell));
    const asText = cells.some((cell) => typeof cell === "number") ? cells.filter((cell) => typeof cell === "string" && cell !== "") : [];
    if (strange.length > 0) points.push({ of, weight: 2, rows: strange.length, text: `${name} holds something other than a number in ${rowsOf(strange.length)}, such as "${strange[0]}".` });
    else if (asText.length > 0) points.push({ of, weight: 3, rows: asText.length, text: `${name} is a number stored as text in ${rowsOf(asText.length)}, such as "${asText[0]}".` });
    const zeroes = counts.get("0") ?? 0;
    if (zeroes > 0 && counts.size <= 11 && /rating|score|csat|stars|grade/i.test(name) && !counts.has("10")) points.push({ of, weight: 3, rows: zeroes, text: `${name} is 0 in ${rowsOf(zeroes)}. The other values are ${[...counts.keys()].filter((value) => value !== "0").sort().join(", ")}.` });
    if (isId || counts.size < 20 && size > 200) continue;
    const sorted = numbers.filter((value) => !Number.isNaN(value)).sort();
    const [highest = 0, high = 0, middle = 0] = [sorted[sorted.length - 1], sorted[Math.floor(sorted.length * 0.95)], sorted[sorted.length >> 1]];
    const atTop = sorted.length - sorted.indexOf(highest);
    if (atTop >= 5 && middle > 0 && (highest >= Math.max(high, middle) * 5 || highest >= middle * 20)) points.push({ of, weight: 3, rows: atTop, text: `${name} is exactly ${show(highest)} in ${rowsOf(atTop)}, its highest value. Half of the values are below ${show(middle)}.` });
    const below = sorted.findIndex((value) => value >= 0);
    const cantBe = /minute|hour|second|duration|days|(^|_)age(_|$)|count|qty|quantity|price|seats|users/i.test(name);
    if (below >= Math.max(2, size * 2e-3) && (cantBe || below <= size * 0.02 && !OFTEN_BELOW.test(name))) points.push({ of, weight: cantBe ? 2 : 1, rows: below, text: `${name} is below 0 in ${rowsOf(below)}, down to ${show(sorted[0] ?? 0)}.` });
    const zeros2 = sorted.lastIndexOf(0) - sorted.indexOf(0) + 1;
    const lowest = sorted.find((value) => value > 0) ?? 0;
    if (sorted[Math.max(0, below)] === 0 && zeros2 >= sorted.length * 0.01 && middle > 0 && lowest >= middle * 0.2 && (middle >= 10 || lowest % 1 !== 0 || lowest > 1)) zero.push({ name, rows: zeros2, lowest });
    if (time === null || size > 3e5) continue;
    if (time.series.length > 5 && time.series.every((one2) => one2.rows < 2)) points.push(...odd(name, numbers, time));
    if (sorted.length > 0 && below > size * 0.02) continue;
    const perPeriod = /* @__PURE__ */ new Map();
    numbers.forEach((value, r) => {
      const period = time.of[r] ?? "";
      if (Number.isNaN(value) || period === "") return;
      const list = perPeriod.get(period);
      if (list === void 0) perPeriod.set(period, [value]);
      else list.push(value);
    });
    const typical = [...perPeriod].filter(([, list]) => list.length >= (size < 1e3 ? 5 : 20)).map(([period, list]) => ({ period, list, middle: median(list) }));
    const { usual, off } = unusual(typical, time.unit === "day");
    const rows = off.reduce((sum, one2) => sum + (perPeriod.get(one2.period)?.length ?? 0), 0);
    if (off.length > 0 && rows >= size * 5e-3) {
      const change = (off[0]?.middle ?? 0) / usual;
      const [what, weight] = change >= 2 || change <= 0.5 ? ["on another scale", 3] : [change > 1 ? "unusually high" : "unusually low", 2];
      points.push({ of, weight, rows, text: `${name} is ${what} in ${calledAll(off.map((one2) => one2.period).sort(), all)}: typically ${show(off[0]?.middle ?? 0)}, in other ${time.unit}s ${show(usual)}.` });
    }
    const stuck = typical.filter((one2) => one2.list.length >= 20).map((one2) => {
      let [best, most, run] = [0, 0, 0];
      one2.list.forEach((value, n) => {
        run = value === one2.list[n - 1] ? run + 1 : 1;
        if (run > most) [best, most] = [value, run];
      });
      return { ...one2, best, most };
    }).filter((one2) => one2.best !== 0 && one2.most >= one2.list.length * 0.4 && one2.most >= (counts.get(String(one2.best)) ?? one2.most) * 0.5);
    const one = stuck[0];
    if (one !== void 0 && stuck.length < typical.length / 2 && counts.size >= 50) {
      if (often !== null) points.splice(points.indexOf(often), 1);
      points.push({ of, weight: 3, rows: one.most, text: `${name} is exactly ${show(one.best)} in ${roughly(one.most)} of the ${rowsOf(one.list.length)} of ${called(one.period)}, and hardly ever in other ${time.unit}s.` });
    }
  }
  const [first, ...others] = blank.sort((a, b) => b.rows - a.rows);
  if (first !== void 0) {
    const more = others.length === 0 ? "" : ` There are also empty cells in ${some(others.map((one) => `${one.name} (${roughly(one.rows)})`), 5)}.`;
    points.push({ of: blank.map((one) => one.name), weight: 1, rows: first.rows, text: `${first.name} is empty in ${rowsOf(first.rows)}.${more}` });
  }
  for (const rows of new Set(zero.map((one) => one.rows))) {
    const same = zero.filter((one) => one.rows === rows);
    points.push({ of: same.map((one) => one.name), weight: (same[0]?.lowest ?? 0) >= 100 ? 2 : 1, rows, text: `${some(same.map((one) => one.name))} ${same.length === 1 ? "is" : "are"} 0 in ${rowsOf(rows)}. The lowest other value is ${show(same[0]?.lowest ?? 0)}.` });
  }
  return points;
}
function zeros(columns, size) {
  const groups = columns.filter((one) => one.kind === "text" && !one.isUnique && one.counts.size > 1 && one.counts.size <= Math.min(2e3, size / 3)).sort((a, b) => b.counts.size - a.counts.size);
  const amounts = columns.filter((one) => one.kind === "number" && !one.isId && one.counts.size >= 10).slice(0, 5);
  for (const group of size <= 1e5 ? groups.slice(0, 1) : []) for (const amount of amounts) {
    const held = /* @__PURE__ */ new Map();
    for (let r = 0; r < size; r++) {
      const [value = NaN, name] = [amount.numbers[r], String(group.cells[r])];
      if (!(value > 0) || name === "") continue;
      const list = held.get(name);
      if (list === void 0) held.set(name, [value]);
      else list.push(value);
    }
    const found = [];
    for (const [name, list] of held) {
      const usual = median([...list]);
      if (list.length < 4 || usual < 10 || list.filter((one2) => Math.abs(one2 / usual - 1) < 0.1).length < list.length * 0.6) continue;
      for (const value of list) if ([10, 100, 1e3, 0.1, 0.01, 1e-3].some((times) => Math.abs(value / usual / times - 1) < 1e-3)) found.push({ name, value, usual });
    }
    const [one] = found;
    if (one === void 0 || found.length > Math.max(3, size * 5e-3)) continue;
    const more = found.length > 1 ? ` ${found.length - 1} more like this.` : "";
    return [{ of: [amount.name], weight: 3, rows: found.length, text: `${amount.name} is ${show(one.value)} once for ${group.name} "${one.name}", which otherwise has ${show(one.usual)}.${more}` }];
  }
  return [];
}
function mix(columns, time) {
  if (time === null) return [];
  const points = [];
  for (const { name, kind, cells, counts } of columns) {
    if (kind !== "text" || counts.size < 2 || counts.size > 60) continue;
    const perPeriod = /* @__PURE__ */ new Map();
    for (let r = 0; r < cells.length; r++) {
      const period = time.of[r] ?? "";
      if (period === "") continue;
      let found = perPeriod.get(period);
      if (found === void 0) perPeriod.set(period, found = /* @__PURE__ */ new Map());
      add(found, String(cells[r]));
    }
    const enough = Math.max(20, median(time.series.map((one) => one.rows)) / 4);
    const periods = time.series.filter((one) => one.rows >= enough).map((one) => one.name);
    const best = { new: { gap: 0, value: "", from: "", before: 0, after: 0 }, more: { gap: 0, value: "", from: "", before: 0, after: 0 } };
    let peak = { gap: 0, value: "", periods: [], share: 0, usual: 0 };
    for (const value of counts.keys()) {
      const shares = periods.map((period) => {
        const found = perPeriod.get(period) ?? /* @__PURE__ */ new Map();
        return (found.get(value) ?? 0) / [...found.values()].reduce((sum, n) => sum + n, 0);
      });
      const lowest = [...shares];
      for (let n = shares.length - 2; n >= 0; n--) lowest[n] = Math.min(shares[n] ?? 0, lowest[n + 1] ?? 0);
      let highest = Math.max(shares[0] ?? 0, shares[1] ?? 0);
      const start2 = shares.findIndex((share3) => share3 > 0);
      for (let n = 2; n < shares.length - 1; n++) {
        const kindOf = highest === 0 ? "new" : "more";
        const [before, after] = [highest === 0 ? 0 : median(shares.slice(Math.max(start2, n - 6), n)), median(shares.slice(n))];
        if ((kindOf === "new" || n - start2 > 1) && (lowest[n] ?? 0) > highest && after - before >= (highest === 0 ? 0.12 : 0.2) && (shares[n] ?? 0) - before > best[kindOf].gap) best[kindOf] = { gap: (shares[n] ?? 0) - before, value, from: periods[n] ?? "", before, after };
        highest = Math.max(highest, shares[n] ?? 0);
      }
      const usual = median([...shares]);
      const spread = median(shares.map((one) => Math.abs(one - usual)));
      const high = shares.flatMap((share3, n) => share3 - usual >= Math.max(0.25, spread * 8) ? [n] : []);
      const share2 = Math.max(...high.map((n) => shares[n] ?? 0));
      if (shares.length > 5 && high.length > 0 && high.length <= Math.max(2, shares.length * 0.05) && share2 - usual > peak.gap) peak = { gap: share2 - usual, value, periods: high.map((n) => periods[n] ?? ""), share: share2, usual };
    }
    if (best.new.gap > 0) points.push({ of: [name], weight: 1, rows: 0, text: `${name} "${best.new.value}" only appears from ${called(best.new.from)} on, then with ${percent(best.new.after)} of the rows.` });
    if (best.more.gap > 0) points.push({ of: [name], weight: 2, rows: 0, text: `${name} "${best.more.value}" makes up ${percent(best.more.after)} of the rows from ${called(best.more.from)} on, before that ${percent(best.more.before)}.` });
    if (peak.gap > 0 && peak.periods.some((period) => period !== best.more.from && period !== best.new.from)) {
      points.push({ of: [name], weight: 2, rows: 0, text: `${name} "${peak.value}" makes up ${percent(peak.share)} of the rows in ${calledAll(peak.periods, time.series.map((one) => one.name))}, in other ${time.unit}s about ${percent(peak.usual)}.` });
    }
  }
  return points;
}
function pairs(columns, time, size) {
  if (time === null) return [];
  const every = columns.filter((column) => column.kind === "number" && !column.isId && column.counts.size !== 1);
  const amounts = (every.filter((column) => column.isUsed).length > 1 ? every.filter((column) => column.isUsed) : every).slice(0, 5);
  const kinds = columns.filter((column) => column.kind === "text" && column.counts.size > 1 && column.counts.size <= 20).slice(0, 3);
  const groups = kinds.length > 0 ? kinds : [null];
  const all = time.series.map((one) => one.name);
  const step = Math.max(1, Math.floor(size / 2e4));
  const found = [];
  const points = [];
  for (const [n, a] of amounts.entries()) for (const b of amounts.slice(n + 1)) {
    const same = /* @__PURE__ */ new Map();
    for (let r = 0; r < size; r += step) {
      const [x = NaN, y = NaN, period = ""] = [a.numbers[r], b.numbers[r], time.of[r]];
      if (Number.isNaN(x) || Number.isNaN(y) || period === "") continue;
      const [equal2, rows] = same.get(period) ?? [0, 0];
      same.set(period, [equal2 + (x === y ? 1 : 0), rows + 1]);
    }
    const shares = [...same].filter(([, [, rows]]) => rows >= 20).map(([period, [equal2, rows]]) => ({ period, part: equal2 / rows }));
    const usual = median(shares.map((one) => one.part));
    const equal = shares.filter((one) => one.part >= 0.9).map((one) => one.period).sort();
    if (usual <= 0.5 && equal.length > 0 && equal.length < shares.length / 2) {
      points.push({ of: [a.name, b.name], weight: 3, rows: 0, text: `${a.name} and ${b.name} are the same in nearly every row of ${calledAll(equal, all)}, in other ${time.unit}s in ${percent(usual)} of the rows.` });
    }
    for (const group of groups) {
      const rate = /* @__PURE__ */ new Map();
      for (let r = 0; r < size; r += step) {
        const [x = NaN, y = NaN, period = ""] = [a.numbers[r], b.numbers[r], time.of[r]];
        if (!(x > 0 && y > 0) || period === "") continue;
        const name = group === null ? "" : String(group.cells[r]);
        let periods = rate.get(name);
        if (periods === void 0) rate.set(name, periods = /* @__PURE__ */ new Map());
        let list = periods.get(period);
        if (list === void 0) periods.set(period, list = []);
        if (list.length < 200) list.push(Math.min(x, y) / Math.max(x, y));
      }
      for (const [name, periods] of rate) {
        const steady = [...periods].filter(([, list]) => list.length >= 15).map(([period, list]) => {
          const middle = median(list);
          return { period, middle, isSteady: list.filter((one) => Math.abs(one / middle - 1) < 0.1).length >= list.length * 0.6 };
        }).filter((one) => one.isSteady).sort((x, y) => x.period < y.period ? -1 : 1);
        const start2 = steady[0]?.middle ?? NaN;
        const other = steady.filter((one) => one.middle >= start2 * 1.5 || one.middle <= start2 / 1.5);
        if (other.length === 0 || steady.length < 3) continue;
        const later = other[0]?.middle ?? 0;
        found.push({
          of: [a.name, b.name],
          weight: 3,
          rows: 0,
          change: Math.max(later / start2, start2 / later),
          text: `${group === null ? "" : `For ${group.name} "${name}", `}${a.name} and ${b.name} are in another proportion in ${calledAll(other.map((one) => one.period), all)}: ${percent(later)}, before that ${percent(start2)}.`
        });
      }
    }
  }
  return [...points, ...found.sort((a, b) => b.change - a.change).slice(0, 1).map(({ change: _, ...point }) => point)];
}
function totalRows(table) {
  const kinds = table.columns.map((name, c) => study(name, (table.cells[c] ?? []).slice(0, 2e3), false, false).kind);
  const words = kinds.flatMap((kind, c) => kind === "number" ? [] : [c]);
  const cell = (c, r) => table.cells[c]?.[r] ?? "";
  return Array.from({ length: table.size }, (_, r) => table.columns.some((_2, c) => isTotal(cell(c, r)) && (kinds[c] !== "text" || words.length === 1 || words.some((other) => cell(other, r) === ""))));
}
var isTotal = (one) => typeof one === "string" && one !== "" && one.charCodeAt(0) > 57 && one.length < 40 && TOTAL.test(one);
function together(tables, isUsed) {
  const points = /* @__PURE__ */ new Map();
  const isTime = (name, cells) => ["date", "year"].includes(study(name, cells.slice(0, 2e3), false, false).kind);
  const out = tables.map((table) => {
    share = (table.total ?? table.size) / Math.max(1, table.size);
    let result = table;
    for (const other of tables) {
      if (other === table || other.total !== void 0) continue;
      for (const [c, name] of table.columns.entries()) {
        const at = other.columns.findIndex((one) => one.toLowerCase() === name.toLowerCase());
        if (at === -1 || !ID.test(name)) continue;
        const row = new Map((other.cells[at] ?? []).map((cell, r) => [String(cell), r]));
        if (row.size < other.size || other.size < 2) continue;
        const keys = table.cells[c] ?? [];
        const lost = keys.filter((cell) => cell !== "" && !row.has(String(cell))).length;
        if (lost > 0 && lost < table.size * 0.5) points.set(table.sheet, [...points.get(table.sheet) ?? [], { weight: 3, rows: lost, text: `${rowsOf(lost)} have a ${name} that isn't in ${other.sheet}.` }]);
        if (result.columns.some((one, n) => isTime(one, result.cells[n] ?? []))) continue;
        const times = other.columns.flatMap((one, n) => isTime(one, other.cells[n] ?? []) ? [n] : []);
        const time = times.find((n) => isUsed(other.columns[n] ?? "")) ?? times[0];
        if (time !== void 0) result = { ...result, columns: [...result.columns, other.columns[time] ?? ""], cells: [...result.cells, keys.map((cell) => other.cells[time]?.[row.get(String(cell)) ?? -1] ?? "")] };
      }
    }
    return result;
  });
  return { tables: out, points };
}
function look(given, today2, sql = "") {
  const used = new Set(sql.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
  const isUsed = (name) => sql === "" || used.has(name.toLowerCase());
  const { tables, points: lost } = together(given, isUsed);
  const looks = tables.map((table, n) => {
    const own = given[n]?.columns.length ?? 0;
    share = (table.total ?? table.size) / Math.max(1, table.size);
    const points = [...lost.get(table.sheet) ?? []];
    if (table.lost !== void 0) points.push({ weight: 3, rows: table.lost.rows, text: `${exactly(table.lost.rows)} of ${table.lost.from} ${table.lost.rows === 1 ? "is" : "are"} missing here, because a join finds no partner for ${table.lost.rows === 1 ? "it" : "them"}.` });
    const isSum = totalRows(table);
    const sums = isSum.filter(Boolean).length;
    const hasSums = sums > 0 && sums < table.size * 0.2;
    if (hasSums) {
      const label = table.cells.map((cells) => cells[isSum.indexOf(true)] ?? "").find(isTotal);
      points.push({ weight: 3, rows: sums, text: `Between the data, ${rowsOf(sums)} ${sums === 1 ? "is a total" : "are totals"} of others, labelled for example "${label}".` });
    }
    const size = hasSums ? table.size - sums : table.size;
    const rank = (c) => c >= own ? 2 : isUsed(table.columns[c] ?? "") ? 1 : 0;
    const order = table.columns.map((_, c) => c).sort((a, b) => rank(b) - rank(a) || a - b).slice(0, 14).sort((a, b) => a - b);
    const columns = order.map((c) => {
      const cells = table.cells[c] ?? [];
      return study(table.columns[c] ?? "", hasSums ? cells.filter((_, r) => !isSum[r]) : cells, isUsed(table.columns[c] ?? "") || c >= own, c === 0, c >= own);
    });
    const time = timeOf(columns, points, today2);
    if (time !== null) points.push(...overTime(time, size));
    points.push(...copies(columns, time, size), ...pairs(columns, time, size), ...values(columns, time, size), ...zeros(columns, size), ...mix(columns, time));
    if (table.hiddenRows > 0) points.push({ weight: 2, rows: table.hiddenRows, text: `${rowsOf(table.hiddenRows)} are hidden in the sheet.` });
    if (table.isHidden) points.push({ weight: 2, rows: table.size, text: "This sheet is hidden." });
    const total = table.total ?? table.size;
    if (/^(\d0{3,}|65535|65536|1048575)$/.test(String(total))) points.push({ weight: 2, rows: 0, text: `It has exactly ${show(total)} rows, which could be the limit of an export.` });
    const [first, last] = [time?.series[0]?.name, time?.series[time.series.length - 1]?.name];
    const days = [...time?.perDay.keys() ?? []].sort();
    const range = days.length > 0 ? ` from ${called(days[0] ?? "")} to ${called(days[days.length - 1] ?? "")}` : first === void 0 ? "" : ` from ${first} to ${last}`;
    const about = table.total === void 0 ? exactly(table.size) : `a sample of ${show(table.size)} of ${exactly(table.total)}`;
    const relevant = points.filter((point) => point.of === void 0 || point.of.some(isUsed)).sort((a, b) => b.weight - a.weight);
    return { sheet: table.sheet, about: `${about}${range}`, points: relevant.slice(0, 8).map((point) => share === 1 ? point : { ...point, rows: 0 }) };
  });
  share = 1;
  const best = new Set(looks.flatMap((one) => one.points).sort((a, b) => b.weight - a.weight).slice(0, 12));
  return looks.map((one) => ({ ...one, points: one.points.filter((point) => best.has(point)) }));
}

// hooks/project.ts
var SKIP = /^(\..*|node_modules|venv|env|target|logs|dbt_packages|dbt_modules)$/;
async function findProject($, cwd) {
  const parts = cwd.split(/[\\/]/);
  const above = parts.map((_, n) => parts.slice(0, parts.length - n).join("/")).filter(Boolean);
  const here = await firstWith($, above.slice(0, 6));
  if (here !== null) return here;
  const children = await foldersIn($, cwd);
  const child = await firstWith($, children);
  if (child !== null) return child;
  const grandchildren = (await Promise.all(children.slice(0, 20).map((one) => foldersIn($, one)))).flat();
  return firstWith($, grandchildren.slice(0, 100));
}
async function firstWith($, folders) {
  const has = await Promise.all(folders.map((one) => $.fs.exists(`${one}/dbt_project.yml`).catch(() => false)));
  const root = folders[has.indexOf(true)];
  return root === void 0 ? null : { root, folders: modelFolders(await $.fs.read(`${root}/dbt_project.yml`)) };
}
async function foldersIn($, folder) {
  const entries = await $.fs.list(folder).catch(() => []);
  return entries.filter((one) => one.kind === "dir" && !SKIP.test(one.name)).slice(0, 40).map((one) => `${folder}/${one.name}`);
}
function modelFolders(yml) {
  const inline = /^model-paths:\s*\[([^\]]*)\]/m.exec(yml)?.[1]?.split(",");
  const listed = /^model-paths:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m.exec(yml)?.[1]?.split(/\r?\n/);
  const folders = (inline ?? listed ?? []).map((one) => one.replace(/["']|^\s*-/g, "").trim()).filter(Boolean);
  return folders.length > 0 ? folders : ["models"];
}
async function listModels($, project) {
  const models = /* @__PURE__ */ new Map();
  const walk = async (folder, levels) => {
    const entries = await $.fs.list(folder).catch(() => []);
    await Promise.all(
      entries.map(async (one) => {
        const path = `${folder}/${one.name}`;
        if (one.kind === "dir" && levels > 0) await walk(path, levels - 1);
        else if (one.kind === "file" && /\.sql$/i.test(one.name)) models.set(one.name.slice(0, -4), path);
      })
    );
  };
  await Promise.all(project.folders.map((folder) => walk(`${project.root}/${folder}`, 8)));
  return models;
}
function parents(sql) {
  const code = sql.replace(/--.*$|\/\*[\s\S]*?\*\/|\{#[\s\S]*?#\}/gm, "");
  const calls = [...code.matchAll(/\b(ref|source)\(\s*((?:['"][^'"]+['"]\s*,\s*)?['"]([^'"]+)['"])[^)]*\)/g)];
  return [...new Map(calls.map(([, kind = "", names = "", name = ""]) => [name, { name, code: `${kind}(${names.replace(/"/g, "'")})` }])).values()];
}
function joinedFrom(sql) {
  const code = sql.replace(/--.*$|\/\*[\s\S]*?\*\/|\{#[\s\S]*?#\}/gm, "");
  const isPlain = /\bjoin\b/i.test(code.replace(/\b(left|full|cross)\s+(outer\s+)?join\b/gi, "")) && !/\b(where|group\s+by|distinct|qualify|having|limit|union|except|intersect)\b/i.test(code);
  return isPlain ? parents(code)[0] ?? null : null;
}

// hooks/dbt.ts
var dbt = null;
var QUIETLY = ["--quiet", "--no-use-colors", "--no-write-json", "--log-level-file", "none"];
async function findDbt($, project, command) {
  const places = [".venv", "venv", "../.venv"].flatMap((venv) => [
    [`${project.root}/${venv}/Scripts/dbt.exe`],
    [`${project.root}/${venv}/bin/dbt`]
  ]);
  const tries = [command.split(/\s+/).filter(Boolean), ["dbt"], ...places, ["uv", "run", "--no-sync", "dbt"]];
  for (const argv of tries.filter((one) => one.length > 0)) {
    const ran = await $.process.run([...argv, "--version"], { cwd: project.root, timeoutMs: 6e4 }).catch(() => null);
    if (ran?.exitCode === 0) return argv;
  }
  return null;
}
var MOST = 4e4;
var HUGE = 2e7;
var PATIENCE = 12e4;
function asLines(tables, words) {
  const relation = (name) => `adapter.get_relation(database=${name}.database, schema=${name}.schema, identifier=${name}.identifier)`;
  const size = (name) => `run_query('select count(*) from ' ~ ${name}).columns[0].values()[0] | int`;
  return `{%- set tables = [${tables.map(({ code, from }) => `[${code}, ${from ?? "none"}]`).join(", ")}] -%}
{%- set words = ['${words.join("', '")}'] -%}
{%- if execute -%}{%- set parts = [] -%}
{%- for table, from in tables -%}{%- set found = ${relation("table")} -%}
{%- if found -%}{%- set names = [] -%}{%- set cells = [] -%}
{%- for column in adapter.get_columns_in_relation(found) -%}
{%- set name, type = column.name | lower, column.dtype | lower -%}
{%- if names | length < 24 and not modules.re.search('json|struct|array|map|variant|object|blob|bytes|binary|geo', type)
  and (names | length == 0 or name in words or modules.re.search('date|time', type) or modules.re.search('(^|_)id$|name$|currency|status|type$', name)) -%}
{%- do names.append(column.name) -%}
{%- set cell = "coalesce(substring(cast(" ~ adapter.quote(column.name) ~ " as " ~ dbt.type_string() ~ "), 1, 60), '')" -%}
{%- do cells.append("replace(" ~ cell ~ ", '	', ' ')" if modules.re.search('char|text|string', type) else cell) -%}
{%- endif -%}{%- endfor -%}
{%- set size = ${size("found")} -%}{%- if size <= ${HUGE} -%}
{%- set line = ["'" ~ loop.index ~ "	r'"] -%}
{%- for cell in cells -%}{%- do line.append("'	'") -%}{%- do line.append(cell) -%}{%- endfor -%}
{%- set source = ${relation("from")} if from else none -%}
{%- set before = ${size("source")} if source else 0 -%}
{%- set part -%}select '{{ loop.index }}	h	{{ size }}	{{ before }}	{{ names | join('	') }}' as r union all
select {{ dbt.concat(line) }} as r from {{ found }}
{%- if size > ${MOST} %} where substring({{ dbt.hash(dbt.concat(cells[1:] or cells)) }}, 1, 4) < '{{ '%04x' | format(65536 * ${MOST} // size) }}'{% endif -%}
{%- endset -%}{%- do parts.append(part) -%}{%- endif -%}{%- endif -%}{%- endfor -%}
{{ parts | join(' union all ') or "select '' as r" }}{%- else -%}select '' as r{%- endif -%}`;
}
async function fetchTables($, project, command, wanted, sql) {
  dbt ??= wanted.length === 0 ? null : await findDbt($, project, command);
  if (dbt === null || wanted.length === 0) return null;
  const words = [...new Set(sql.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [])].slice(0, 300);
  const query = asLines(wanted.map(({ code, from }) => ({ code, from: from?.code ?? null })), words);
  const out = [];
  try {
    const argv = [...dbt, ...QUIETLY, "show", "--inline", query, "--output", "json", "--limit", "1000000"];
    const pieces = $.process.spawn({ argv, cwd: project.root, env: { PYTHONUTF8: "1" } });
    const isLate = $.clock.sleep(PATIENCE).then(() => null);
    for (; ; ) {
      const piece = await Promise.race([pieces.next(), isLate]);
      if (piece === null) {
        void pieces.return(void 0);
        return null;
      }
      if (piece.done === true) break;
      if (piece.value.stream === "stdout") out.push(piece.value.text);
    }
    const { show: show2 } = JSON.parse(out.join(""));
    const tables = /* @__PURE__ */ new Map();
    for (const row of show2) {
      const [number = "", kind, ...cells] = String(Object.values(row)[0] ?? "").split("	");
      if (kind !== "h") continue;
      const { name = "", from = null } = wanted[Number(number) - 1] ?? {};
      const [size = 0, before = 0] = [Number(cells[0]), Number(cells[1])];
      const columns = cells.slice(2);
      tables.set(number, {
        sheet: name,
        columns,
        cells: columns.map(() => []),
        size: 0,
        total: size,
        hiddenRows: 0,
        isHidden: false,
        ...from !== null && before > size ? { lost: { rows: before - size, from: from.name } } : {}
      });
    }
    for (const row of show2) {
      const [number = "", kind, ...cells] = String(Object.values(row)[0] ?? "").split("	");
      const table = tables.get(number);
      if (kind !== "r" || table === void 0) continue;
      table.cells.forEach((column, c) => column.push(cells[c] ?? ""));
      table.size += 1;
    }
    const all = [...tables.values()].map(({ total, ...table }) => total !== void 0 && total > MOST ? { ...table, total } : table);
    return all.length === 0 ? null : all;
  } catch {
    return null;
  }
}
async function lookBehind($, project, command, models, name, today2) {
  const read = async (one) => $.fs.read(models.get(one) ?? "").catch(() => "");
  const sql = await read(name);
  const wanted = await Promise.all(parents(sql).slice(0, 5).map(async (one) => ({ ...one, from: joinedFrom(await read(one.name)) })));
  const tables = await fetchTables($, project, command, wanted, sql);
  return tables === null ? null : look(tables, today2, sql);
}

// hooks/table.ts
var PIECE = 4 * 1024 * 1024;
var LIMIT = 24 * 1024 * 1024;
function toTable(rows, sheet = "", hiddenRows = 0, isHidden = false) {
  const top = rows.findIndex((row) => row.filter((cell) => cell !== "").length > 1);
  const names = rows[top];
  if (names === void 0 || rows.length - top < 3) return null;
  const filled = rows.slice(top + 1).filter((row) => row.length > 1 || row.length === 1 && row[0] !== "");
  const cells = names.map((_, c) => filled.map((row) => row[c] ?? ""));
  const size = filled.length;
  return { sheet, columns: names.map((name, n) => String(name).trim() || `column ${n + 1}`), cells, size, hiddenRows, isHidden };
}
function fromCsv(text) {
  const body = text.replace(/^\uFEFF/, "");
  const first = body.slice(0, body.search(/\r?\n|$/));
  const separator = [",", ";", "	", "|"].reduce((best, one) => first.split(one).length > first.split(best).length ? one : best, ",");
  const rows = [];
  let open = null;
  for (const part of body.split("\n")) {
    const end = part.endsWith("\r") ? part.slice(0, -1) : part;
    const line = open === null ? end : `${open}
${end}`;
    if (!line.includes('"')) {
      rows.push(line.split(separator));
      open = null;
    } else if ((line.split('"').length - 1) % 2 === 1) {
      open = line;
    } else {
      rows.push(quoted(line, separator));
      open = null;
    }
  }
  const table = toTable(rows);
  return table === null ? [] : [table];
}
function quoted(line, separator) {
  const out = [];
  let at = 0;
  while (at <= line.length) {
    if (line[at] === '"') {
      let end = at + 1;
      while (end < line.length && !(line[end] === '"' && line[end + 1] !== '"')) end += line[end] === '"' ? 2 : 1;
      out.push(line.slice(at + 1, end).replace(/""/g, '"'));
      at = line.indexOf(separator, end);
    } else {
      const end = line.indexOf(separator, at);
      out.push(line.slice(at, end === -1 ? void 0 : end));
      at = end;
    }
    if (at === -1) break;
    at += 1;
  }
  return out;
}
function fromExcel(bytes) {
  const files = unzip(bytes);
  const text = (name) => {
    const read = files.get(name);
    return read === void 0 ? "" : new TextDecoder().decode(read());
  };
  const plain = (xml) => xml.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const strings = [...text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
    (match) => [...(match[1] ?? "").matchAll(/<t(?: [^>]*)?>([\s\S]*?)<\/t>/g)].map((part) => plain(part[1] ?? "")).join("")
  );
  const styles = text("xl/styles.xml");
  const custom = new Map([...styles.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((match) => [Number(match[1]), match[2] ?? ""]));
  const isDate = [...(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? "").matchAll(/<xf [^>]*numFmtId="(\d+)"/g)].map((match) => {
    const id = Number(match[1]);
    return id >= 14 && id <= 22 || /[ymd]/i.test((custom.get(id) ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, ""));
  });
  const links = new Map([...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship [^>]*>/g)].map((match) => [
    /Id="([^"]+)"/.exec(match[0])?.[1] ?? "",
    (/Target="([^"]+)"/.exec(match[0])?.[1] ?? "").replace(/^\/?(xl\/)?/, "xl/")
  ]));
  const tables = [];
  for (const [tag] of text("xl/workbook.xml").matchAll(/<sheet [^>]*>/g)) {
    const xml = text(links.get(/r:id="([^"]+)"/.exec(tag)?.[1] ?? "") ?? "");
    const rows = [];
    let hidden = 0;
    for (const [, head = "", inner = ""] of xml.matchAll(/<row([^>]*)>([\s\S]*?)<\/row>/g)) {
      if (/hidden="(1|true)"/.test(head)) hidden += 1;
      const row = [];
      for (const [, attributes = "", content = ""] of inner.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const letters = /r="([A-Z]+)/.exec(attributes)?.[1] ?? "";
        const at = letters === "" ? row.length : [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
        while (row.length < at) row.push("");
        const kind = /t="(\w+)"/.exec(attributes)?.[1];
        const value = /<v>([\s\S]*?)<\/v>/.exec(content)?.[1];
        if (kind === "s") row[at] = strings[Number(value)] ?? "";
        else if (kind === "inlineStr") row[at] = plain(content);
        else if (value === void 0) row[at] = "";
        else if (kind === "str" || kind === "e" || kind === "d") row[at] = plain(value).replace("T", " ");
        else row[at] = isDate[Number(/s="(\d+)"/.exec(attributes)?.[1])] === true ? asDate(Number(value)) : Number(value);
      }
      rows.push(row);
    }
    const table = toTable(rows, plain(/name="([^"]*)"/.exec(tag)?.[1] ?? ""), hidden, /state="(hidden|veryHidden)"/.test(tag));
    if (table !== null) tables.push(table);
  }
  return tables;
}
function asDate(days) {
  const text = new Date(Math.round((days - 25569) * 86400) * 1e3).toISOString();
  return days % 1 === 0 ? text.slice(0, 10) : text.slice(0, 16).replace("T", " ");
}
function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 101010256) end -= 1;
  const files = /* @__PURE__ */ new Map();
  if (end < 0) return files;
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0 && view.getUint32(at, true) === 33639248; left--) {
    const [isPacked, packed, unpacked] = [view.getUint16(at + 10, true) !== 0, view.getUint32(at + 20, true), view.getUint32(at + 24, true)];
    const [nameSize, extra, comment, local] = [28, 30, 32].map((n) => view.getUint16(at + n, true)).concat(view.getUint32(at + 42, true));
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameSize));
    files.set(name, () => {
      const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(from, from + packed);
      if (unpacked > 2e8) throw new Error("This file is too large.");
      return isPacked ? inflate(data, unpacked) : data;
    });
    at += 46 + nameSize + extra + comment;
  }
  return files;
}
function codes(lengths) {
  const count = new Array(16).fill(0);
  for (const length of lengths) if (length > 0) count[length] = (count[length] ?? 0) + 1;
  const next = new Array(16).fill(0);
  for (let bits = 1, code = 0; bits < 16; bits++) next[bits] = code = code + (bits > 1 ? count[bits - 1] ?? 0 : 0) << 1;
  const table = new Uint16Array(1 << 15);
  lengths.forEach((length, symbol) => {
    if (length === 0) return;
    let code = next[length] ?? 0;
    next[length] = code + 1;
    let turned = 0;
    for (let n = 0; n < length; n++, code >>= 1) turned = turned << 1 | code & 1;
    for (let n = turned; n < 1 << 15; n += 1 << length) table[n] = symbol << 4 | length;
  });
  return table;
}
var LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
var LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
var BACK_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
var ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
function inflate(data, size) {
  const out = new Uint8Array(size);
  let [at, held, bits, end] = [0, 0, 0, 0];
  const fill = () => {
    while (bits <= 16) {
      held |= (data[at++] ?? 0) << bits;
      bits += 8;
    }
  };
  const take = (count) => {
    if (count === 0) return 0;
    fill();
    const value = held & (1 << count) - 1;
    held >>>= count;
    bits -= count;
    return value;
  };
  const symbol = (table) => {
    fill();
    const entry = table[held & 32767] ?? 0;
    held >>>= entry & 15;
    bits -= entry & 15;
    return entry >> 4;
  };
  for (let isLast = false; !isLast; ) {
    if (at > data.length + 4 || end > size) throw new Error("This file is damaged.");
    isLast = take(1) === 1;
    const kind = take(2);
    if (kind === 0) {
      at -= bits >> 3;
      held = bits = 0;
      const length = (data[at] ?? 0) | (data[at + 1] ?? 0) << 8;
      out.set(data.subarray(at + 4, at + 4 + Math.min(length, size - end)), end);
      at += 4 + length;
      end += length;
      continue;
    }
    let [literals, backs] = [codes([]), codes([])];
    if (kind === 1) {
      literals = codes(Array.from({ length: 288 }, (_, n) => n < 144 ? 8 : n < 256 ? 9 : n < 280 ? 7 : 8));
      backs = codes(new Array(30).fill(5));
    } else {
      const [many, backMany, order] = [take(5) + 257, take(5) + 1, take(4) + 4];
      const first = new Array(19).fill(0);
      for (let n = 0; n < order; n++) first[ORDER[n] ?? 0] = take(3);
      const short = codes(first);
      const lengths = [];
      while (lengths.length < many + backMany) {
        const code = symbol(short);
        if (code < 16) lengths.push(code);
        else {
          const value = code === 16 ? lengths[lengths.length - 1] ?? 0 : 0;
          for (let n = code === 16 ? take(2) + 3 : code === 17 ? take(3) + 3 : take(7) + 11; n > 0; n--) lengths.push(value);
        }
      }
      literals = codes(lengths.slice(0, many));
      backs = codes(lengths.slice(many));
    }
    for (let code = symbol(literals); code !== 256; code = symbol(literals)) {
      if (code < 256) out[end++] = code;
      else {
        const length = (LENGTH_BASE[code - 257] ?? 0) + take(LENGTH_EXTRA[code - 257] ?? 0);
        const back = symbol(backs);
        const from = end - ((BACK_BASE[back] ?? 1) + take(back < 4 ? 0 : (back >> 1) - 1));
        for (let n = 0; n < length; n++) out[end++] = out[from + n] ?? 0;
      }
      if (end > size) throw new Error("This file is damaged.");
    }
  }
  return out;
}

// cli/main.ts
var HELP = `odd-rows looks through data without any AI and lists what stands out.

  odd-rows sales.csv                  a CSV, TSV or Excel file, or several
  odd-rows models/rpt_sales.sql       the tables behind a dbt model, through your dbt
  odd-rows --json sales.csv           the same for your own code
  odd-rows mcp                        an MCP server for apps that can't run commands

  --dbt "uv run dbt"                  how to start dbt, if it isn't found`;
var LARGEST = 1e8;
var WHAT_NOW = `Unusual doesn't have to mean wrong. So look at the rows behind each point before you use numbers from this data:
- real, only if the rows themselves show the cause, such as a new store
- wrong, if the rows are certainly wrong
- unclear, otherwise. A likely story, such as a busy month, is still unclear.

Open your answer with the points that are wrong or unclear and change its numbers: what stands out, which numbers it changes, and whether these are corrected. Leave out the other points. Only leave out rows that are certainly wrong.`;
var today = () => (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
var engine = {
  fs: {
    read: (path) => fs.readFile(path, "utf8"),
    exists: (path) => fs.access(path).then(() => true, () => false),
    list: async (path) => (await fs.readdir(path, { withFileTypes: true })).map((one) => ({ name: one.name, kind: one.isDirectory() ? "dir" : "file" }))
  },
  clock: { sleep: (ms) => new Promise((done) => void setTimeout(done, ms).unref()) },
  process: {
    async run(argv, options = {}) {
      const out = { stdout: "", stderr: "", exitCode: 0 };
      for await (const { stream, text } of start(argv, options.cwd, {}, (code) => out.exitCode = code)) out[stream] += text;
      return out;
    },
    spawn: ({ argv, cwd, env }) => start(argv, cwd, env ?? {}, () => {
    })
  }
};
async function* start(argv, cwd, env, ended) {
  const child = spawn(argv[0] ?? "", argv.slice(1), { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const pieces = [];
  let [wake, isOver, problem] = [() => {
  }, false, null];
  for (const stream of ["stdout", "stderr"]) {
    child[stream].setEncoding("utf8").on("data", (text) => {
      pieces.push({ stream, text });
      wake();
    });
  }
  child.on("error", (error) => {
    ;
    [problem, isOver] = [error, true];
    wake();
  });
  child.on("close", (code) => {
    ended(code ?? 1);
    isOver = true;
    wake();
  });
  try {
    for (; ; ) {
      const piece = pieces.shift();
      if (piece !== void 0) yield piece;
      else if (problem !== null) throw problem;
      else if (isOver) return;
      else await new Promise((done) => wake = done);
    }
  } finally {
    if (!isOver) child.kill();
  }
}
async function lookThrough(file, dbt2) {
  const path = resolve(file);
  const { size } = await fs.stat(path).catch(() => {
    throw new Error(`${file} doesn't exist.`);
  });
  if (/\.sql$/i.test(path)) {
    const $ = engine;
    const project = await findProject($, dirname(path).replace(/\\/g, "/"));
    if (project === null) throw new Error(`${file} isn't in a dbt project.`);
    const name = path.replace(/^.*[\\/]|\.sql$/gi, "");
    const looks = await lookBehind($, project, dbt2, await listModels($, project), name, today());
    if (looks === null) throw new Error(`dbt couldn't hand over the tables behind ${name}. They have to be built, and dbt has to work in this folder.`);
    return { file, looks };
  }
  if (!/\.(csv|tsv|xlsx|xlsm)$/i.test(path)) throw new Error(`${file} is no CSV, TSV or Excel file and no dbt model.`);
  if (size > LARGEST) throw new Error(`${file} is larger than ${LARGEST / 1e6} MB, too large for this.`);
  const bytes = await fs.readFile(path);
  const tables = /\.xls[xm]$/i.test(path) ? fromExcel(new Uint8Array(bytes)) : fromCsv(bytes.toString("utf8"));
  return { file, looks: look(tables, today()) };
}
function inWords(all) {
  let number = 0;
  const parts = all.flatMap(
    ({ file, looks }) => looks.map(({ sheet, about, points }) => {
      const name = /\.sql$/i.test(file) ? sheet : looks.length > 1 ? `${file}, sheet ${sheet}` : file;
      if (points.length === 0) return `${name}, ${about}: nothing stands out.`;
      return `${name}, ${about}. This stands out:
${points.map((point) => `${number += 1}. ${point.text}`).join("\n")}`;
    })
  );
  return `${parts.join("\n\n")}

${number > 0 ? WHAT_NOW : "That doesn't prove that the data is right, only that nothing looks unusual."}`;
}
var TOOL = {
  name: "look_through_data",
  description: "Goes through a CSV or Excel file, or the tables behind a dbt model, and lists what stands out: rows that are there twice, missing days or months, sudden jumps, amounts on another scale, stand-in dates and prices, two spellings of one thing. Call it before using numbers from such a file, and check every point it lists.",
  inputSchema: {
    type: "object",
    required: ["path"],
    properties: { path: { type: "string", description: "The full path of the .csv, .tsv, .xlsx or .xlsm file, or of the dbt model (.sql)" } }
  }
};
async function serve(dbt2) {
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}
`);
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim() === "") continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "This is not JSON." } });
      continue;
    }
    const { id, method, params } = message;
    if (id === void 0) continue;
    const reply = (result) => send({ jsonrpc: "2.0", id, result });
    if (method === "initialize") {
      reply({
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "odd-rows", version },
        instructions: `Before you use numbers from a CSV or Excel file, or build a dbt model, call ${TOOL.name} and check every point it lists.`
      });
    } else if (method === "ping") reply({});
    else if (method === "tools/list") reply({ tools: [TOOL] });
    else if (method === "tools/call" && params?.name === TOOL.name) {
      try {
        reply({ content: [{ type: "text", text: inWords([await lookThrough(String(params.arguments?.path ?? ""), dbt2)]) }] });
      } catch (problem) {
        reply({ content: [{ type: "text", text: problem.message }], isError: true });
      }
    } else send({ jsonrpc: "2.0", id, error: { code: -32601, message: `${method} isn't known here.` } });
  }
}
async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--dbt");
  const dbt2 = at === -1 ? "" : args.splice(at, 2)[1] ?? "";
  const isJson = args.includes("--json");
  const files = args.filter((one) => one !== "--json");
  if (files[0] === "mcp") return serve(dbt2);
  if (files.includes("--version")) return console.log(version);
  if (files.length === 0 || files.some((one) => one.startsWith("-"))) return console.log(HELP);
  const all = [];
  for (const file of files) {
    try {
      all.push(await lookThrough(file, dbt2));
    } catch (problem) {
      console.error(problem.message);
      process.exitCode = 2;
    }
  }
  if (all.length > 0) console.log(isJson ? JSON.stringify(all.map(({ file, looks }) => ({ file, tables: looks })), null, 2) : inWords(all));
}
await main();
