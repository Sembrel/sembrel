export const appearanceModes = ["automatic", "image", "emoji", "initials", "generic"] as const;
export type AppearanceMode = typeof appearanceModes[number];

export interface ProjectAppearance {
  displayName: string | null;
  iconMode: AppearanceMode;
  emoji: string | null;
  appearanceVersion: number;
  appearanceScan: number | null;
}

export interface DiscoveredIcon {
  id: string;
  path: string;
  reason: string;
  png: string;
}
