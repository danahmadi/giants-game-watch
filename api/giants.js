// Serverless function: returns SF Giants HOME-game status for today and the
// next business day. Only home games at Oracle Park cause traffic/parking
// chaos near the office, so away games are intentionally ignored.

const TEAM_ID = 137; // San Francisco Giants
const TZ = "America/Los_Angeles";
const SCHEDULE_URL = "https://statsapi.mlb.com/api/v1/schedule";

function ymdInLA(date = new Date()) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

// Work in UTC-noon to dodge DST edge cases; we only care about calendar dates.
function weekdayOf(ymd) {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0 = Sun ... 6 = Sat
}

function addDays(ymd, n) {
  const dt = new Date(`${ymd}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

function nextBusinessDay(ymd) {
  let d = addDays(ymd, 1);
  while (weekdayOf(d) === 0 || weekdayOf(d) === 6) {
    d = addDays(d, 1);
  }
  return d;
}

function weekdayLabel(ymd) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    weekday: "long",
  }).format(new Date(`${ymd}T12:00:00Z`));
}

function shortWeekday(ymd) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    weekday: "short",
  }).format(new Date(`${ymd}T12:00:00Z`));
}

function dateLabel(ymd) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    month: "long",
    day: "numeric",
  }).format(new Date(`${ymd}T12:00:00Z`));
}

function firstPitchLabel(isoUtc) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(isoUtc));
}

function isPlayable(game) {
  const state = (game?.status?.detailedState || "").toLowerCase();
  // Postponed / cancelled / suspended games won't bring crowds.
  return !/(postpon|cancel|suspend)/.test(state);
}

// Pull the earliest qualifying Giants HOME game for a given LA date.
function homeGameForDate(byDate, ymd) {
  const games = (byDate.get(ymd) || [])
    .filter((g) => g?.teams?.home?.team?.id === TEAM_ID)
    .filter(isPlayable)
    .sort((a, b) => new Date(a.gameDate) - new Date(b.gameDate));

  if (games.length === 0) return null;
  const g = games[0];
  return {
    opponent: g?.teams?.away?.team?.name || "TBD",
    firstPitch: firstPitchLabel(g.gameDate),
    firstPitchISO: g.gameDate, // raw UTC ISO for live client-side countdown
    venue: g?.venue?.name || "Oracle Park",
    status: g?.status?.detailedState || "Scheduled",
    doubleHeader: games.length > 1,
  };
}

module.exports = async (req, res) => {
  try {
    const today = ymdInLA();
    const nextDay = nextBusinessDay(today);
    const rangeEnd = addDays(today, 6); // 7-day forecast window

    const url =
      `${SCHEDULE_URL}?sportId=1&teamId=${TEAM_ID}` +
      `&startDate=${today}&endDate=${rangeEnd}`;

    const resp = await fetch(url, {
      headers: { "User-Agent": "giants-feed-office-tv" },
    });
    if (!resp.ok) throw new Error(`MLB API ${resp.status}`);
    const data = await resp.json();

    const byDate = new Map();
    for (const day of data.dates || []) {
      byDate.set(day.date, day.games || []);
    }

    const forecast = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(today, i);
      const wd = weekdayOf(d);
      const g = homeGameForDate(byDate, d);
      forecast.push({
        date: d,
        weekday: shortWeekday(d),
        isWeekend: wd === 0 || wd === 6,
        isToday: i === 0,
        game: g
          ? { opponent: g.opponent, firstPitch: g.firstPitch, firstPitchISO: g.firstPitchISO }
          : null,
      });
    }

    const payload = {
      generatedAt: new Date().toISOString(),
      timezone: TZ,
      forecast,
      today: {
        date: today,
        weekday: weekdayLabel(today),
        dateLabel: dateLabel(today),
        game: homeGameForDate(byDate, today),
      },
      nextBusinessDay: {
        date: nextDay,
        weekday: weekdayLabel(nextDay),
        dateLabel: dateLabel(nextDay),
        game: homeGameForDate(byDate, nextDay),
      },
    };

    // Cache briefly at the edge so a TV slideshow loop doesn't hammer the API.
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
    res.setHeader("Content-Type", "application/json");
    res.status(200).json(payload);
  } catch (err) {
    res.status(500).json({ error: String(err && err.message ? err.message : err) });
  }
};
