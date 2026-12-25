/** The link to the system that runs this module: its stop file and its clock. */

import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * Throws when the host's stop file exists, so that the caller sends nothing. The file counts
 * as absent only when its folder can be read. Anything else is unclear, and unclear means stop.
 */
export function refuseIfStopped(config = {}) {
  const file = config.stopFile ?? process.env.SOVEREIGN_STOP_FILE;
  if (!file) return;
  if (!path.isAbsolute(file)) {
    throw new Error("Stopped: SOVEREIGN_STOP_FILE must be a full path, so the stop file can't be checked. Nothing was sent.");
  }
  try {
    readdirSync(path.dirname(file));
    if (!lstatSync(file, { throwIfNoEntry: false })) return;
  } catch (err) {
    throw new Error(`Stopped: the stop file can't be checked (${err.code}). Nothing was sent.`);
  }
  throw new Error("Stopped by the owner: the stop file exists. Nothing was sent. Do not try again until it is gone.");
}

const SYDNEY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Australia/Sydney",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
  hourCycle: "h23",
  timeZoneName: "longOffset",
});

/** ISO 8601 in Sydney time with its offset, such as 2026-12-25T13:45:31.007+11:00. */
export function sydneyTime(date = new Date()) {
  const part = Object.fromEntries(SYDNEY.formatToParts(date).map(({ type, value }) => [type, value]));
  const offset = part.timeZoneName.replace("GMT", "");
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}.${part.fractionalSecond}${offset}`;
}
