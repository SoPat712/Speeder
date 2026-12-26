# Settings

Click the Speeder button in the toolbar, then **Settings**. Changes save by themselves.

Shortcuts and site rules have their own guides: [Shortcuts](shortcuts.md) and [Site rules](site-rules.md). A site rule
can replace almost everything on this page for one site.

## General

| Setting | Default | What it does |
| --- | --- | --- |
| Enable | On | Runs Speeder everywhere, except where a site rule turns it off. Turn it off and Speeder only runs where a rule turns it on. |
| Work on audio | Off | Also controls HTML5 audio players |
| Show controls on ambient/slideshow videos | Off | Also shows the controller on muted, looping videos that sites use as decoration |

## Playback

| Setting | Default | What it does |
| --- | --- | --- |
| Remember playback speed | Off | Starts a video at the speed you last used for it, or else at the last speed you used anywhere |
| Force last saved speed | Off | Holds your speed when a player tries to change it back |
| Keyboard shortcut target | Closest active video | Which video a shortcut controls when there are several |

Try **Remember playback speed** first. Force last saved speed uses one speed for everything, so I'd only turn it on if a
site keeps fighting you, and ideally in a rule for that site.

## Controller

| Setting | Default | What it does |
| --- | --- | --- |
| Hide controller by default | Off | Keeps the controller hidden until you press `V` |
| Default controller location | Top left | The corner or edge it starts in |
| Controller opacity | 0.3 | From 0 (invisible) to 1 (solid) |
| Controller margin | 0 top, 65 bottom | Keeps it that many pixels away from the edge |
| Hide with controls | Off | Fades the controller out together with the player's own controls |
| Auto-hide timer | 2 seconds | How long to wait before that, on sites other than YouTube |

## Subtitle sync

Subtitles can drift on some players once the speed isn't 1.00. **Enable subtitle nudge** makes tiny speed changes while
the video plays, which helps keep them lined up. It's off by default, since most players don't need it.

With it on, `N` turns it on or off for the current video. **Start subtitle nudge enabled** decides whether videos start
with it, and **Nudge interval** how often it happens (every 250 milliseconds unless you change it).

## Control bars

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/control-bar-dark.webp">
  <img src="images/control-bar-light.webp" alt="The hover control bar editor, with active buttons on top and available ones below" width="731" height="419">
</picture>

Drag buttons between **Active** and **Available**, or use the arrow keys to put them in order. Besides the five default
buttons there's reset, preferred speed, subtitle nudge, play and pause, mute, volume,
frame stepping, markers and settings.

The toolbar popup copies the controller's buttons. Turn off **Match hover controls** to give it its own.

Under **Button icons** you can swap any icon for one from the Lucide set, which comes with Speeder.

## Back up or move your settings

**Export Settings** saves your settings, site rules and custom icons to a file, and **Import Settings** loads them again.
Importing replaces the settings you have now. The speeds Speeder remembers for each video aren't in the file.

If you use Firefox Sync with add-ons turned on, Firefox also copies your settings to your other computers by itself.

**Restore Defaults** resets everything, including your site rules and the remembered speeds. Export first if you might
want them back!
