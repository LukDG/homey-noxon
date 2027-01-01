# Noxon for Homey

Homey app (`be.lukdg.noxon`) for local control of Noxon internet radios over your home network.
Noxon radios use a Frontier Silicon module; the app talks to it with the same local
FSAPI interface as the UNDOK app. No cloud involved.

Developed and tested with a **Noxon A550**. Other Frontier Silicon radios (Hama, Medion,
Roberts, Revo, ...) use the same API and will probably work too.

## Features

- **Device**: on/off, volume, mute, play/pause, previous/next, now playing (station, track,
  artist) and cover art: the station logo on internet radio, own covers for DAB+ and FM
- **Source picker**: internet radio, music player, DAB+ and FM
- **Favourites tabs** for internet radio, DAB+ and FM with the names stored on the radio.
  Choosing a favourite switches the source automatically
- **Flows**
  - Triggers: source changed, DAB scan finished
  - Condition: source is / is not
  - Actions: select source, play favourite (by number or from the list), tune FM frequency,
    FM seek up/down, play DAB station, start DAB scan
- **Dashboard widget** with all controls on one tile, updated live
- **No fixed IP address needed**: radios are found via UPnP (SSDP) and recognised by their
  radio ID, so a new DHCP address is picked up automatically
- **App settings page** with an overview of the radios and a log (in memory only, max 256 kB)
- Translated in all 13 languages Homey supports

## Development

```
homey app run --remote          # run on your Homey Pro
```

Edit the files in `.homeycompose/` and the `*.compose.json` files; `app.json` is generated
by the Homey CLI. Releases: see [VERSIONING.md](VERSIONING.md).

### Test scripts (run from a PC on the same network)

```
node test/discover.js                    # find radios via UPnP
node test/probe.js <ip>                  # read the radio's state
node test/dab.js <ip>                    # DAB diagnostics (add "1234 scan" to test a scan)
node test/presets.js <ip>                # how the radio numbers its favourites
node test/favourite.js <ip> <ir|dab|fm> <n>   # run the app's favourite logic against the radio
```

The default NetRemote PIN is 1234.

## Notes on the Noxon A550

- The radio only reports the favourites of the source that is currently active; the app
  remembers them per source.
- Right after a source change the radio sometimes ignores the first preset request; the app
  waits for the radio and retries.
- DAB slideshow (SLS) images are not available over the network API.

## Author

Luk De Groote — https://github.com/LukDG
