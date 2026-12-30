type SubtitleTrackLabel = {
  language: string | null | undefined;
  name: string | null | undefined;
};

function isEnglish({ language, name }: SubtitleTrackLabel): boolean {
  return language === "en" || Boolean(name?.toLowerCase().includes("english"));
}

function isCroatian({ language, name }: SubtitleTrackLabel): boolean {
  return (
    /^(hr|hrv)(-|$)/i.test(language ?? "") ||
    /hrvatski|croatian/i.test(name ?? "")
  );
}

/** The track the room shows: English if the film has it, otherwise Croatian. */
export function findSubtitleTrackIndex(
  tracks: readonly SubtitleTrackLabel[],
): number {
  const english = tracks.findIndex(isEnglish);
  return english >= 0 ? english : tracks.findIndex(isCroatian);
}
