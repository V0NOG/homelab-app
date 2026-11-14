# Homeport (Android app)

Homeport is the PiMedia app for Android phones and tablets. It is a thin
[Capacitor](https://capacitorjs.com) shell. The connect screen in `www/`
finds a PiMedia server (QR code, typed address, or `pimedia.local`), checks
that it answers `/health` with `"app": "pimedia"`, and then opens PiMedia
full screen. Nothing but the list of server addresses is stored on the phone.

For the iPhone Xcode project and device setup, see [Atrium for iPhone](ios/README.md).
The web app remains available through Safari's **Add to Home Screen**.

## How people get it

GitHub builds the APK in `.github/workflows/publish-image.yml` and puts it in
the PiMedia image, so every server offers it at `/downloads/homeport.apk`.
In PiMedia, **Settings → Phone apps** shows the QR code and the download
button.

## Signing (one time)

Android only installs an update over an app signed with the same key. Run
this once on a computer with Docker or Java and the GitHub CLI signed in:

```sh
./mobile/make-signing-key.sh
```

It creates the key in `~/homeport-signing` and saves it as four GitHub
secrets (`HOMEPORT_KEYSTORE_BASE64`, `HOMEPORT_KEYSTORE_PASSWORD`,
`HOMEPORT_KEY_ALIAS`, `HOMEPORT_KEY_PASSWORD`). Back that folder up
somewhere safe. Until the secrets exist, builds use a throwaway debug key.

## Building locally

```sh
cd mobile
npm ci
npm run android:debug   # needs the Android SDK; APK in android/app/build/outputs
```
