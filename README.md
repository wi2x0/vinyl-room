<img src="logo.png" alt="Vinyl Room logo" width="140">

# Your second monitor will thank you for this

**Vinyl Room** is a cozy record player for your second monitor. It follows whatever you play in Spotify on Windows.

![Vinyl Room](screenshot.jpg)

## Download

1. Open **Releases** on the right side of this page and download the zip.
2. Right-click the zip and choose **Extract All**. Do not run it from inside the zip.
3. Open `VinylRoom.exe`. There is nothing to install and no Spotify login. Keep the `web` folder next to it.

Windows may say "Windows protected your PC", because the app has no paid signature. If you are happy to run it, click **More info**, then **Run anyway**. All the code is here if you want to check it first.

Made and tested on Windows 11. It needs Microsoft Edge or Google Chrome. If you have one monitor, it uses that one.

## What it does

- The record spins while music plays, and the tonearm moves across it with the song
- Buttons on the front of the turntable: previous, play or pause, next, and volume
- The album cover stands on the desk, and the light behind it takes its colour from the cover
- Point at the cover and it leans towards your mouse. Click it to turn it over and see the song, artist, album and time on the back
- Synced lyrics on the wall, including right-to-left languages like Arabic
- The last five albums you played line up on the shelf
- Daylight in the day, moonlight at night
- Sits behind your desktop icons like a wallpaper, and stops drawing when a window covers it

## How to use it

Play a song. That's it.

Use the buttons on the front of the turntable to change song, pause, or change Spotify's volume. You can also click around the volume knob or scroll over it. Click the album cover to turn it over, and click again to turn it back. All of this works behind the desktop icons too, so keep icons off the controls and the cover.

The volume is Spotify's own level in Windows' volume mixer. Your computer's volume and the slider inside Spotify stay where they are.

Right-click the record icon near the clock to play, pause, skip, pick a monitor, turn lyrics off, start it with Windows, or quit.

In **Full-screen window** mode you can also click the record to play or pause. Keys: Space to pause, left and right arrows to change song, up and down arrows for volume, and L for lyrics.

## Privacy

The app reads the current song from Windows itself. To find lyrics, it sends the song's title, artist, album and length to [lrclib.net](https://lrclib.net), a free lyrics site. Nothing else leaves your computer.

While the room sits behind your desktop icons, the app checks where the mouse is and when it clicks or scrolls, so the controls can work. It only uses this over the bare desktop, and never saves it or sends it anywhere.

## Build it from the code

Windows already has the compiler, so there is nothing to download:

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

The room is a 3D scene rendered once by `web/bake.html`. The app then mixes the lights and moves the record live.

## Credits

Inspired by a reel from Vinyl for macOS. This is a separate project with its own code and artwork. Not connected to Vinyl for macOS or Spotify.
