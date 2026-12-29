# Cinema transition sounds: sources and licence

All sounds here are edited from real recordings published on Wikimedia Commons. Most are by the **Work With Sounds** project (workwithsounds.eu) under the
[Creative Commons Attribution 4.0 International licence (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). The two door recordings are in the public domain. The edited files stay under CC BY 4.0, not under this repository's Apache licence.

| Source recording | Author | What is heard |
|---|---|---|
| [WWS Projectorrunningwiththelighton.ogg](https://commons.wikimedia.org/wiki/File:WWS_Projectorrunningwiththelighton.ogg) | Work With Sounds / La Fonderie | Xenon lamp igniting and a Cinemeccanica Victoria 9 35 mm projector running up, Cinema Nova, Brussels |
| [WWS CinemeccanicaprojectorVictoria9running.ogg](https://commons.wikimedia.org/wiki/File:WWS_CinemeccanicaprojectorVictoria9running.ogg) | Work With Sounds / La Fonderie | The same projector running and being switched |
| [WWS DGBlargefeedreels8211Cinemaprojector.ogg](https://commons.wikimedia.org/wiki/File:WWS_DGBlargefeedreels8211Cinemaprojector.ogg) | Work With Sounds / La Fonderie | Switch of the large feed-reel motor in the same booth |
| [WWS Cinemaseat.ogg](https://commons.wikimedia.org/wiki/File:WWS_Cinemaseat.ogg) | Work With Sounds / La Fonderie | Folding seat of the same cinema, used as the padded end-stop |
| [WWS REVOLVINGTHEATRESTAGEonthestage.ogg](https://commons.wikimedia.org/wiki/File:WWS_REVOLVINGTHEATRESTAGEonthestage.ogg) | Work With Sounds / Technical Museum of Slovenia | Electric motor and track of the revolving stage, Delavski dom Trbovlje; stands in for the curtain motor |
| [Springlocked cellar door.ogg](https://commons.wikimedia.org/wiki/File:Springlocked_cellar_door.ogg) | stephan, via PDSounds (public domain) | Latch of a sprung wooden door |
| [Door open.wav](https://commons.wikimedia.org/wiki/File:Door_open.wav) | 由紀奈 ([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)) | Heavy door running to its stop |

**Changes made:** cut, mixed, filtered, faded, panned, partly slowed down for run-up and run-down, and converted to MP3 by `scripts/sound/buildCinemaFoley.ts`.

| File | Used for | Recordings |
|---|---|---|
| `enter.mp3` | walking in through the doors | door latch, door, seat |
| `projector-start.mp3` | last 4.2 s before the film | lamp and projector |
| `curtain-open.mp3` | WAITING → LIVE | stage motor, seat |
| `curtain-close.mp3` | LIVE → SILENCE | projector, stage motor, seat |
| `house-open.mp3` | SILENCE → DISCUSSION | reel switch, stage motor, seat |
| `house-close.mp3` | DISCUSSION → CLOSED | stage motor, seat, reel switch |
