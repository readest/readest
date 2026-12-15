// Edge voices Microsoft no longer lists, each with the voice Edge now answers
// its id with: the locale's new voice of the same gender (the audio matched,
// 2026-12-15). A voice saved under an old id is read back as its successor
// (TTSUtils), so it keeps its accent and stays selected in the voice list.
export const EDGE_RETIRED_VOICES: Record<string, string> = {
  'de-DE-AmalaNeural': 'de-DE-TanjaNeural',
  'de-DE-ConradNeural': 'de-DE-ChristophNeural',
  'de-DE-FlorianMultilingualNeural': 'de-DE-ChristophNeural',
  'de-DE-KatjaNeural': 'de-DE-TanjaNeural',
  'de-DE-KillianNeural': 'de-DE-ChristophNeural',
  'de-DE-SeraphinaMultilingualNeural': 'de-DE-TanjaNeural',
  'en-AU-WilliamNeural': 'en-AU-WilliamMultilingualNeural',
  'en-GB-LibbyNeural': 'en-GB-HollieNeural',
  'en-GB-MaisieNeural': 'en-GB-HollieNeural',
  'en-GB-RyanNeural': 'en-GB-OliverNeural',
  'en-GB-SoniaNeural': 'en-GB-HollieNeural',
  'en-GB-ThomasNeural': 'en-GB-OliverNeural',
  'fr-FR-DeniseNeural': 'fr-FR-YvetteNeural',
  'fr-FR-EloiseNeural': 'fr-FR-YvetteNeural',
  'fr-FR-HenriNeural': 'fr-FR-YvesNeural',
  'fr-FR-RemyMultilingualNeural': 'fr-FR-YvesNeural',
  'fr-FR-VivienneMultilingualNeural': 'fr-FR-YvetteNeural',
  'it-IT-ElsaNeural': 'it-IT-IsabellaNeural',
  'it-IT-GiuseppeMultilingualNeural': 'it-IT-DiegoNeural',
};
