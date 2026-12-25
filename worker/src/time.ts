export interface BeirutNow {
  date: string;
  hour: number;
  minute: number;
}

const beirutFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Beirut",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function getBeirutNow(date: Date = new Date()): BeirutNow {
  const parts = beirutFormatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = part.value;
    }
  }
  const year = map.year ?? "1970";
  const month = map.month ?? "01";
  const day = map.day ?? "01";
  const rawHour = Number.parseInt(map.hour ?? "0", 10);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number.parseInt(map.minute ?? "0", 10);

  return {
    date: `${year}-${month}-${day}`,
    hour,
    minute,
  };
}

/** Active hourly window: 09:00 through 00:00 (midnight) Asia/Beirut. */
export function isActiveCheckInHour(hour: number): boolean {
  return hour === 0 || (hour >= 9 && hour <= 23);
}

/** Sends at most one morning greeting per day between 09:00 and 12:59 Asia/Beirut. */
export function shouldSendMorningGreeting(
  beirutDate: string,
  beirutHour: number,
  lastMorningGreeting: string,
): boolean {
  return (
    beirutDate > lastMorningGreeting && beirutHour >= 9 && beirutHour <= 12
  );
}
