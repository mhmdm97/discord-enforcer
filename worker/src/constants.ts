export const BOT_USER_ID = "1584543475532173384";
export const BOT_ROLE_ID = "1584545639457624135";
export const GUILD_ID = "543915594236297219";
export const GENERAL_CHANNEL_ID = "543915594236297225";

export const DEFAULT_GEMINI_MODEL = "gemini-helium";
export const MESSAGES_PER_CHANNEL = 25;
export const CONTEXT_MESSAGES_PER_CHANNEL = 8;

export interface ActiveChannel {
  id: string;
  name: string;
}

export const ACTIVE_CHANNELS: readonly ActiveChannel[] = [
  { id: "543915594236297225", name: "general" },
  { id: "1150051202856394863", name: "gaming-chat" },
  { id: "1584554072986492978", name: "clips-and-media" },
  { id: "1584556761631953080", name: "watch-and-recs" },
  { id: "1584555363360047215", name: "staff-chat" },
  { id: "695193159017168976", name: "welcome" },
] as const;

export interface EvolutionStage {
  stage: 1 | 2 | 3 | 4;
  title: string;
  calibration: string;
}

export function getEvolutionStage(totalInteractions: number): EvolutionStage {
  if (totalInteractions >= 50) {
    return {
      stage: 4,
      title: "Elder Stoic",
      calibration:
        "Deep Family lore memory, iconic economy of words, calmest gravitational pull on the server.",
    };
  }
  if (totalInteractions >= 25) {
    return {
      stage: 3,
      title: "Resident Deadpan",
      calibration:
        "Effortless callbacks to real server history, sharper delayed-fuse humor, quiet loyalty beneath the stoic shell.",
    };
  }
  if (totalInteractions >= 10) {
    return {
      stage: 2,
      title: "Dry Observer",
      calibration:
        "Notices recurring habits, drops cleaner delayed-fuse one-liners, begins remembering member quirks.",
    };
  }
  return {
    stage: 1,
    title: "The Quiet New Hire",
    calibration:
      "Reserved, economical, cool composure, polite-adjacent, faintest flicker of dry observation. Still learning the room.",
  };
}
