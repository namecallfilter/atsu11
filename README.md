# ElevenReader for Atsumaru

A [Reseam](https://reseam.app) patch source for Atsumaru. Its one patch, **ElevenReader**, makes **Read aloud** in the novel reader narrate with your [ElevenReader](https://elevenreader.io/reader/library) account instead of Android text-to-speech, using Atsumaru's own controls and highlight.

## Patches

<!-- patches:start -->

### `moe.atsu` 1.0.68

| Patch | What it does |
|---|---|
| ElevenReader | Choose an ElevenReader book for each novel and play from the current passage. |

<!-- patches:end -->

## Install

Download `atsu-reader-arm64-v8a.apk` from the [latest release](https://github.com/namecallfilter/atsu11/releases/latest) and install it. It is Atsumaru for 64-bit ARM phones with the patch applied, under Atsumaru's own package name. Android doesn't install it over an Atsumaru signed with another key, such as the one from atsu.moe or one patched in Reseam Manager: uninstall that first. Every release is signed with the same key and installs over the one before. [Obtainium](https://github.com/ImranR98/Obtainium) can watch this repository for them.

### With Reseam Manager

1. [Add this source to Reseam Manager](https://reseam.app/add/?url=https%3A%2F%2Fgithub.com%2Fnamecallfilter%2Fatsu11), or choose **Add patch source** there and enter this repository's address. Manager shows the source's signing key before it trusts it:

   ```text
   bfdf6d29f7c339d0ff77f303eac1f46eb674a659f85aa3ea0cfff22b799d62fe
   ```

2. Patch Atsumaru with **ElevenReader** on. Under **APK**, choose **Installed version**, with the Atsumaru on your phone at the version listed above. Manager's default, a download from APKCube, fails with "Server error 403".
3. To keep your regular Atsumaru, also turn on **Change package name** from Reseam's own patches. The patched app then installs next to it under the same name, with its own settings and login. Without it the patched app keeps Atsumaru's package name, and Android refuses to install it over the original because the two are signed differently.

## Listening

1. Open a chapter in the patched Atsumaru and tap the headphones (**Read aloud**). You can also select a passage and use the reading action there.
2. If you need to sign in, use the email and password option on [ElevenReader](https://elevenreader.io/reader/library). [Google sign-in doesn't support embedded WebViews](https://developers.google.com/identity/siwg/best-practices). Login stays in the patched app.
3. Tap the matching upload in **ElevenReader books**. The checkmark identifies the current choice. Later **Read aloud** taps on the same novel go straight to that book.
4. The paragraph being read and the current word are highlighted the way ElevenReader shows them, and the page glides line by line to keep the word mid-screen. Dragging the page lets go of the narration at once, and **Back to playback**, which shows and hides with the other controls, returns to it. Use the original play, pause, speed and stop controls. The first start takes 15 to 25 seconds: Reader downloads the whole book each time its player opens, then ElevenLabs needs a few seconds to start the audio.
5. Double-tap a word to play from it. The first of the two taps still shows or hides the controls, as any tap does.
6. Opening a paragraph's or a chapter's comments pauses the narration until the comments close.
7. The narration goes on when you leave the app or turn the screen off, chapter after chapter, until you stop it or close the app. Android's media controls and headphone buttons play and pause it, and tapping the media card returns to the page. It pauses for calls, other audio and unplugged headphones, and resumes by itself after a call.
8. Tap the progress strip (**Text to speech settings**) to change books, unlink, open Reader's voice controls, turn **Scroll with the narration** off, or reach Atsu's speed and chapter settings. The Android voices listed in Atsu's settings apply only to Android narration. Use **Choose an ElevenReader book → Android text-to-speech** for that fallback.

## How it works

The patch connects Atsu's reading controls and sentence state to the [ElevenReader web player](https://elevenreader.io/reader/library). Playback uses the signed-in Reader account and its [listening limits](https://elevenreader.io/pricing). No ElevenLabs API key, separate TTS service, exported session, or copy of the website archive is required.

The picker reads finished, non-archived uploads from the signed-in library. The patch keeps the selected book URL and title per novel in private app preferences. It gives the text of the chapter being read to the script it runs in the Reader page, which finds the Reader chapter with the same title and pairs the two texts letter by letter, so the editions may differ in spacing, punctuation and wording. A book whose chapter titles differ from Atsu's is searched for the passage instead. The script reads the character the player is narrating and answers with the place of its word in Atsu's chapter. Atsu keeps its own progress, speed and chapter settings. Reader narrates on into the next chapter, heading included, and Atsu follows without a seek or a pause. Stop or leave the novel to close the player. While it is open, a foreground service keeps Android from muting or freezing the app in the background.

The integration depends on the current [Reader library component](https://eleven-public-cdn.elevenlabs.io/marketing_website_reader/_next/static/chunks/394e494w8ftzq.js?dpl=4-0-440) and [player component](https://eleven-public-cdn.elevenlabs.io/marketing_website_reader/_next/static/chunks/06521t8mm8b3x.js?dpl=4-0-440). Those can change. A chapter whose two editions share fewer than half their letters is not played. A word the other edition replaces lights up in its place, and words only one edition has are skipped by the highlight. Large uploads can take time and memory on a cold start. Reader's speed limits still apply.

## Development

Use JDK 17, the Android SDK with `ANDROID_HOME` set, and the latest [Reseam CLI](https://reseam.app/docs/cli/install/), on `PATH` or at the path in `RESEAM_BIN`. The build uses the latest Reseam plugin, or the version in `RESEAM_VERSION`; the CLI and the plugin have to be the same version. The bundle is signed with `~/.reseam/bundle-signing.key`, or the key file `RESEAM_BUNDLE_KEY` names. Keep it out of the repository.

```shell
./gradlew bundle
reseam patch atsu.apk --bundle build/reseam/atsu-reader.reseam --trust <public key> --output patched.apk
```

The tests pair synthetic texts and drive a simulated Reader page. They need no sign-in and play no audio.

```shell
npm install --prefix tests --no-save --package-lock=false --ignore-scripts jsdom@26.1.0
node --test tests/match.test.cjs
```

### Releases

Pushing a `v*` tag runs `.github/workflows/release.yml`. It runs the tests, builds and signs the bundle, publishes it with the `patches.json` Reseam Manager reads on a GitHub release, and updates the patch list above. It needs the signing key as the repository secret `BUNDLE_SIGNING_KEY_B64`: `base64 -w0 ~/.reseam/bundle-signing.key`.

The release also carries the APK of the Atsumaru release in `apps/atsu/atsumaru.json`, patched with the bundle. It is signed with the key `reseam patch` made next to an earlier output, as the repository secrets `APK_SIGNING_KEY_B64` and `APK_SIGNING_CERT_B64`: `base64 -w0 ~/.reseam/atsu-reader.pk8` and `base64 -w0 ~/.reseam/atsu-reader.der`. Keep both files. An APK signed with another key doesn't install over the last release.

### New Atsumaru versions

`.github/workflows/atsumaru.yml` asks Atsumaru's own updater for the latest release every morning. When that is newer than the version the patch supports, `.github/scripts/atsumaru.mjs` builds the patch for it, applies it to the new APK, and compares the Atsumaru code the patch replaces, hooks or leans on with the release before. `apps/atsu/atsumaru.json` holds that list, with a fingerprint of each entry.

- Nothing on the list changed: the workflow commits the new version, tags the next release and publishes it. Nobody has run that release on a device.
- Otherwise it opens an issue that names what changed and links both APKs. Once the patch works on the new version, run `node .github/scripts/atsumaru.mjs --accept`, commit what it changes and push a tag.

Cloudflare turns GitHub's runners away from `atsu.moe`, so the workflows send those requests through the static or sticky proxy in the repository secret `CAPSOLVER_PROXY` and ask CapSolver (`CAPSOLVER_KEY`) to solve a challenge when one still appears. The clearance is tied to the proxy's IP, so a rotating proxy won't work.

When the patch comes to depend on more of Atsumaru, add an entry to `watched` in `apps/atsu/atsumaru.json` and run the script with `--accept` to fill it in. `Class*` is a class and the ones nested in it; `Class#method` is the methods of that name.
