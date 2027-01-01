# Versions and releases

## Scheme: `YEAR.MMDD.N`

- `MMDD` is month and day as **one number without a leading zero** (27 Nov = `1127`, 5 Jan = `105`),
  because semver does not allow leading zeros.
- `N` is the counter for that day and starts at 0.
- Examples: `2026.1127.0`, `2026.1127.1`, `2027.105.0`.
- One version per published upload; never publish the same version twice.

## Changelog

`.homeychangelog.json` holds a short end-user text per version (one or two sentences, what the user notices)
in all 13 languages. `CHANGELOG.md` is generated from it (newest first). No changelog in `README.txt`.

## Release steps

1. Test with `homey app run --remote`
2. `node scripts/set-version.js "English text" "Nederlandse tekst"`
   or `node scripts/set-version.js changelog.json` (an object with a text per language)
3. `python scripts/make-artwork.py --check`
4. `homey app validate --level publish`
5. `homey app publish` (answer "no" to the version question), then request certification in the developer tools

## Before requesting certification

Test on the real radio:

- [ ] Pairing: the radio is found automatically; pairing by IP address works too; a wrong PIN gives a clear message
- [ ] On/off, volume, mute, play/pause, previous/next from Homey reach the radio
- [ ] Changes made on the radio itself (volume, source, station) show up in Homey and in the widget
- [ ] Every Flow card in a real Flow, including both triggers ("source changed", "DAB scan finished")
- [ ] "Play favourite" with a DAB favourite while the radio is on FM
- [ ] Device settings: change the poll interval; a wrong IP address is refused
- [ ] Radio unplugged: the device becomes unavailable, and recovers by itself after plugging it in
- [ ] Radio with a new IP address: the app finds it again

## Artwork

`python scripts/make-artwork.py` draws all images. Own photos in `scripts/photos/` (`driver.jpg`, `app.jpg`)
take priority over the drawings.
