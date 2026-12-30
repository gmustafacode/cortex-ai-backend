/**
 * DST-safe IANA timezone utilities shared across scheduling, API validation, and workers.
 */

export const DEFAULT_TIMEZONE = "UTC";

export function isValidTimeZone(timeZone) {
    if (typeof timeZone !== "string" || !timeZone.trim()) return false;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: timeZone.trim() }).format(new Date(0));
        return true;
    } catch {
        return false;
    }
}

export function normalizeTimeZone(timeZone, fallback = DEFAULT_TIMEZONE) {
    const candidate = typeof timeZone === "string" ? timeZone.trim() : "";
    if (candidate && isValidTimeZone(candidate)) return candidate;
    return isValidTimeZone(fallback) ? fallback : DEFAULT_TIMEZONE;
}

export function getLocalDateTimeParts(dateInput, timeZone = DEFAULT_TIMEZONE) {
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(date.getTime())) return null;
    const tz = normalizeTimeZone(timeZone);
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        weekday: "long",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
    }).formatToParts(date);

    const pick = (type) => parts.find((p) => p.type === type)?.value || "";
    const rawHour = Number(pick("hour"));
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(pick("minute"));
    const second = Number(pick("second"));
    const year = Number(pick("year"));
    const month = Number(pick("month"));
    const day = Number(pick("day"));

    return {
        timeZone: tz,
        weekday: pick("weekday"),
        year,
        month,
        day,
        hour,
        minute,
        second,
        date: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
        time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
        minutes: hour * 60 + minute,
    };
}

/**
 * Returns the UTC offset in milliseconds (local - UTC) at the given instant.
 * Positive east of UTC (e.g., Asia/Karachi = +18_000_000 ms).
 */
export function getTimeZoneOffsetMs(dateInput, timeZone = DEFAULT_TIMEZONE) {
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const parts = getLocalDateTimeParts(date, timeZone);
    if (!parts) return 0;
    const asUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const roundedDateMs = Math.floor(date.getTime() / 1000) * 1000;
    return asUtcMs - roundedDateMs;
}

export function getUtcOffsetLabel(dateInput = new Date(), timeZone = DEFAULT_TIMEZONE) {
    const offsetMin = Math.round(getTimeZoneOffsetMs(dateInput, timeZone) / 60_000);
    const sign = offsetMin >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMin);
    const hh = String(Math.floor(abs / 60)).padStart(2, "0");
    const mm = String(abs % 60).padStart(2, "0");
    return `UTC${sign}${hh}:${mm}`;
}

export function formatInTimeZone(dateInput, timeZone = DEFAULT_TIMEZONE, options = {}) {
    if (!dateInput) return "";
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(date.getTime())) return "";
    const tz = normalizeTimeZone(timeZone);
    return new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
        ...options,
    }).format(date);
}

const EXPLICIT_TZ_RE = /(Z|[+-]\d{2}:?\d{2})$/i;
const NAIVE_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

/**
 * Converts a local date-time string in the given IANA timezone to a UTC Date.
 * If the input already carries an explicit offset (`Z` or `±HH:MM`), parses it directly.
 * Uses two-pass offset convergence for DST transitions (fall-back / spring-forward).
 */
export function zonedLocalToUtc(input, timeZone = DEFAULT_TIMEZONE) {
    if (input instanceof Date) {
        if (Number.isNaN(input.getTime())) throw new Error("Invalid scheduled date/time.");
        return { utcDate: new Date(input.getTime()), timeZone: normalizeTimeZone(timeZone), adjustedFromDstGap: false, hasExplicitOffset: true };
    }

    const raw = String(input || "").trim();
    if (!raw) throw new Error("Scheduled date/time is required.");

    const tz = normalizeTimeZone(timeZone);
    if (timeZone && !isValidTimeZone(timeZone)) {
        throw new Error(`Invalid IANA timezone "${timeZone}".`);
    }

    if (EXPLICIT_TZ_RE.test(raw)) {
        const parsed = new Date(raw);
        if (Number.isNaN(parsed.getTime())) {
            throw new Error(`Invalid scheduled date/time "${raw}".`);
        }
        return { utcDate: parsed, timeZone: tz, adjustedFromDstGap: false, hasExplicitOffset: true };
    }

    const match = raw.match(NAIVE_LOCAL_RE);
    if (!match) {
        const fallback = new Date(raw);
        if (Number.isNaN(fallback.getTime())) {
            throw new Error(`Invalid scheduled date/time "${raw}". Expected YYYY-MM-DDTHH:mm or ISO timestamp.`);
        }
        return { utcDate: fallback, timeZone: tz, adjustedFromDstGap: false, hasExplicitOffset: false };
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6] || 0);

    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
        throw new Error(`Invalid calendar date/time "${raw}".`);
    }

    const wallMs = Date.UTC(year, month - 1, day, hour, minute, second);

    // Check calendar overflow (e.g. Feb 30)
    const verifyWall = new Date(wallMs);
    if (
        verifyWall.getUTCFullYear() !== year ||
        verifyWall.getUTCMonth() !== month - 1 ||
        verifyWall.getUTCDate() !== day
    ) {
        throw new Error(`Calendar date "${raw}" does not exist.`);
    }

    // Two-pass convergence resolves DST boundaries cleanly
    const offset1 = getTimeZoneOffsetMs(new Date(wallMs), tz);
    let candidateMs = wallMs - offset1;
    const offset2 = getTimeZoneOffsetMs(new Date(candidateMs), tz);
    if (offset2 !== offset1) {
        candidateMs = wallMs - offset2;
    }

    const utcDate = new Date(candidateMs);
    const roundTrip = getLocalDateTimeParts(utcDate, tz);
    const adjustedFromDstGap = Boolean(
        roundTrip &&
        (roundTrip.year !== year ||
            roundTrip.month !== month ||
            roundTrip.day !== day ||
            roundTrip.hour !== hour ||
            roundTrip.minute !== minute)
    );

    return { utcDate, timeZone: tz, adjustedFromDstGap, hasExplicitOffset: false };
}

export function parseScheduledDateTime(input, timeZone = DEFAULT_TIMEZONE, { rejectDstGap = false } = {}) {
    const result = zonedLocalToUtc(input, timeZone);
    if (rejectDstGap && result.adjustedFromDstGap) {
        throw new Error(`The selected local time "${input}" falls inside a Daylight Saving Time gap in ${result.timeZone}. Please pick a different time.`);
    }
    return result;
}
